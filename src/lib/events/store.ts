/**
 * ASTROLABE — Idempotent journey-event ingestion (flagship directive §9).
 *
 * The engine replays an append-only event log, but nothing owned the front
 * door: a connector could deliver the same event twice, deliver a completion
 * before its start, or deliver a conflicting payload under a reused id, and
 * each of those used to land directly in the pack arrays.
 *
 * This module is that front door. `ingestEvents` is pure and total:
 *  - malformed events (missing id/employee/step, unparseable timestamps,
 *    unknown type) are quarantined with a reason code, never thrown away
 *    silently and never admitted;
 *  - an exact redelivery (same id, same payloadHash) is a duplicate: counted,
 *    admitted once — at-least-once delivery becomes effectively-once;
 *  - the same id with a different payloadHash is a conflict: the FIRST
 *    delivery wins, the conflict goes to the dead-letter list for a human to
 *    reconcile, because two systems disagreeing about what happened cannot
 *    be resolved by arrival order alone;
 *  - accepted events are returned in replay order (occurredAt, recordedAt,
 *    id) regardless of arrival order, so an out-of-order batch replays to
 *    the same state as an in-order one.
 *
 * The store singleton mirrors the escalation/audit stores: in-memory for the
 * competition build, with the same row shape a durable append-only table
 * would carry. It does NOT feed the live engine automatically — admission
 * here is the auditable decision point a connector writes to, and an operator
 * reconciles the dead-letter list before anything is applied. That boundary
 * is stated in docs/enterprise rather than implied.
 */

import type { JourneyEvent } from "@/lib/data/pack";
import { persistRecord } from "@/lib/persistence/durable";

export const EVENT_TYPES: JourneyEvent["type"][] = [
  "started",
  "completed",
  "blocked",
  "unblocked",
  "waiting_employee",
  "waiting_owner",
  "skipped",
  "note",
];

export type QuarantineReason =
  | "missing_id"
  | "missing_employee"
  | "missing_step"
  | "unknown_type"
  | "invalid_occurred_at"
  | "invalid_recorded_at"
  | "id_conflict"
  | "not_an_object";

export interface QuarantinedEvent {
  /** Best available identifier for the dead-letter row. */
  eventId: string;
  employeeId: string | null;
  stepKey: string | null;
  reason: QuarantineReason;
  detail: string;
  /** The payload as received (redacted to a string by JSON), for reconciliation. */
  raw: string;
  quarantinedAt: string;
}

