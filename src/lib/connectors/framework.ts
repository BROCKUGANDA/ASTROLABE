/**
 * ASTROLABE — Connector framework (flagship directive §3, §9).
 *
 * Live integrations (HRIS, identity, ITSM, learning, facilities) plug in
 * HERE, never by reaching into the engine. A connector is a small, pure-
 * enough adapter with one job: pull upstream records and translate them
 * into the journey-event shape the idempotent ingestion seam accepts
 * (`events/store.ts`). The engine never knows which system a fact came
 * from — only that the fact is now in the log.
 *
 * What is implemented and what is simulated, stated plainly:
 *
 *  - IMPLEMENTED + TESTED: the framework itself (registry, manifest and
 *    lifecycle, capability discovery, health state, configuration validation,
 *    webhook receiver with HMAC-SHA256 signature verification and a replay
 *    window, dry-run mode, mapping contract, timeouts/retries/rate limits,
 *    cursors and watermarks), plus two reference connectors —
 *    `simulated-hris` and `simulated-itsm` — which run offline against the
 *    synthetic pack so the whole path is exercisable in CI and on stage.
 *  - ALSO IMPLEMENTED: scheduled sync (connectors/scheduler.ts), the durable
 *    outbox and subscription publisher (integrations/events.ts,
 *    integrations/subscriptions.ts), per-connector limit enforcement
 *    (timeout, bounded retries, rate budget) and persisted manifests.
 *  - NOT BUILT (and not claimed): live credentials or real API clients for
 *    any named vendor. Those slot into `SyncConnector.fetchEvents` behind a
 *    network client; the ingestion path, dedupe, dead-lettering and replay
 *    already exist and are shared with the webhook path.
 *
 * Security posture:
 *  - Webhooks are verified with HMAC-SHA256 over the RAW request body using
 *    a per-connector secret from the environment. The signature header is
 *    `x-astrolabe-signature: sha256=<hex>`. Requests outside a ±5 minute
 *    replay window, or with a missing/invalid signature, are rejected
 *    before the body is parsed.
 *  - Secrets are never logged, never returned by any API, and never sent
 *    to the browser. A connector holds a *reference* to a secret — the name
 *    of an environment variable — and never the value. A missing secret
 *    means the connector is disabled, never "open".
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { ingestEvents, type IngestReport } from "@/lib/events/store";
import { enqueueJob, registerJobHandler, type EnqueueResult } from "@/lib/execution/queue";
import type { JourneyEvent } from "@/lib/data/pack";
import { employees, serviceRequests } from "@/lib/data/pack";
import type { Classification } from "@/lib/integrations/contracts";
import { FIELD_OWNERSHIP } from "@/lib/integrations/contracts";
import { mapToCanonical, readPath, type ConnectorMapping } from "@/lib/integrations/mapping";
import { hasSecret } from "@/lib/integrations/secrets";
import { persistRecord } from "@/lib/persistence/durable";
import { rateLimit } from "@/lib/rate-limit";

export type ConnectorKind =
  | "hris"
  | "identity"
  | "itsm"
  | "hsm"
  | "lms"
  | "document_repository"
  | "calendar"
  | "email"
  | "analytics"
  | "custom";

export type ConnectorMode = "simulated" | "live";

/**
 * The lifecycle of a connection.
 *
 * `suspended` is reversible — an operator paused it during an upstream
 * incident. `revoked` is not: a revoked credential must not come back to
 * life because somebody re-enabled a toggle, so resuming a revoked
 * connector requires registering a new version of it.
 */
export type ConnectorState = "active" | "suspended" | "revoked";

export type AuthScheme =
  "hmac_webhook" | "oauth2_client_credentials" | "api_key" | "session_federated" | "none";

/** How a failure is classified, and therefore what happens next. */
export type ConnectorErrorClass =
  | "authentication"
  | "permission"
  | "rate_limited"
  | "timeout"
  | "schema_violation"
  | "conflict"
  | "upstream_unavailable"
  | "unknown";

export interface ConnectorCapability {
  /** A dotted capability name, e.g. `employee.read`. */
  id: string;
  description: string;
  /** Whether the connector can read this. */
  read: boolean;
  /** Whether the connector can write this. */
  write: boolean;
  /** The canonical contract or ASTROLABE operation it serves. */
  operations: string[];
}

export interface ConnectorConfigField {
  field: string;
  type: "string" | "number" | "boolean";
  required: boolean;
  description: string;
}

export interface ConnectorLimits {
  /** How long a single call may take before it is abandoned. */
  timeoutMs: number;
  /** How many times a failed call is retried. */
  maxRetries: number;
  /** Calls per minute allowed against this connector. */
  rateLimitPerMinute: number;
  /** The base of the exponential backoff between retries. */
  backoffBaseMs: number;
}

