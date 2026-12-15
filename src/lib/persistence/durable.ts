/**
 * ASTROLABE — Durable persistence seam (flagship directive §9).
 *
 * The platform stores (audit chain, connector event log + dead-letter,
 * workflow registry, policy registry) are authoritative in memory for the
 * request path — every existing call site stays synchronous. This module
 * makes those stores durable without changing that contract:
 *
 *  - WRITE-THROUGH: each mutation also appends its row to the durable
 *    backend (fire-and-forget, logged on failure, never thrown into the
 *    request path). `flushDurable()` awaits pending writes — used by
 *    tests and shutdown hooks, not by request handlers.
 *  - REHYDRATE ON BOOT: `rehydrateDurable()` (called from
 *    instrumentation.ts on the Node runtime) loads every table and
 *    restores the stores, then re-applies the published workflow version
 *    via the live-map hot-swap. A restart therefore returns the platform
 *    to exactly the state it was shut down in — audit chain verifiable,
 *    connector log intact, published map live again.
 *
 * Backends:
 *  - `ASTROLABE_PERSISTENCE=prisma` → Prisma `DurableRecord` table.
 *    The schema is provider-portable (String payloads only): SQLite for
 *    local/competition proof, Postgres for a pilot by changing the
 *    datasource provider + DATABASE_URL and running `prisma db push`.
 *  - unset / `memory` → in-process backend (default): zero behaviour
 *    change for tests, CI and fresh clones.
 *
 * Stores are imported lazily inside rehydrate so this module can be
 * imported by the stores themselves (write-through) without a cycle.
 */

import { logger } from "@/lib/logger";
import type { IntakeRecord } from "@/lib/requests/intake";
import type { ConnectorManifest } from "@/lib/connectors/framework";
import type { IdentifierBinding } from "@/lib/integrations/mapping";
import type { ScimGroup, ScimUser } from "@/lib/auth/scim";

export type DurableTable =
  | "audit"
  | "event_admitted"
  | "event_deadletter"
  | "event_meta"
  | "event_outbox"
  | "workflow"
  | "policy"
  | "request"
  | "request_event"
  | "escalation"
  | "execution_job"
  | "mobility_case"
  | "directory"
  | "handover"
  | "map_fix"
  | "webhook_subscription"
  | "session_revocation"
  | "notification_prefs"
  | "erasure_request"
  | "manager_outline"
  | "service_prefs"
  | "consent_ledger"
  | "notification_inbox"
  | "intake_journal"
  | "connector_manifest"
  | "identifier_binding"
  | "scim_user"
  | "scim_group";

export interface DurableRow {
  key: string;
  payload: unknown;
  createdAt: string;
}

export interface DurableBatchEntry {
  table: DurableTable;
  key: string;
  payload: unknown;
}

export interface DurableBackend {
  readonly name: string;
  append(table: DurableTable, key: string, payload: unknown): Promise<void>;
  loadAll(table: DurableTable): Promise<DurableRow[]>;
  /**
   * All-or-nothing batch. A backend that can guarantee it (a database
   * transaction) implements this; callers use persistRecordsAtomic, which
   * falls back to sequential appends when it is absent.
   */
  appendMany?(entries: DurableBatchEntry[]): Promise<void>;
}

/** In-process backend: the correct default for tests and fresh clones. */
export class MemoryBackend implements DurableBackend {
  readonly name = "memory";
  private readonly tables = new Map<DurableTable, Map<string, DurableRow>>();

  async append(table: DurableTable, key: string, payload: unknown): Promise<void> {
    let t = this.tables.get(table);
    if (!t) {
      t = new Map();
      this.tables.set(table, t);
    }
    const prior = t.get(key);
    t.set(key, {
      key,
      payload,
      createdAt: prior?.createdAt ?? new Date().toISOString(),
    });
  }

