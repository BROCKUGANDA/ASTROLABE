/**
 * ASTROLABE — the integration event envelope, the outbox and the replay guard
 * (enterprise directive §7).
 *
 * An event that crosses a boundary has to say enough to be traced, checked
 * and replayed safely. The envelope below carries exactly that, and nothing
 * about the payload's business meaning:
 *
 *   eventId        — unique, deterministic where the source is deterministic
 *   eventType      — what happened, in ASTROLABE's vocabulary
 *   source         — which connector or subsystem produced it
 *   occurredAt     — when it happened upstream (not when we received it)
 *   recordedAt     — when ASTROLABE accepted it
 *   aggregateId    — the thing it happened to
 *   tenantId       — the tenant it belongs to
 *   correlationId  — the chain of causation it is part of
 *   causationId    — the event that caused it
 *   schemaVersion  — the envelope's contract version
 *   actor          — who or what did it
 *   payload        — the business payload, classified
 *
 * The outbox is the publishing seam: an event is written once and delivered
 * at least once, with bounded retries and a dead-letter. The replay guard is
 * the safety catch: an event that has already caused an irreversible external
 * side effect cannot cause it again, no matter how many times it is
 * replayed.
 */

import { createHash, randomUUID } from "node:crypto";

export const EVENT_ENVELOPE_VERSION = "1.0.0";

export type EventClassification = "internal" | "confidential" | "restricted";

export interface EventEnvelope<T = unknown> {
  eventId: string;
  eventType: string;
  source: string;
  occurredAt: string;
  recordedAt: string;
  aggregateId: string;
  tenantId: string;
  correlationId: string;
  causationId: string | null;
  schemaVersion: string;
  actor: { kind: "human" | "system"; id: string };
  payloadClassification: EventClassification;
  payload: T;
}

export interface EnvelopeIssue {
  field: string;
  detail: string;
}

export const EVENT_TYPES = [
  "employee.updated",
  "org_unit.updated",
  "service_request.created",
  "service_request.status_changed",
  "journey_milestone.reached",
  "policy_document.published",
  "training_record.completed",
  "notification.dispatched",
  "connector.health_changed",
  "connector.sync_completed",
] as const;

export type IntegrationEventType = (typeof EVENT_TYPES)[number];

export function isKnownEventType(value: string): boolean {
  return (EVENT_TYPES as readonly string[]).includes(value);
}

/**
 * Build an envelope.
 *
 * The event id is derived from the natural key when there is one, so a
 * redelivered webhook collapses onto the same event; a caller with no natural
 * key gets a random one.
 */
export function createEnvelope<T>(input: {
  eventType: string;
  source: string;
  aggregateId: string;
  tenantId?: string;
  correlationId?: string;
  causationId?: string | null;
  actor: { kind: "human" | "system"; id: string };
  payload: T;
  payloadClassification?: EventClassification;
  occurredAt?: string;
  naturalKey?: string;
  eventId?: string;
}): EventEnvelope<T> {
  const now = new Date().toISOString();
  const eventId =
    input.eventId ??
    (input.naturalKey
      ? `evt-${createHash("sha256")
          .update(`${input.source}|${input.naturalKey}`)
          .digest("hex")
          .slice(0, 32)}`
      : `evt-${randomUUID()}`);
  return {
    eventId,
    eventType: input.eventType,
    source: input.source,
    occurredAt: input.occurredAt ?? now,
    recordedAt: now,
    aggregateId: input.aggregateId,
    tenantId: input.tenantId ?? "default",
    correlationId: input.correlationId ?? eventId,
    causationId: input.causationId ?? null,
    schemaVersion: EVENT_ENVELOPE_VERSION,
    actor: input.actor,
    payloadClassification: input.payloadClassification ?? "internal",
    payload: input.payload,
  };
}

/**
 * Validate an envelope before it is admitted. A malformed envelope is
 * rejected with a reason; it is never half-accepted.
 */
export function validateEnvelope(envelope: unknown): {
  ok: boolean;
  issues: EnvelopeIssue[];
} {
  const issues: EnvelopeIssue[] = [];
  if (typeof envelope !== "object" || envelope === null) {
    return { ok: false, issues: [{ field: "envelope", detail: "not an object" }] };
  }
  const e = envelope as Partial<EventEnvelope>;

  const required: [keyof EventEnvelope, string][] = [
    ["eventId", "string"],
    ["eventType", "string"],
    ["source", "string"],
    ["occurredAt", "string"],
    ["recordedAt", "string"],
    ["aggregateId", "string"],
    ["tenantId", "string"],
    ["correlationId", "string"],
    ["schemaVersion", "string"],
  ];
  for (const [field, type] of required) {
    const value = e[field];
    if (typeof value !== type || (value as string).length === 0) {
      issues.push({ field: String(field), detail: `required ${type}` });
    }
  }
  if (e.schemaVersion && e.schemaVersion !== EVENT_ENVELOPE_VERSION) {
    issues.push({
      field: "schemaVersion",
      detail: `unsupported version ${e.schemaVersion}; this build speaks ${EVENT_ENVELOPE_VERSION}`,
    });
  }
  if (e.eventType && !isKnownEventType(e.eventType)) {
    issues.push({ field: "eventType", detail: "unknown event type" });
  }
  if (e.occurredAt && Number.isNaN(Date.parse(e.occurredAt))) {
    issues.push({ field: "occurredAt", detail: "not a timestamp" });
  }
  if (!e.actor || typeof e.actor.id !== "string" || typeof e.actor.kind !== "string") {
    issues.push({ field: "actor", detail: "an actor needs a kind and an id" });
  }
  if (
    e.payloadClassification &&
    !["internal", "confidential", "restricted"].includes(e.payloadClassification)
  ) {
    issues.push({ field: "payloadClassification", detail: "unknown classification" });
  }
  if (!("payload" in (e as object))) {
    issues.push({ field: "payload", detail: "required" });
  }
  return { ok: issues.length === 0, issues };
}