export interface ConnectorSyncSettings {
  /** Webhook-first where the source allows it, reconciliation as the floor. */
  mode: "webhook_first" | "scheduled" | "manual";
  /** Minutes between reconciliation runs. */
  intervalMinutes: number;
  /** Where the incremental cursor lives in the upstream payload, if any. */
  cursorPath: string | null;
  /** The last cursor value the connector has consumed. */
  cursor: string | null;
  /** The watermark: the newest upstream timestamp admitted. */
  watermark: string | null;
}

export interface ConnectorManifest {
  id: string;
  kind: ConnectorKind;
  name: string;
  version: string;
  mode: ConnectorMode;
  state: ConnectorState;
  description: string;
  auth: {
    scheme: AuthScheme;
    /** The NAME of the environment variable holding the secret, never its value. */
    secretEnv: string | null;
    /** The header the upstream expects the credential in, for API-key schemes. */
    headerName: string | null;
  };
  capabilities: ConnectorCapability[];
  config: Record<string, string | number | boolean>;
  configSchema: ConnectorConfigField[];
  limits: ConnectorLimits;
  sync: ConnectorSyncSettings;
  /** The mapping from the upstream payload to the canonical contract. */
  mapping: ConnectorMapping | null;
  /** The strictest classification of anything this connector carries. */
  classification: Classification;
}

export interface ConnectorStatus {
  id: string;
  kind: ConnectorKind;
  name: string;
  version: string;
  mode: ConnectorMode;
  state: ConnectorState;
  enabled: boolean;
  description: string;
  authScheme: AuthScheme;
  /** The environment variable that holds the secret — a reference, not a value. */
  secretEnv: string | null;
  secretConfigured: boolean;
  capabilities: ConnectorCapability[];
  limits: ConnectorLimits;
  sync: ConnectorSyncSettings;
  classification: Classification;
  /** The mapping from the upstream payload to the canonical contract. */
  mapping: ConnectorMapping | null;
  lastSyncAt: string | null;
  lastAttemptAt: string | null;
  lastError: string | null;
  lastErrorClass: ConnectorErrorClass | null;
  ingested: number;
  deadLettered: number;
  failures: number;
  processed: number;
  /** How stale the connector's picture is, in seconds. */
  freshnessSeconds: number | null;
}

export interface SyncResult {
  connectorId: string;
  dryRun: boolean;
  pulled: number;
  report: IngestReport | null;
  skippedReason?: string;
  errorClass?: ConnectorErrorClass;
}

export interface SyncConnector {
  readonly id: string;
  readonly kind: ConnectorKind;
  readonly name: string;
  readonly mode: ConnectorMode;
  readonly secretEnv: string | null;
  /**
   * Pull new events from the source and return them in pack-event shape.
   * `signal` aborts the call at the connector's timeout; an adapter that does
   * network I/O must pass it through, a simulated one may ignore it.
   */
  fetchEvents(options?: { signal?: AbortSignal }): Promise<JourneyEvent[]>;
}

/* ────────────────────────────────────────────
   Connector registry
   ──────────────────────────────────────────── */

const connectors = new Map<string, SyncConnector>();
const manifests = new Map<string, ConnectorManifest>();
const health = new Map<
  string,
  {
    lastSyncAt: string | null;
    lastAttemptAt: string | null;
    lastError: string | null;
    lastErrorClass: ConnectorErrorClass | null;
    ingested: number;
    deadLettered: number;
    failures: number;
    processed: number;
  }
>();

const DEFAULT_LIMITS: ConnectorLimits = {
  timeoutMs: 10_000,
  maxRetries: 3,
  rateLimitPerMinute: 120,
  backoffBaseMs: 500,
};

function healthOf(id: string) {
  let h = health.get(id);
  if (!h) {
    h = {
      lastSyncAt: null,
      lastAttemptAt: null,
      lastError: null,
      lastErrorClass: null,
      ingested: 0,
      deadLettered: 0,
      failures: 0,
      processed: 0,
    };
    health.set(id, h);
  }
  return h;
}

/**
 * Register a connector and its manifest.
 *
 * The manifest is optional so a minimal adapter can be registered in one
 * line; everything it omits gets a default that is safe rather than
 * convenient (no secret reference, no capabilities, no sync).
 */
