/**
 * ASTROLABE — Connector framework (flagship directive §9).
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
 *  - IMPLEMENTED + TESTED: the framework itself (registry, health state,
 *    webhook receiver with HMAC-SHA256 signature verification and a
 *    replay window, dry-run mode, mapping contract), plus two reference
 *    connectors — `simulated-hris` and `simulated-itsm` — which run
 *    offline against the synthetic pack so the whole path is exercisable
 *    in CI and on stage.
 *  - NOT BUILT (and not claimed): live credentials, real API clients for
 *    Workday/SuccessFactors/ServiceNow, scheduled sync, and a queue with
 *    retry/backoff. Those slot into `SyncConnector.fetchEvents` behind a
 *    network client; the ingestion path, dedupe, dead-lettering and
 *    replay already exist and are shared with the webhook path.
 *
 * Security posture:
 *  - Webhooks are verified with HMAC-SHA256 over the RAW request body using
 *    a per-connector secret from the environment. The signature header is
 *    `x-astrolabe-signature: sha256=<hex>`. Requests outside a ±5 minute
 *    replay window, or with a missing/invalid signature, are rejected
 *    before the body is parsed.
 *  - Secrets are never logged, never returned by any API, and never sent
 *    to the browser. A missing secret means the connector is disabled,
 *    never "open".
 */

import { createHmac, timingSafeEqual } from "node:crypto";
import { ingestEvents, type IngestReport } from "@/lib/events/store";
import { enqueueJob, registerJobHandler, type EnqueueResult } from "@/lib/execution/queue";
import type { JourneyEvent } from "@/lib/data/pack";
import { employees, serviceRequests } from "@/lib/data/pack";

export type ConnectorKind = "hris" | "identity" | "itsm" | "learning" | "facilities";

export interface ConnectorStatus {
  id: string;
  kind: ConnectorKind;
  name: string;
  /** "simulated" — offline reference adapter; "live" reserved for a real deployment. */
  mode: "simulated" | "live";
  enabled: boolean;
  /** Name of the env var holding the shared webhook secret; its presence gates the connector. */
  secretEnv: string | null;
  secretConfigured: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  ingested: number;
  deadLettered: number;
}

export interface SyncResult {
  connectorId: string;
  dryRun: boolean;
  pulled: number;
  report: IngestReport | null;
  skippedReason?: string;
}

export interface SyncConnector {
  readonly id: string;
  readonly kind: ConnectorKind;
  readonly name: string;
  readonly mode: "simulated" | "live";
  readonly secretEnv: string | null;
  /** Pull new events from the source and return them in pack-event shape. */
  fetchEvents(): Promise<JourneyEvent[]>;
}

/* ────────────────────────────────────────────
   Connector registry
   ──────────────────────────────────────────── */

const connectors = new Map<string, SyncConnector>();
const health = new Map<
  string,
  { lastSyncAt: string | null; lastError: string | null; ingested: number; deadLettered: number }
>();

function healthOf(id: string) {
  let h = health.get(id);
  if (!h) {
    h = { lastSyncAt: null, lastError: null, ingested: 0, deadLettered: 0 };
    health.set(id, h);
  }
  return h;
}

export function registerConnector(connector: SyncConnector): void {
  connectors.set(connector.id, connector);
  healthOf(connector.id);
}

export function listConnectors(): ConnectorStatus[] {
  return [...connectors.values()].map((c) => {
    const h = healthOf(c.id);
    return {
      id: c.id,
      kind: c.kind,
      name: c.name,
      mode: c.mode,
      enabled: c.secretEnv === null || Boolean(process.env[c.secretEnv]),
      secretEnv: c.secretEnv,
      secretConfigured: c.secretEnv === null ? true : Boolean(process.env[c.secretEnv]),
      lastSyncAt: h.lastSyncAt,
      lastError: h.lastError,
      ingested: h.ingested,
      deadLettered: h.deadLettered,
    };
  });
}

export function connectorById(id: string): SyncConnector | null {
  return connectors.get(id) ?? null;
}

/** Run a pull → map → ingest cycle. `dryRun` validates without admitting. */
export async function runConnectorSync(
  id: string,
  opts: { dryRun?: boolean } = {},
): Promise<SyncResult> {
  const connector = connectors.get(id);
  if (!connector) throw new Error(`connector_not_found: ${id}`);
  if (connector.secretEnv && !process.env[connector.secretEnv]) {
    return {
      connectorId: id,
      dryRun: Boolean(opts.dryRun),
      pulled: 0,
      report: null,
      skippedReason: `disabled: ${connector.secretEnv} is not set`,
    };
  }
  const h = healthOf(id);
  try {
    const events = await connector.fetchEvents();
    if (opts.dryRun) {
      return { connectorId: id, dryRun: true, pulled: events.length, report: null };
    }
    const report = ingestEvents(events as unknown[]);
    h.lastSyncAt = new Date().toISOString();
    h.lastError = null;
    h.ingested += report.accepted.length;
    h.deadLettered += report.quarantined.length;
    return { connectorId: id, dryRun: false, pulled: events.length, report };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    h.lastError = message;
    return {
      connectorId: id,
      dryRun: Boolean(opts.dryRun),
      pulled: 0,
      report: null,
      skippedReason: `sync_failed: ${message}`,
    };
  }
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
 * synthetic pack. A real Workday/SuccessFactors adapter implements the
 * same contract (`fetchEvents`) with an authenticated HTTP client and a
 * change-detection query (e.g. effective-dated reports); the rest of the
 * pipeline is identical.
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

registerConnector(hrisConnector);
registerConnector(itsmConnector);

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
    idempotencyKey:
      opts.idempotencyKey ?? `connector_sync:${connectorId}:${now.toISOString().slice(0, 16)}`,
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
  return result;
});