export interface IngestReport {
  /** Admitted events, in deterministic replay order (new ones only). */
  accepted: JourneyEvent[];
  /** Exact redeliveries collapsed by id+payloadHash. */
  duplicates: number;
  /** Malformed or conflicting deliveries, with reason codes. */
  quarantined: QuarantinedEvent[];
  /** Store totals after this batch. */
  totals: { admitted: number; quarantined: number; duplicates: number };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function str(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function parseableDate(value: string | null): boolean {
  return value !== null && !Number.isNaN(new Date(value).getTime());
}

/** Deterministic replay order: occurrence, then recording, then id. */
export function replayOrder(events: JourneyEvent[]): JourneyEvent[] {
  return [...events].sort(
    (a, b) =>
      a.occurredAt.localeCompare(b.occurredAt) ||
      a.recordedAt.localeCompare(b.recordedAt) ||
      a.id.localeCompare(b.id),
  );
}

export interface EventStoreSnapshot {
  admitted: JourneyEvent[];
  deadLetter: QuarantinedEvent[];
  duplicateCount: number;
}

const admittedById = new Map<string, JourneyEvent>();
const deadLetter: QuarantinedEvent[] = [];
let duplicateCount = 0;

/**
 * Ingest one batch. `nowIso` stamps dead-letter rows; it defaults to the
 * wall clock because this module is an I/O boundary, not the engine.
 */
export function ingestEvents(batch: unknown[], nowIso?: string): IngestReport {
  const at = nowIso ?? new Date().toISOString();
  const accepted: JourneyEvent[] = [];
  const quarantined: QuarantinedEvent[] = [];
  let duplicates = 0;

  const quarantine = (
    reason: QuarantineReason,
    detail: string,
    eventId: string,
    employeeId: string | null,
    stepKey: string | null,
    raw: unknown,
  ) => {
    const row: QuarantinedEvent = {
      eventId,
      employeeId,
      stepKey,
      reason,
      detail,
      raw: JSON.stringify(raw)?.slice(0, 2000) ?? "",
      quarantinedAt: at,
    };
    deadLetter.push(row);
    quarantined.push(row);
    persistRecord("event_deadletter", String(deadLetter.length - 1).padStart(6, "0"), row);
  };

  for (const item of batch) {
    const rec = asRecord(item);
    if (!rec) {
      quarantine("not_an_object", "Event delivery is not a JSON object.", "", null, null, item);
      continue;
    }
    const id = str(rec.id);
    const employeeId = str(rec.employeeId);
    const stepKey = str(rec.stepKey);
    const type = str(rec.type);
    const occurredAt = str(rec.occurredAt);
    const recordedAt = str(rec.recordedAt) ?? occurredAt;
    const labelId = id ?? "";

    if (!id) {
      quarantine(
        "missing_id",
        "Event has no id; it cannot be deduplicated.",
        labelId,
        employeeId,
        stepKey,
        item,
      );
      continue;
    }
    if (!employeeId) {
      quarantine("missing_employee", `Event ${id} has no employeeId.`, id, null, stepKey, item);
      continue;
    }
    if (!stepKey) {
      quarantine("missing_step", `Event ${id} has no stepKey.`, id, employeeId, null, item);
      continue;
    }
    if (!type || !(EVENT_TYPES as string[]).includes(type)) {
      quarantine(
        "unknown_type",
        `Event ${id} has unknown type "${String(rec.type)}".`,
        id,
        employeeId,
        stepKey,
        item,
      );
      continue;
    }
    if (!parseableDate(occurredAt)) {
      quarantine(
        "invalid_occurred_at",
        `Event ${id} has no parseable occurredAt.`,
        id,
        employeeId,
        stepKey,
        item,
      );
      continue;
    }
    if (!parseableDate(recordedAt)) {
      quarantine(
        "invalid_recorded_at",
        `Event ${id} has no parseable recordedAt.`,
        id,
        employeeId,
        stepKey,
        item,
      );
      continue;
    }

    const event: JourneyEvent = {
      id,
      employeeId,
      stepKey,
      type: type as JourneyEvent["type"],
      occurredAt: occurredAt as string,
      recordedAt: recordedAt as string,
      source: str(rec.source) ?? "connector",
      payloadHash: str(rec.payloadHash) ?? "",
    };

    const prior = admittedById.get(id);
    if (prior) {
      if (prior.payloadHash === event.payloadHash) {
        duplicates += 1;
        duplicateCount += 1;
        continue;
      }
      quarantine(
        "id_conflict",
        `Event ${id} was already admitted with a different payloadHash; the first delivery stands and this one needs reconciliation.`,
        id,
        employeeId,
        stepKey,
        item,
      );
      continue;
    }

    admittedById.set(id, event);
    accepted.push(event);
    persistRecord("event_admitted", id, event);
  }

  persistRecord("event_meta", "events", { duplicateCount });

  return {
    accepted: replayOrder(accepted),
    duplicates,
    quarantined,
    totals: {
      admitted: admittedById.size,
      quarantined: deadLetter.length,
      duplicates: duplicateCount,
    },
  };
}

/** Every admitted event in replay order — the log a rebuild replays. */
export function admittedEvents(): JourneyEvent[] {
  return replayOrder([...admittedById.values()]);
}

export function deadLetterEvents(): QuarantinedEvent[] {
  return deadLetter.map((r) => ({ ...r }));
}

export function eventStoreSnapshot(): EventStoreSnapshot {
  return {
    admitted: admittedEvents(),
    deadLetter: deadLetterEvents(),
    duplicateCount,
  };
}

/**
 * Boot restore: replace the in-memory log with the durable rows. Admission
 * rules are not re-run — these rows already passed them when written.
 */
export function restoreEventStore(input: {
  admitted: JourneyEvent[];
  deadLetter: QuarantinedEvent[];
  duplicateCount: number;
}): void {
  admittedById.clear();
  for (const e of input.admitted) admittedById.set(e.id, { ...e });
  deadLetter.splice(0, deadLetter.length, ...input.deadLetter.map((r) => ({ ...r })));
  duplicateCount = input.duplicateCount;
}

/** Test/seed reset. Production code never clears the store. */
export function clearEventStore(): void {
  admittedById.clear();
  deadLetter.length = 0;
  duplicateCount = 0;
}