export function registerConnector(
  connector: SyncConnector,
  manifest?: Partial<ConnectorManifest>,
): void {
  connectors.set(connector.id, connector);
  healthOf(connector.id);
  const existing = manifests.get(connector.id);
  manifests.set(connector.id, {
    id: connector.id,
    kind: connector.kind,
    name: connector.name,
    version: manifest?.version ?? existing?.version ?? "0.0.0",
    mode: connector.mode,
    state: manifest?.state ?? existing?.state ?? "active",
    description: manifest?.description ?? existing?.description ?? "",
    auth: {
      scheme: manifest?.auth?.scheme ?? existing?.auth.scheme ?? "none",
      secretEnv:
        manifest?.auth?.secretEnv ?? existing?.auth.secretEnv ?? connector.secretEnv ?? null,
      headerName: manifest?.auth?.headerName ?? existing?.auth.headerName ?? null,
    },
    capabilities: manifest?.capabilities ?? existing?.capabilities ?? [],
    config: manifest?.config ?? existing?.config ?? {},
    configSchema: manifest?.configSchema ?? existing?.configSchema ?? [],
    limits: { ...DEFAULT_LIMITS, ...(manifest?.limits ?? existing?.limits ?? {}) },
    sync: {
      mode: manifest?.sync?.mode ?? existing?.sync.mode ?? "manual",
      intervalMinutes: manifest?.sync?.intervalMinutes ?? existing?.sync.intervalMinutes ?? 60,
      cursorPath: manifest?.sync?.cursorPath ?? existing?.sync.cursorPath ?? null,
      cursor: manifest?.sync?.cursor ?? existing?.sync.cursor ?? null,
      watermark: manifest?.sync?.watermark ?? existing?.sync.watermark ?? null,
    },
    mapping: manifest?.mapping ?? existing?.mapping ?? null,
    classification: manifest?.classification ?? existing?.classification ?? "internal",
  });
  persistConnectorManifest(connector.id);
}

/**
 * Mirror one manifest through the durable seam. Called on registration,
 * lifecycle changes, config updates and cursor advances: a connector's
 * state is operational data, and a restart must not silently revive a
 * suspended connector or rewind its sync cursor.
 */
export function persistConnectorManifest(id: string): void {
  const manifest = manifests.get(id);
  if (manifest) persistRecord("connector_manifest", id, manifest);
}

/**
 * Boot restore: apply durable manifests onto the connectors the code
 * registered at import time. A row for an id with no code connector is
 * kept in storage but not applied (the adapter was removed).
 */
export function restoreConnectorManifests(rows: ConnectorManifest[]): number {
  let applied = 0;
  for (const row of rows) {
    if (!row || typeof row.id !== "string" || !connectors.has(row.id)) continue;
    manifests.set(row.id, {
      ...row,
      limits: { ...DEFAULT_LIMITS, ...(row.limits ?? {}) },
    });
    applied += 1;
  }
  return applied;
}

/* ────────────────────────────────────────────
   Lifecycle
   ──────────────────────────────────────────── */

export function connectorManifest(id: string): ConnectorManifest | null {
  return manifests.get(id) ?? null;
}

export function listManifests(): ConnectorManifest[] {
  return [...manifests.values()];
}

export type LifecycleOutcome =
  { ok: true; manifest: ConnectorManifest } | { ok: false; reason: string };

/**
 * Move a connector through its lifecycle.
 *
 * Revocation is terminal on purpose: a revoked credential is a fact about the
 * past, and the way to get a working connection again is to register a new
 * version of the connector, not to flip a switch.
 */
export function setConnectorState(id: string, state: ConnectorState): LifecycleOutcome {
  const manifest = manifests.get(id);
  if (!manifest) return { ok: false, reason: `connector_not_found: ${id}` };
  if (manifest.state === "revoked" && state !== "revoked") {
    return {
      ok: false,
      reason:
        "this connector is revoked; register a new version rather than reviving the old credential",
    };
  }
  manifest.state = state;
  persistConnectorManifest(id);
  return { ok: true, manifest };
}

export function suspendConnector(id: string): LifecycleOutcome {
  return setConnectorState(id, "suspended");
}

export function resumeConnector(id: string): LifecycleOutcome {
  return setConnectorState(id, "active");
}

export function revokeConnector(id: string): LifecycleOutcome {
  return setConnectorState(id, "revoked");
}

export interface ConfigIssue {
  field: string;
  detail: string;
}

/**
 * Validate a connector's configuration against its schema.
 *
 * A configuration that fails validation is not stored: a half-configured
 * connector that looks enabled is the kind of thing that fails at 3am.
 */
export function validateConnectorConfig(
  id: string,
  config: Record<string, unknown>,
): { ok: boolean; issues: ConfigIssue[] } {
  const manifest = manifests.get(id);
  const issues: ConfigIssue[] = [];
  if (!manifest) {
    return { ok: false, issues: [{ field: "connector", detail: `unknown connector ${id}` }] };
  }
  for (const spec of manifest.configSchema) {
    const value = config[spec.field];
    const missing = value === undefined || value === null || value === "";
    if (missing) {
      if (spec.required) {
        issues.push({ field: spec.field, detail: `required (${spec.description})` });
      }
      continue;
    }
    const actual = typeof value;
    if (actual !== spec.type) {
      issues.push({
        field: spec.field,
        detail: `expected ${spec.type}, received ${actual}`,
      });
    }
  }
  for (const key of Object.keys(config)) {
    if (!manifest.configSchema.some((s) => s.field === key)) {
      issues.push({ field: key, detail: "not part of this connector's configuration" });
    }
  }
  return { ok: issues.length === 0, issues };
}