  async loadAll(table: DurableTable): Promise<DurableRow[]> {
    const t = this.tables.get(table);
    if (!t) return [];
    return [...t.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async appendMany(entries: DurableBatchEntry[]): Promise<void> {
    for (const e of entries) await this.append(e.table, e.key, e.payload);
  }

  clear(): void {
    this.tables.clear();
  }
}

/** Prisma-backed journal over the `DurableRecord` table. */
export class PrismaBackend implements DurableBackend {
  readonly name = "prisma";

  async append(table: DurableTable, key: string, payload: unknown): Promise<void> {
    const { db } = await import("@/lib/db");
    const body = JSON.stringify(payload);
    await db.durableRecord.upsert({
      where: { table_recordKey: { table, recordKey: key } },
      create: { table, recordKey: key, payload: body },
      update: { payload: body },
    });
  }

  async appendMany(entries: DurableBatchEntry[]): Promise<void> {
    if (entries.length === 0) return;
    const { db } = await import("@/lib/db");
    await db.$transaction(
      entries.map((e) =>
        db.durableRecord.upsert({
          where: { table_recordKey: { table: e.table, recordKey: e.key } },
          create: { table: e.table, recordKey: e.key, payload: JSON.stringify(e.payload) },
          update: { payload: JSON.stringify(e.payload) },
        }),
      ),
    );
  }

  async loadAll(table: DurableTable): Promise<DurableRow[]> {
    const { db } = await import("@/lib/db");
    const rows = await db.durableRecord.findMany({
      where: { table },
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
    });
    return rows.map((r) => ({
      key: r.recordKey,
      payload: JSON.parse(r.payload) as unknown,
      createdAt: r.createdAt.toISOString(),
    }));
  }
}

let backendOverride: DurableBackend | null = null;
let cachedBackend: DurableBackend | null = null;
const pending = new Set<Promise<void>>();

export function getDurableBackend(): DurableBackend {
  if (backendOverride) return backendOverride;
  if (cachedBackend) return cachedBackend;
  const mode = (process.env.ASTROLABE_PERSISTENCE ?? "").trim().toLowerCase();
  cachedBackend = mode === "prisma" ? new PrismaBackend() : new MemoryBackend();
  return cachedBackend;
}

/** Test hook: inject a backend (e.g. a shared fake across a simulated restart). */
export function setDurableBackendForTesting(backend: DurableBackend | null): void {
  backendOverride = backend;
  cachedBackend = null;
}

/** Clone through JSON so later in-place mutation cannot rewrite what was "written". */
function clonePayload(payload: unknown): unknown {
  try {
    return JSON.parse(JSON.stringify(payload)) as unknown;
  } catch {
    return payload;
  }
}

/**
 * Write-through a mutation. Fire-and-forget by design: durability must
 * never break or slow the request path, and a failed write is logged at
 * error level where an operator (and the acceptance checklist) sees it.
 */
export function persistRecord(table: DurableTable, key: string, payload: unknown): void {
  const backend = getDurableBackend();
  const cloned = clonePayload(payload);
  const write = backend
    .append(table, key, cloned)
    .catch((err: unknown) => {
      logger.error("durable write failed", {
        table,
        key,
        error: err instanceof Error ? err.message : String(err),
      });
    })
    .then(() => {
      pending.delete(write as Promise<void>);
    });
  pending.add(write as Promise<void>);
}

/**
 * Write a set of records as one unit. Returns false when the write failed,
 * so a caller whose response claims a state change can refuse to claim it.
 *
 * With a transactional backend (Prisma) either every row lands or none
 * does. With a non-transactional one (the in-memory default) the appends
 * are sequential and a mid-batch failure leaves earlier rows written; that
 * backend cannot fail in practice, and this limitation is recorded rather
 * than hidden.
 */
export async function persistRecordsAtomic(entries: DurableBatchEntry[]): Promise<boolean> {
  if (entries.length === 0) return true;
  const backend = getDurableBackend();
  const cloned = entries.map((e) => ({ ...e, payload: clonePayload(e.payload) }));
  const write = (async () => {
    if (backend.appendMany) {
      await backend.appendMany(cloned);
      return;
    }
    for (const e of cloned) await backend.append(e.table, e.key, e.payload);
  })();
  const tracked = write.catch(() => {
    /* recorded at the await below */
  });
  pending.add(tracked);
  void tracked.finally(() => pending.delete(tracked));
  try {
    await write;
    return true;
  } catch (err) {
    logger.error("durable batch write failed", {
      tables: cloned.map((e) => e.table).join(","),
      error: err instanceof Error ? err.message : String(err),
    });
    return false;
  }
}

/** Await every in-flight write-through (tests, shutdown, proof scripts). */
export async function flushDurable(): Promise<void> {
  while (pending.size > 0) {
    await Promise.allSettled([...pending]);
  }
}

export interface RehydrateReport {
  backend: string;
  auditRows: number;
  auditChainValid: boolean;
  admittedEvents: number;
  deadLetterEvents: number;
  outboxEntries: number;
  outboxClaims: number;
  workflows: number;
  publishedWorkflowId: string | null;
  policies: number;
  requests: number;
  requestEvents: number;
  escalations: number;
  executionJobs: number;
  mobilityCases: number;
  directoryVersions: number;
  handoverRecord: boolean;
  mapFixProposals: number;
  webhookSubscriptions: number;
  sessionRevocations: number;
  notificationPreferences: number;
  erasureRequests: number;
  managerOutlines: number;
  servicePrefs: number;
  consentLedger: number;
  notificationInbox: number;
  intakeJournal: number;
  connectorManifests: number;
  identifierBindings: number;
  scimUsers: number;
  scimGroups: number;
}

/**
 * Restore every store from the durable backend and re-apply the published
 * workflow. Called once at boot (instrumentation). Stores are restored by
 * replacement, so calling it again is idempotent for the same backend.
 */
export async function rehydrateDurable(): Promise<RehydrateReport> {
  const backend = getDurableBackend();
  const [
    auditRowsRaw,
    admitted,
    deadLetter,
    meta,
    workflowsRaw,
    policiesRaw,
    requestsRaw,
    requestEventsRaw,
    escalationsRaw,
    executionJobsRaw,
    mobilityCasesRaw,
    directoryRowsRaw,
    outboxRowsRaw,
    handoverRowsRaw,
    mapFixRowsRaw,
    subscriptionRowsRaw,
    revocationRowsRaw,
    notificationRowsRaw,
    erasureRowsRaw,
    outlineRowsRaw,
    servicePrefsRowsRaw,
    consentRowsRaw,
    inboxRowsRaw,
    intakeRowsRaw,
    connectorRowsRaw,
    bindingRowsRaw,
    scimUserRowsRaw,
    scimGroupRowsRaw,
  ] = await Promise.all([
    backend.loadAll("audit"),
    backend.loadAll("event_admitted"),
    backend.loadAll("event_deadletter"),
    backend.loadAll("event_meta"),
    backend.loadAll("workflow"),
    backend.loadAll("policy"),
    backend.loadAll("request"),
    backend.loadAll("request_event"),
    backend.loadAll("escalation"),
    backend.loadAll("execution_job"),
    backend.loadAll("mobility_case"),
    backend.loadAll("directory"),
    backend.loadAll("event_outbox"),
    backend.loadAll("handover"),
    backend.loadAll("map_fix"),
    backend.loadAll("webhook_subscription"),
    backend.loadAll("session_revocation"),
    backend.loadAll("notification_prefs"),
    backend.loadAll("erasure_request"),
    backend.loadAll("manager_outline"),
    backend.loadAll("service_prefs"),
    backend.loadAll("consent_ledger"),
    backend.loadAll("notification_inbox"),
    backend.loadAll("intake_journal"),
    backend.loadAll("connector_manifest"),
    backend.loadAll("identifier_binding"),
    backend.loadAll("scim_user"),
    backend.loadAll("scim_group"),
  ]);

  const auditMod = await import("@/lib/privacy/audit");
  auditMod.restoreAuditRows(
    auditRowsRaw.map((r) => r.payload) as Parameters<typeof auditMod.restoreAuditRows>[0],
  );
  const chain = auditMod.verifyChain();

  const eventsMod = await import("@/lib/events/store");
  const metaPayload = (meta[0]?.payload ?? { duplicateCount: 0 }) as { duplicateCount?: number };
  eventsMod.restoreEventStore({
    admitted: admitted.map((r) => r.payload) as Parameters<
      typeof eventsMod.restoreEventStore
    >[0]["admitted"],
    deadLetter: deadLetter.map((r) => r.payload) as Parameters<
      typeof eventsMod.restoreEventStore
    >[0]["deadLetter"],
    duplicateCount: typeof metaPayload.duplicateCount === "number" ? metaPayload.duplicateCount : 0,
  });

  // The connector outbox and its replay guard: an event that had not been
  // delivered when the process stopped is still pending after the restart.
  const integrationsMod = await import("@/lib/integrations/events");
  const outboxRestore = integrationsMod.restoreOutbox(
    outboxRowsRaw.map((r) => r.payload) as Parameters<typeof integrationsMod.restoreOutbox>[0],
  );

  const workflowsMod = await import("@/lib/ops/workflows");
  const publishedId = workflowsMod.restoreWorkflows(
    workflowsRaw.map((r) => r.payload) as Parameters<typeof workflowsMod.restoreWorkflows>[0],
  );

  const policiesMod = await import("@/lib/ops/policies");
  policiesMod.restorePolicies(
    policiesRaw.map((r) => r.payload) as Parameters<typeof policiesMod.restorePolicies>[0],
  );

  const requestsMod = await import("@/lib/requests/ledger");
  requestsMod.restoreRequests(
    requestsRaw.map((r) => r.payload) as Parameters<typeof requestsMod.restoreRequests>[0],
  );

  const lifecycleMod = await import("@/lib/requests/lifecycle");
  lifecycleMod.restoreRequestEvents(
    requestEventsRaw.map((r) => r.payload) as Parameters<
      typeof lifecycleMod.restoreRequestEvents
    >[0],
  );

  const escalationsMod = await import("@/lib/escalations/store");
  escalationsMod.restoreEscalations(
    escalationsRaw.map((r) => r.payload) as Parameters<typeof escalationsMod.restoreEscalations>[0],
  );

  const executionMod = await import("@/lib/execution/queue");
  const executionJobs = executionMod.restoreExecutionJobs(
    executionJobsRaw.map((r) => r.payload) as Parameters<
      typeof executionMod.restoreExecutionJobs
    >[0],
  );

  const mobilityMod = await import("@/lib/mobility/cases");
  const mobilityCases = mobilityMod.restoreMobilityCases(
    mobilityCasesRaw.map((r) => r.payload) as Parameters<
      typeof mobilityMod.restoreMobilityCases
    >[0],
  );

  const directoryMod = await import("@/lib/requests/directory");
  const directoryVersions = directoryRowsRaw.length;
  directoryMod.restoreDirectoryVersions(
    directoryRowsRaw.map((r) => r.payload) as Parameters<
      typeof directoryMod.restoreDirectoryVersions
    >[0],
  );

  const handoverMod = await import("@/lib/ops/handover");
  const handoverRow = handoverRowsRaw[handoverRowsRaw.length - 1];
  handoverMod.restoreHandoverRecord(
    handoverRow
      ? (handoverRow.payload as Parameters<typeof handoverMod.restoreHandoverRecord>[0])
      : null,
  );

  const mapFixMod = await import("@/lib/ops/map-fix");
  const mapFixProposals = mapFixMod.restoreProposals(
    mapFixRowsRaw.map((r) => r.payload) as Parameters<typeof mapFixMod.restoreProposals>[0],
  );

  const subscriptionsMod = await import("@/lib/integrations/subscriptions");
  const webhookSubscriptions = subscriptionsMod.restoreSubscriptions(
    subscriptionRowsRaw.map((r) => r.payload) as Parameters<
      typeof subscriptionsMod.restoreSubscriptions
    >[0],
  ).subscriptions;

  const sessionStoreMod = await import("@/lib/privacy/session-store");
  const sessionRevocations = sessionStoreMod.restoreRevocations(
    revocationRowsRaw.map((r) => r.payload) as Parameters<
      typeof sessionStoreMod.restoreRevocations
    >[0],
  );

  const notificationsMod = await import("@/lib/notifications/store");
  const notificationPreferences = notificationsMod.restorePreferences(
    notificationRowsRaw.map((r) => ({
      employeeId: r.key,
      prefs: r.payload as Parameters<
        typeof notificationsMod.restorePreferences
      >[0][number]["prefs"],
    })),
  );

  const workspacePrefsMod = await import("@/lib/ops/workspace-prefs");
  const workspacePrefsRestored = workspacePrefsMod.restoreWorkspacePrefs({
    outlines: outlineRowsRaw.map((r) => r.payload) as Parameters<
      typeof workspacePrefsMod.restoreWorkspacePrefs
    >[0]["outlines"],
    servicePrefs: servicePrefsRowsRaw.map((r) => r.payload) as Parameters<
      typeof workspacePrefsMod.restoreWorkspacePrefs
    >[0]["servicePrefs"],
  });

  // The consent ledger, inbox, intake journal, connector manifests,
  // identifier bindings and SCIM directory are operational state: a
  // restart must not forget what was agreed, told, submitted or keyed.
  const consentLedgerMod = await import("@/lib/privacy/consent-ledger");
  const consentLedger = consentLedgerMod.restoreConsentLedger(
    consentRowsRaw.map((r) => r.payload) as Parameters<
      typeof consentLedgerMod.restoreConsentLedger
    >[0],
  );

  const inboxRestore = notificationsMod.restoreInbox(inboxRowsRaw);
  const intakeJournal = (await import("@/lib/requests/intake")).restoreIntakeJournal(
    intakeRowsRaw.map((r) => r.payload) as IntakeRecord[],
  );

  const connectorManifests = (await import("@/lib/connectors/framework")).restoreConnectorManifests(
    connectorRowsRaw.map((r) => r.payload) as ConnectorManifest[],
  );

  const identifierBindings = (await import("@/lib/integrations/mapping")).restoreIdentifierBindings(
    bindingRowsRaw.map((r) => ({ key: r.key, payload: r.payload as IdentifierBinding })),
  );

  const scimMod = await import("@/lib/auth/scim");
  const scimRestore = scimMod.restoreScim({
    users: scimUserRowsRaw.map((r) => r.payload) as ScimUser[],
    groups: scimGroupRowsRaw.map((r) => r.payload) as ScimGroup[],
  });

  const erasureMod = await import("@/lib/privacy/retention");
  const erasureRequests = erasureMod.restoreErasureRequests(
    erasureRowsRaw.map((r) => r.payload) as Parameters<typeof erasureMod.restoreErasureRequests>[0],
  );

  const report: RehydrateReport = {
    backend: backend.name,
    auditRows: auditRowsRaw.length,
    auditChainValid: chain.valid,
    admittedEvents: admitted.length,
    deadLetterEvents: deadLetter.length,
    outboxEntries: outboxRestore.entries,
    outboxClaims: outboxRestore.claims,
    workflows: workflowsRaw.length,
    publishedWorkflowId: publishedId,
    policies: policiesRaw.length,
    requests: requestsRaw.length,
    requestEvents: requestEventsRaw.length,
    escalations: escalationsRaw.length,
    executionJobs,
    mobilityCases,
    directoryVersions,
    handoverRecord: Boolean(handoverRow),
    mapFixProposals,
    webhookSubscriptions,
    sessionRevocations,
    notificationPreferences,
    erasureRequests,
    managerOutlines: workspacePrefsRestored.outlines,
    servicePrefs: workspacePrefsRestored.servicePrefs,
    consentLedger,
    notificationInbox: inboxRestore.notifications + inboxRestore.deliveries,
    intakeJournal,
    connectorManifests,
    identifierBindings,
    scimUsers: scimRestore.users,
    scimGroups: scimRestore.groups,
  };
  logger.info("durable rehydrate complete", { ...report });
  return report;
}