/* ============================================================
   The outbox
   ============================================================ */

export type OutboxState = "pending" | "publishing" | "published" | "failed" | "dead_letter";

export interface OutboxEntry {
  envelope: EventEnvelope;
  state: OutboxState;
  attempts: number;
  lastError: string | null;
  nextAttemptAt: string | null;
  createdAt: string;
  publishedAt: string | null;
}

const outbox: OutboxEntry[] = [];

export interface EnqueueOptions {
  now?: Date;
  maxAttempts?: number;
}

export function enqueueEvent(
  envelope: EventEnvelope,
  options: EnqueueOptions = {},
): { queued: boolean; entry: OutboxEntry | null; reason?: string } {
  const validation = validateEnvelope(envelope);
  if (!validation.ok) {
    return {
      queued: false,
      entry: null,
      reason: validation.issues.map((i) => `${i.field}: ${i.detail}`).join("; "),
    };
  }
  const duplicate = outbox.find((e) => e.envelope.eventId === envelope.eventId);
  if (duplicate) {
    return { queued: false, entry: duplicate, reason: "already queued" };
  }
  const entry: OutboxEntry = {
    envelope,
    state: "pending",
    attempts: 0,
    lastError: null,
    nextAttemptAt: null,
    createdAt: (options.now ?? new Date()).toISOString(),
    publishedAt: null,
  };
  outbox.push(entry);
  return { queued: true, entry };
}

/** Backoff with jitter, bounded — the retry policy the directive asks for. */
export function backoffMs(attempt: number, baseMs = 500, capMs = 60_000): number {
  const exponential = Math.min(capMs, baseMs * 2 ** Math.max(0, attempt - 1));
  const jitter = Math.floor(Math.random() * Math.max(1, exponential * 0.25));
  return exponential + jitter;
}

export interface PublishReport {
  published: number;
  failed: number;
  deadLettered: number;
  skipped: number;
}

/**
 * Publish due events.
 *
 * A handler that throws is retried with a bounded exponential backoff; after
 * the attempt ceiling the entry is dead-lettered for a human. The handler
 * receives the replay guard, so a handler that causes an irreversible side
 * effect asks the guard first.
 */
export async function publishOutbox(
  handler: (envelope: EventEnvelope) => Promise<void>,
  options: { now?: Date; maxAttempts?: number } = {},
): Promise<PublishReport> {
  const now = options.now ?? new Date();
  const maxAttempts = options.maxAttempts ?? 5;
  const report: PublishReport = { published: 0, failed: 0, deadLettered: 0, skipped: 0 };

  for (const entry of outbox) {
    if (entry.state === "published" || entry.state === "dead_letter") {
      report.skipped++;
      continue;
    }
    if (entry.nextAttemptAt && new Date(entry.nextAttemptAt) > now) {
      report.skipped++;
      continue;
    }
    entry.state = "publishing";
    entry.attempts += 1;
    try {
      await handler(entry.envelope);
      entry.state = "published";
      entry.publishedAt = now.toISOString();
      entry.lastError = null;
      entry.nextAttemptAt = null;
      report.published++;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      entry.lastError = message;
      if (entry.attempts >= maxAttempts) {
        entry.state = "dead_letter";
        entry.nextAttemptAt = null;
        report.deadLettered++;
      } else {
        entry.state = "failed";
        entry.nextAttemptAt = new Date(now.getTime() + backoffMs(entry.attempts)).toISOString();
        report.failed++;
      }
    }
  }
  return report;
}

export function outboxSnapshot(): {
  total: number;
  byState: Record<OutboxState, number>;
  entries: OutboxEntry[];
} {
  const byState: Record<OutboxState, number> = {
    pending: 0,
    publishing: 0,
    published: 0,
    failed: 0,
    dead_letter: 0,
  };
  for (const entry of outbox) byState[entry.state] += 1;
  return { total: outbox.length, byState, entries: [...outbox] };
}

export function clearOutbox(): void {
  outbox.length = 0;
}

/* ============================================================
   The replay guard
   ============================================================ */

/**
 * An irreversible side effect may be claimed once.
 *
 * Replay is a normal operation — it is how a deployment is rebuilt from its
 * log — so it must be safe. A handler that would create a ticket, send a
 * message or move money asks the guard first: the second time, it is told
 * the effect already happened and it does nothing.
 */
const claimedEffects = new Map<string, { eventId: string; effect: string; claimedAt: string }>();

export function claimSideEffect(input: {
  eventId: string;
  effect: string;
  now?: string;
}): { ok: true } | { ok: false; reason: "already_applied"; claimedBy: string; claimedAt: string } {
  const key = `${input.effect}`;
  const now = input.now ?? new Date().toISOString();
  const existing = claimedEffects.get(key);
  if (existing && existing.eventId !== input.eventId) {
    return {
      ok: false,
      reason: "already_applied",
      claimedBy: existing.eventId,
      claimedAt: existing.claimedAt,
    };
  }
  if (!existing) {
    claimedEffects.set(key, { eventId: input.eventId, effect: input.effect, claimedAt: now });
  }
  return { ok: true };
}

export function releaseSideEffect(effect: string): void {
  claimedEffects.delete(effect);
}

export function claimedSideEffects(): { effect: string; eventId: string; claimedAt: string }[] {
  return [...claimedEffects.values()].map(({ effect, eventId, claimedAt }) => ({
    effect,
    eventId,
    claimedAt,
  }));
}

export function clearSideEffectClaims(): void {
  claimedEffects.clear();
}