export function updateConnectorConfig(
  id: string,
  config: Record<string, string | number | boolean>,
): { ok: boolean; issues: ConfigIssue[]; manifest: ConnectorManifest | null } {
  const validation = validateConnectorConfig(id, config);
  if (!validation.ok) return { ok: false, issues: validation.issues, manifest: null };
  const manifest = manifests.get(id);
  if (!manifest) return { ok: false, issues: validation.issues, manifest: null };
  manifest.config = { ...manifest.config, ...config };
  persistConnectorManifest(id);
  return { ok: true, issues: [], manifest };
}

/**
 * Capability discovery: what each connector can actually do, and what the
 * platform offers in total. A capability nobody offers is still listed — it
 * is how a deployment sees the gap between what it needs and what it has.
 */
export interface CapabilityCatalogueEntry {
  id: string;
  description: string;
  offeredBy: { connectorId: string; read: boolean; write: boolean }[];
}

export function capabilityCatalogue(): CapabilityCatalogueEntry[] {
  const entries = new Map<string, CapabilityCatalogueEntry>();
  for (const manifest of manifests.values()) {
    for (const capability of manifest.capabilities) {
      const entry = entries.get(capability.id) ?? {
        id: capability.id,
        description: capability.description,
        offeredBy: [],
      };
      entry.offeredBy.push({
        connectorId: manifest.id,
        read: capability.read,
        write: capability.write,
      });
      entries.set(capability.id, entry);
    }
  }
  return [...entries.values()].sort((a, b) => a.id.localeCompare(b.id));
}

/* ────────────────────────────────────────────
   Error classification
   ──────────────────────────────────────────── */

const ERROR_CLASSES: { pattern: RegExp; cls: ConnectorErrorClass }[] = [
  {
    pattern: /\b(401|403)\b|unauthor|forbidden|invalid credential|token expired/i,
    cls: "authentication",
  },
  { pattern: /\b(429)\b|rate.?limit|too many requests/i, cls: "rate_limited" },
  { pattern: /timed? ?out|timeout|aborted/i, cls: "timeout" },
  {
    pattern: /schema|validation|malformed|unexpected field|missing field/i,
    cls: "schema_violation",
  },
  { pattern: /conflict|idempotenc/i, cls: "conflict" },
  { pattern: /\b(5\d\d)\b|unavailable|connection refused|dns/i, cls: "upstream_unavailable" },
];

/**
 * Classify a failure so the right thing happens next: a schema violation is
 * a human's problem, a rate limit is a wait, an authentication failure is a
 * credential's problem.
 */
export function classifyError(error: unknown): ConnectorErrorClass {
  const message = error instanceof Error ? error.message : String(error);
  for (const { pattern, cls } of ERROR_CLASSES) {
    if (pattern.test(message)) return cls;
  }
  return "unknown";
}

/* ────────────────────────────────────────────
   Mapping (the field-mapping editor's server side)
   ──────────────────────────────────────────── */

export interface MappingIssue {
  field: string;
  detail: string;
}

/**
 * Check a mapping against the canonical registry.
 *
 * A mapping may only name fields the contract declares, and it must not
 * leave a required field unaccounted for. Both mistakes are caught here,
 * before any upstream data is admitted.
 */
export function validateMapping(mapping: ConnectorMapping): {
  ok: boolean;
  issues: MappingIssue[];
} {
  const issues: MappingIssue[] = [];
  const contract = FIELD_OWNERSHIP[mapping.kind];
  if (!contract) {
    return { ok: false, issues: [{ field: "kind", detail: "unknown canonical kind" }] };
  }
  if (!mapping.externalIdPath) {
    issues.push({ field: "externalIdPath", detail: "the upstream id path is required" });
  }
  if (!mapping.externalSystem) {
    issues.push({ field: "externalSystem", detail: "the upstream system name is required" });
  }
  const known = new Set(contract.map((f) => f.field));
  const mapped = new Set<string>();
  for (const rule of mapping.rules) {
    if (!known.has(rule.field)) {
      issues.push({
        field: rule.field,
        detail: `not part of the ${mapping.kind} contract`,
      });
      continue;
    }
    if (mapped.has(rule.field)) {
      issues.push({ field: rule.field, detail: "mapped twice" });
    }
    mapped.add(rule.field);
    if (!rule.constant && !rule.from) {
      issues.push({ field: rule.field, detail: "no upstream path and no constant" });
    }
  }
  for (const spec of contract) {
    if (
      spec.required &&
      !mapped.has(spec.field) &&
      !["canonicalId", "externalRefs"].includes(spec.field)
    ) {
      issues.push({
        field: spec.field,
        detail: "required by the contract, so the mapping must place it",
      });
    }
  }
  return { ok: issues.length === 0, issues };
}

/**
 * Store a mapping on a connector, after checking it.
 *
 * A rejected mapping is not stored: a connector that believes it has a
 * mapping it does not have would fail on the next delivery, in production.
 */
export function setConnectorMapping(
  id: string,
  mapping: ConnectorMapping,
): { ok: boolean; issues: MappingIssue[]; manifest: ConnectorManifest | null } {
  const manifest = manifests.get(id);
  if (!manifest) {
    return {
      ok: false,
      issues: [{ field: "connector", detail: `unknown connector ${id}` }],
      manifest: null,
    };
  }
  const validation = validateMapping(mapping);
  if (!validation.ok) return { ok: false, issues: validation.issues, manifest: null };
  manifest.mapping = mapping;
  return { ok: true, issues: [], manifest };
}

/**
 * Run a sample upstream payload through a mapping and show what it becomes.
 *
 * This is how an operator checks a mapping without waiting for the next
 * real delivery: the sample is translated by the same code the sync uses.
 */
export function previewMapping(
  mapping: ConnectorMapping,
  payload: unknown,
): {
  ok: boolean;
  record: ReturnType<typeof mapToCanonical>["record"];
  issues: { field: string; detail: string }[];
} {
  const result = mapToCanonical(mapping, payload);
  return { ok: result.ok, record: result.record, issues: result.issues };
}

/** The upstream paths a mapping reads, for the editor's summary. */
export function mappingPaths(mapping: ConnectorMapping): string[] {
  const paths = [mapping.externalIdPath];
  for (const rule of mapping.rules) {
    if (rule.from) paths.push(rule.from);
  }
  return paths.filter(Boolean);
}

/** Read one upstream value, so the editor can show what the payload holds. */
export function sampleValue(payload: unknown, path: string): unknown {
  return readPath(payload, path);
}

/* ────────────────────────────────────────────
   Status
   ──────────────────────────────────────────── */

export function listConnectors(): ConnectorStatus[] {
  return [...connectors.values()].map((c) => {
    const h = healthOf(c.id);
    const manifest = manifests.get(c.id);
    const secretConfigured =
      manifest?.auth.secretEnv === null || manifest?.auth.secretEnv === undefined
        ? true
        : hasSecret(manifest.auth.secretEnv);
    const state = manifest?.state ?? "active";
    const freshnessSeconds = h.lastSyncAt
      ? Math.max(0, Math.round((Date.now() - Date.parse(h.lastSyncAt)) / 1000))
      : null;
    return {
      id: c.id,
      kind: c.kind,
      name: c.name,
      version: manifest?.version ?? "0.0.0",
      mode: c.mode,
      state,
      enabled: state === "active" && secretConfigured,
      description: manifest?.description ?? "",
      authScheme: manifest?.auth.scheme ?? "none",
      secretEnv: manifest?.auth.secretEnv ?? c.secretEnv ?? null,
      secretConfigured,
      capabilities: manifest?.capabilities ?? [],
      limits: manifest?.limits ?? DEFAULT_LIMITS,
      sync: manifest?.sync ?? {
        mode: "manual",
        intervalMinutes: 60,
        cursorPath: null,
        cursor: null,
        watermark: null,
      },
      classification: manifest?.classification ?? "internal",
      mapping: manifest?.mapping ?? null,
      lastSyncAt: h.lastSyncAt,
      lastAttemptAt: h.lastAttemptAt,
      lastError: h.lastError,
      lastErrorClass: h.lastErrorClass,
      ingested: h.ingested,
      deadLettered: h.deadLettered,
      failures: h.failures,
      processed: h.processed,
      freshnessSeconds,
    };
  });
}

export function connectorById(id: string): SyncConnector | null {
  return connectors.get(id) ?? null;
}

/**
 * Remove a connector from the registry.
 *
 * Used when a connector version is replaced — a revoked connector gives way
 * to a new one with its own id — and by tests that register adapters of
 * their own, so a test connector cannot leak into another test's view of
 * the registry.
 */
export function unregisterConnector(id: string): boolean {
  manifests.delete(id);
  health.delete(id);
  return connectors.delete(id);
}

/* ────────────────────────────────────────────
   Sync
   ──────────────────────────────────────────── */

/** Run a pull → map → ingest cycle. `dryRun` validates without admitting. */
export async function runConnectorSync(
  id: string,
  opts: { dryRun?: boolean } = {},
): Promise<SyncResult> {
  const connector = connectors.get(id);
  if (!connector) throw new Error(`connector_not_found: ${id}`);
  const manifest = manifests.get(id);
  if (manifest?.state === "revoked") {
    return {
      connectorId: id,
      dryRun: Boolean(opts.dryRun),
      pulled: 0,
      report: null,
      skippedReason: `revoked: ${id} may not be used again`,
      errorClass: "authentication",
    };
  }
  if (manifest?.state === "suspended") {
    return {
      connectorId: id,
      dryRun: Boolean(opts.dryRun),
      pulled: 0,
      report: null,
      skippedReason: `suspended: ${id} is paused by an operator`,
    };
  }
  const secretEnv = manifest?.auth.secretEnv ?? connector.secretEnv;
  if (secretEnv && !hasSecret(secretEnv)) {
    return {
      connectorId: id,
      dryRun: Boolean(opts.dryRun),
      pulled: 0,
      report: null,
      skippedReason: `disabled: ${secretEnv} is not set`,
      errorClass: "authentication",
    };
  }
  const h = healthOf(id);
  h.lastAttemptAt = new Date().toISOString();
  const limits = manifest?.limits ?? DEFAULT_LIMITS;

  // The per-connector rate budget is now enforced, not just declared: a
  // connector cannot hammer its upstream past its own limit.
  const bucket = rateLimit(`connector:${id}`, limits.rateLimitPerMinute, 60_000);
  if (!bucket.success) {
    h.lastErrorClass = "rate_limited";
    h.failures += 1;
    return {
      connectorId: id,
      dryRun: Boolean(opts.dryRun),
      pulled: 0,
      report: null,
      skippedReason: `rate_limited: ${limits.rateLimitPerMinute}/min exhausted for ${id}`,
      errorClass: "rate_limited",
    };
  }

  // Bounded attempts with a timeout each. Only classes that can succeed
  // later are retried; an auth or schema failure would fail identically.
  let events: JourneyEvent[] | null = null;
  let lastError: unknown = null;
  for (let attempt = 0; attempt <= limits.maxRetries; attempt++) {
    if (attempt > 0) {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, limits.backoffBaseMs * 2 ** (attempt - 1));
      await promise;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), limits.timeoutMs);
    try {
      events = await connector.fetchEvents({ signal: controller.signal });
      lastError = null;
      break;
    } catch (err) {
      lastError = err;
      const cls = classifyError(err);
      const retryable =
        cls === "timeout" || cls === "rate_limited" || cls === "upstream_unavailable";
      if (!retryable) break;
    } finally {
      clearTimeout(timer);
    }
  }
  if (events === null) {
    const message = lastError instanceof Error ? lastError.message : String(lastError);
    const errorClass = classifyError(lastError);
    h.lastError = message;
    h.lastErrorClass = errorClass;
    h.failures += 1;
    return {
      connectorId: id,
      dryRun: Boolean(opts.dryRun),
      pulled: 0,
      report: null,
      skippedReason: `sync_failed: ${message}`,
      errorClass,
    };
  }
  try {
    if (opts.dryRun) {
      return { connectorId: id, dryRun: true, pulled: events.length, report: null };
    }
    const report = ingestEvents(events as unknown[]);
    h.lastSyncAt = new Date().toISOString();
    h.lastError = null;
    h.lastErrorClass = null;
    h.ingested += report.accepted.length;
    h.deadLettered += report.quarantined.length;
    h.processed += events.length;
    // The watermark moves to the newest thing admitted, so a reconciliation
    // run knows where it got to.
    const newest = events
      .map((e) => e.occurredAt)
      .filter(Boolean)
      .sort()
      .pop();
    if (newest && manifest) manifest.sync.watermark = newest;
    return { connectorId: id, dryRun: false, pulled: events.length, report };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const errorClass = classifyError(err);
    h.lastError = message;
    h.lastErrorClass = errorClass;
    h.failures += 1;
    return {
      connectorId: id,
      dryRun: Boolean(opts.dryRun),
      pulled: 0,
      report: null,
      skippedReason: `sync_failed: ${message}`,
      errorClass,
    };
  }
}

/** The incremental cursor a connector has consumed. */
export function connectorCursor(id: string): string | null {
  return manifests.get(id)?.sync.cursor ?? null;
}

export function setConnectorCursor(id: string, cursor: string): boolean {
  const manifest = manifests.get(id);
  if (!manifest) return false;
  manifest.sync.cursor = cursor;
  persistConnectorManifest(manifest.id);
  return true;
}

/* ────────────────────────────────────────────
   Webhook verification (HMAC-SHA256, replay window)
   ──────────────────────────────────────────── */

export const WEBHOOK_MAX_SKEW_SECONDS = 300;

export interface WebhookVerification {
  ok: boolean;
  reason?: "missing_signature" | "stale_timestamp" | "bad_signature" | "secret_not_configured";
}

/**
 * Verify `x-astrolabe-signature` (format: `sha256=<hex>`) and
 * `x-astrolabe-timestamp` (unix seconds) over the RAW body bytes.
 * Comparison is constant-time; the timestamp window blocks replay.
 */
export function verifyWebhookSignature(input: {
  rawBody: string;
  signatureHeader: string | null;
  timestampHeader: string | null;
  secret: string | undefined;
  nowSeconds?: number;
}): WebhookVerification {
  const { rawBody, signatureHeader, timestampHeader, secret } = input;
  if (!secret) return { ok: false, reason: "secret_not_configured" };
  if (!signatureHeader || !signatureHeader.startsWith("sha256=")) {
    return { ok: false, reason: "missing_signature" };
  }
  const ts = Number(timestampHeader ?? "");
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  if (!Number.isFinite(ts) || Math.abs(now - ts) > WEBHOOK_MAX_SKEW_SECONDS) {
    return { ok: false, reason: "stale_timestamp" };
  }
  const expected = createHmac("sha256", secret).update(`${timestampHeader}.${rawBody}`).digest();
  let provided: Buffer;
  try {
    provided = Buffer.from(signatureHeader.slice("sha256=".length), "hex");
  } catch {
    return { ok: false, reason: "bad_signature" };
  }
  if (provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    return { ok: false, reason: "bad_signature" };
  }
  return { ok: true };
}

/** Deterministic event id so a redelivered webhook collapses in ingestion. */
export function webhookEventId(connectorId: string, upstreamId: string): string {
  return `wh-${connectorId}-${createHmac("sha256", "astrolabe-webhook-id").update(upstreamId).digest("hex").slice(0, 24)}`;
}

/** Test/seed hook: wipe per-connector health counters. */
export function resetConnectorHealth(): void {
  health.clear();
}

/* ────────────────────────────────────────────
   Reference connectors (offline, deterministic)
   ──────────────────────────────────────────── */

function event(
  id: string,
  employeeId: string,
  stepKey: string,
  type: JourneyEvent["type"],
  occurredAt: string,
  source: string,
): JourneyEvent {
  return {
    id,
    employeeId,
    stepKey,
    type,
    occurredAt,
    recordedAt: occurredAt,
    source,
    payloadHash: createHmac("sha256", "connector-hash")
      .update(`${id}|${employeeId}|${stepKey}|${type}|${occurredAt}`)
      .digest("hex"),
  };
}

/**
 * Reference HRIS adapter: reports "record changed" facts for the frozen
 * synthetic pack. A real adapter implements the same contract
 * (`fetchEvents`) with an authenticated HTTP client and a change-detection
 * query (e.g. effective-dated reports); the rest of the pipeline is
 * identical.
 */
const hrisConnector: SyncConnector = {
  id: "hris-primary",
  kind: "hris",
  name: "HRIS (reference adapter — synthetic pack)",
  mode: "simulated",
  secretEnv: null,
  async fetchEvents() {
    // Deterministic: onboarding visa step started for every onboarding
    // employee whose HRIS record shows an active visa requirement. The
    // ingestion layer dedupes against previously delivered ids.
    return employees
      .filter((e) => e.journeyType === "onboarding")
      .map((e) =>
        event(
          `hris-${e.id}-visa`,
          e.id,
          "ob_visa_application",
          "started",
          e.startDate,
          "hris-connector",
        ),
      );
  },
};

/**
 * Reference ITSM adapter: projects open service requests into the journey
 * log so ticket movement (acknowledged / in progress) is visible to the
 * engine's waiting-on-owner signals without waiting for manual entry.
 */
const itsmConnector: SyncConnector = {
  id: "itsm-primary",
  kind: "itsm",
  name: "ITSM (reference adapter — synthetic pack)",
  mode: "simulated",
  secretEnv: null,
  async fetchEvents() {
    return serviceRequests
      .filter((r) => r.status === "submitted" || r.status === "acknowledged")
      .map((r) => {
        const stepKey =
          r.type === "it_kit" || r.type === "system_access"
            ? "ob_access_provisioned"
            : r.type === "visa"
              ? "ob_visa_application"
              : r.type === "payroll"
                ? "mb_payroll_change"
                : r.type === "training"
                  ? "ob_training_booked"
                  : r.type === "relocation"
                    ? "ob_relocation_allowance"
                    : r.type === "facilities"
                      ? "ob_housing_arranged"
                      : "ob_offer_signed";
        return event(
          `itsm-${r.id}`,
          r.employeeId,
          stepKey,
          "waiting_owner",
          r.openedAt,
          "itsm-connector",
        );
      });
  },
};

registerConnector(hrisConnector, {
  version: "1.0.0",
  description:
    "Reference HRIS adapter. Reports effective-dated employee changes as journey events.",
  // A simulated adapter holds no credential: there is no upstream to
  // authenticate to. A live adapter replaces this with its own scheme and a
  // secret REFERENCE (the name of an environment variable — never its value).
  auth: { scheme: "none", secretEnv: null, headerName: null },
  capabilities: [
    {
      id: "employee.read",
      description: "Read employee master data and reporting lines.",
      read: true,
      write: false,
      operations: ["employee"],
    },
    {
      id: "org_unit.read",
      description: "Read the organisational structure.",
      read: true,
      write: false,
      operations: ["org_unit"],
    },
  ],
  configSchema: [
    { field: "baseUrl", type: "string", required: true, description: "The HRIS API root." },
    {
      field: "intervalMinutes",
      type: "number",
      required: false,
      description: "Reconciliation interval.",
    },
  ],
  config: { baseUrl: "https://synthetic.invalid/hris", intervalMinutes: 60 },
  limits: { timeoutMs: 8_000, maxRetries: 3, rateLimitPerMinute: 60, backoffBaseMs: 500 },
  sync: {
    mode: "webhook_first",
    intervalMinutes: 60,
    cursorPath: "meta.nextCursor",
    cursor: null,
    watermark: null,
  },
  classification: "confidential",
});

registerConnector(itsmConnector, {
  version: "1.0.0",
  description:
    "Reference ITSM adapter. Projects external ticket state into the journey log so waiting-on-owner is real.",
  // As with the HRIS adapter: simulated, so no credential. The live form of
  // this connector uses an API-key header with the secret referenced by
  // environment-variable name only.
  auth: { scheme: "none", secretEnv: null, headerName: null },
  capabilities: [
    {
      id: "service_request.read",
      description: "Read ticket state and assignment.",
      read: true,
      write: false,
      operations: ["service_request"],
    },
    {
      id: "service_request.write",
      description: "Create and update tickets in the external system.",
      read: false,
      write: true,
      operations: ["service_request"],
    },
  ],
  configSchema: [
    { field: "baseUrl", type: "string", required: true, description: "The ITSM API root." },
    { field: "timeoutMs", type: "number", required: false, description: "Per-call timeout." },
  ],
  config: { baseUrl: "https://synthetic.invalid/itsm", timeoutMs: 10_000 },
  limits: { timeoutMs: 10_000, maxRetries: 3, rateLimitPerMinute: 120, backoffBaseMs: 500 },
  sync: {
    mode: "webhook_first",
    intervalMinutes: 30,
    cursorPath: "meta.nextCursor",
    cursor: null,
    watermark: null,
  },
  classification: "confidential",
});

/* ────────────────────────────────────────────
   Asynchronous execution (§9)
   ──────────────────────────────────────────── */

/**
 * Enqueue a connector sync as a durable job instead of awaiting it in the
 * request. The idempotency key means a double-click, a retried request or a
 * scheduler that fires twice runs the connector once. The caller may pass a
 * key (e.g. a scheduler window) or accept the minute bucket default.
 */
export function enqueueConnectorSync(
  connectorId: string,
  opts: { dryRun?: boolean; idempotencyKey?: string; now?: Date } = {},
): EnqueueResult {
  if (!connectors.has(connectorId)) throw new Error(`connector_not_found: ${connectorId}`);
  const now = opts.now ?? new Date();
  return enqueueJob({
    kind: "connector_sync",
    target: connectorId,
    payload: { connectorId, dryRun: Boolean(opts.dryRun) },
    // Tenant-qualified: this deployment is one tenant ("default"), but the
    // key shape is what keeps two tenants' jobs from ever collapsing into
    // one another's dedupe slot.
    idempotencyKey:
      opts.idempotencyKey ??
      `default:connector_sync:${connectorId}:${now.toISOString().slice(0, 16)}`,
    now,
  });
}

registerJobHandler("connector_sync", async (job) => {
  const connectorId = String(job.payload.connectorId ?? job.target);
  const result = await runConnectorSync(connectorId, { dryRun: job.payload.dryRun === true });
  // A connector that reports a skipped/failed sync is a failed job, not a
  // success: the queue must retry it or dead-letter it for a human.
  if (result.skippedReason?.startsWith("sync_failed")) throw new Error(result.skippedReason);
  if (result.skippedReason?.startsWith("disabled")) throw new Error(result.skippedReason);
  if (result.skippedReason?.startsWith("revoked")) throw new Error(result.skippedReason);
  return result;
});
