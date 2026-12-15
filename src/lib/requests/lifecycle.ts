/**
 * ASTROLABE — Request lifecycle event log (flagship directive §6 / §8).
 *
 * The request ledger stored a status, a couple of counters and an open
 * timestamp. That is enough to say a ticket is late; it is not enough to say
 * how long a team took to acknowledge it or to resolve it, so the analytics
 * workspace had to declare acknowledgement time and resolution time
 * "not measured".
 *
 * This module is the missing history: an append-only log of the *transitions*
 * a request went through, with who performed each one and when. Two rules
 * keep it honest:
 *
 *  1. It is APPEND-ONLY. Nothing here rewrites an event. The current status
 *     of a request is still derived from its last event, and the request
 *     object in the pack still carries the status — but the history explains
 *     how it got there, and it can be replayed.
 *  2. It NEVER INVENTS a transition. Every runtime event is written by the
 *     single mutation site (`POST /api/v1/requests/[id]/transition`) or by
 *     intake at creation. The synthetic seed below is part of the synthetic
 *     pack — the same frozen world the journey events describe — and every
 *     seeded event is checked against the request state machine before it is
 *     accepted, so the seed cannot drift into an impossible history.
 *
 * Durations are measured in CHARGEABLE (working) hours, on the employee's
 * own location calendar, because a visa request that sat over a weekend was
 * not waiting three days — it was waiting one working day and some hours.
 */

import { employees, serviceRequests, type Employee } from "@/lib/data/pack";
import { persistRecord } from "@/lib/persistence/durable";
import { calendarFor, elapsedSplit } from "@/lib/engine/calendar";
import { engineNow } from "@/lib/engine/clock";
import { canTransition } from "@/lib/actions/actions";
import { personById } from "@/lib/requests/directory";

export type RequestLifecycleKind =
  | "submitted"
  | "acknowledged"
  | "in_progress"
  | "waiting_employee"
  | "returned"
  | "reassigned"
  | "resolved"
  | "closed"
  | "reopened"
  | "cancelled";

export interface RequestLifecycleEvent {
  id: string;
  requestId: string;
  employeeId: string;
  ownerGroup: string;
  /** The status the request moved INTO. */
  kind: RequestLifecycleKind;
  /** The status it moved from; null for the opening submission. */
  fromStatus: string | null;
  occurredAt: string;
  recordedAt: string;
  /** The id of the human or system that performed it. */
  actorId: string;
  actorLabel: string;
  /** "pack" = authored synthetic history; "runtime" = a live transition. */
  source: "pack" | "runtime";
  /** The caller's idempotency key for this transition, when it sent one. */
  idempotencyKey?: string;
  note?: string;
}

/** The statuses a lifecycle event may move a request into. */
export const LIFECYCLE_KINDS: readonly RequestLifecycleKind[] = [
  "submitted",
  "acknowledged",
  "in_progress",
  "waiting_employee",
  "returned",
  "reassigned",
  "resolved",
  "closed",
  "reopened",
  "cancelled",
];

const events: RequestLifecycleEvent[] = [];
let sequence = 0;

function nextId(): string {
  sequence += 1;
  return `RLE-${String(sequence).padStart(6, "0")}`;
}

/* ============================================================
   The synthetic seed — the frozen world's request history
   ============================================================ */

/**
 * Offsets are hours after the request's `openedAt`. Every chain below is a
 * legal path through the request state machine, and the sequence ends in the
 * request's current status — so the history explains the state rather than
 * contradicting it.
 */
interface SeedEvent {
  requestId: string;
  kind: RequestLifecycleKind;
  afterHours: number;
  actorId: string;
  note?: string;
}

const SEED_EVENTS: readonly SeedEvent[] = [
  // SR-2024-092 · facilities · Facilities · delivered and closed inside SLA.
  { requestId: "SR-2024-092", kind: "submitted", afterHours: 0, actorId: "E-1044" },
  { requestId: "SR-2024-092", kind: "acknowledged", afterHours: 3, actorId: "O-FAC-1" },
  { requestId: "SR-2024-092", kind: "in_progress", afterHours: 6, actorId: "O-FAC-1" },
  { requestId: "SR-2024-092", kind: "resolved", afterHours: 20, actorId: "O-FAC-1" },
  { requestId: "SR-2024-092", kind: "closed", afterHours: 24, actorId: "O-FAC-1" },

  // SR-2024-091 · it_kit · IT · in_progress after one handover.
  { requestId: "SR-2024-091", kind: "submitted", afterHours: 0, actorId: "E-1042" },
  { requestId: "SR-2024-091", kind: "acknowledged", afterHours: 2, actorId: "O-IT-1" },
  { requestId: "SR-2024-091", kind: "in_progress", afterHours: 4, actorId: "O-IT-1" },
  {
    requestId: "SR-2024-091",
    kind: "reassigned",
    afterHours: 8,
    actorId: "O-IT-1",
    note: "Hardware stock held at the DXB counter; handed to the AUH owner.",
  },
  { requestId: "SR-2024-091", kind: "in_progress", afterHours: 12, actorId: "O-IT-2" },

  // SR-2024-094 · visa · Immigration · in_progress.
  { requestId: "SR-2024-094", kind: "submitted", afterHours: 0, actorId: "E-1043" },
  { requestId: "SR-2024-094", kind: "acknowledged", afterHours: 30, actorId: "O-IMM-1" },
  { requestId: "SR-2024-094", kind: "in_progress", afterHours: 120, actorId: "O-IMM-1" },

  // SR-2024-098 · payroll · Payroll · returned with a structured question.
  { requestId: "SR-2024-098", kind: "submitted", afterHours: 0, actorId: "E-1044" },
  { requestId: "SR-2024-098", kind: "acknowledged", afterHours: 2, actorId: "O-PAY-1" },
  { requestId: "SR-2024-098", kind: "in_progress", afterHours: 20, actorId: "O-PAY-1" },
  {
    requestId: "SR-2024-098",
    kind: "returned",
    afterHours: 76,
    actorId: "O-PAY-1",
    note: "What's the new bank account IBAN?",
  },

  // SR-2024-099 · it_kit · IT · submitted, never picked up.
  { requestId: "SR-2024-099", kind: "submitted", afterHours: 0, actorId: "E-1045" },

  // SR-2024-101 · it_kit · IT · acknowledged.
  { requestId: "SR-2024-101", kind: "submitted", afterHours: 0, actorId: "E-1047" },
  { requestId: "SR-2024-101", kind: "acknowledged", afterHours: 16, actorId: "O-IT-1" },

  // SR-2024-102 · it_kit · IT · the duplicate submission.
  { requestId: "SR-2024-102", kind: "submitted", afterHours: 0, actorId: "E-1047" },

  // SR-2024-103 · visa · Immigration · in_progress after the assignee left.
  { requestId: "SR-2024-103", kind: "submitted", afterHours: 0, actorId: "E-1047" },
  { requestId: "SR-2024-103", kind: "acknowledged", afterHours: 8, actorId: "O-IMM-1" },
  { requestId: "SR-2024-103", kind: "in_progress", afterHours: 20, actorId: "O-LEFT-9" },
  {
    requestId: "SR-2024-103",
    kind: "reassigned",
    afterHours: 96,
    actorId: "O-HR-1",
    note: "The named assignee is no longer with the business; re-routed to a live owner.",
  },
  { requestId: "SR-2024-103", kind: "in_progress", afterHours: 100, actorId: "O-IMM-1" },

  // SR-2024-104 · facilities · Facilities · reopened after ping-pong.
  { requestId: "SR-2024-104", kind: "submitted", afterHours: 0, actorId: "E-1047" },
  { requestId: "SR-2024-104", kind: "acknowledged", afterHours: 3, actorId: "O-FAC-1" },
  { requestId: "SR-2024-104", kind: "in_progress", afterHours: 6, actorId: "O-FAC-1" },
  { requestId: "SR-2024-104", kind: "returned", afterHours: 12, actorId: "O-FAC-1" },
  { requestId: "SR-2024-104", kind: "submitted", afterHours: 18, actorId: "E-1047" },
  { requestId: "SR-2024-104", kind: "acknowledged", afterHours: 22, actorId: "O-FAC-1" },
  { requestId: "SR-2024-104", kind: "in_progress", afterHours: 26, actorId: "O-FAC-1" },
  { requestId: "SR-2024-104", kind: "reassigned", afterHours: 30, actorId: "O-FAC-1" },
  { requestId: "SR-2024-104", kind: "in_progress", afterHours: 34, actorId: "O-IT-2" },
  { requestId: "SR-2024-104", kind: "returned", afterHours: 40, actorId: "O-IT-2" },
  { requestId: "SR-2024-104", kind: "submitted", afterHours: 46, actorId: "E-1047" },
  { requestId: "SR-2024-104", kind: "acknowledged", afterHours: 50, actorId: "O-FAC-1" },
  { requestId: "SR-2024-104", kind: "in_progress", afterHours: 54, actorId: "O-FAC-1" },
  { requestId: "SR-2024-104", kind: "reassigned", afterHours: 58, actorId: "O-FAC-1" },
  { requestId: "SR-2024-104", kind: "in_progress", afterHours: 62, actorId: "O-FAC-1" },
  { requestId: "SR-2024-104", kind: "resolved", afterHours: 70, actorId: "O-FAC-1" },
  { requestId: "SR-2024-104", kind: "closed", afterHours: 74, actorId: "O-FAC-1" },
  {
    requestId: "SR-2024-104",
    kind: "reopened",
    afterHours: 80,
    actorId: "E-1047",
    note: "Badge did not work at the gate.",
  },

  // SR-2024-105 · training · Learning · waiting on the employee.
  { requestId: "SR-2024-105", kind: "submitted", afterHours: 0, actorId: "E-1047" },
  { requestId: "SR-2024-105", kind: "acknowledged", afterHours: 5, actorId: "O-LEARN-1" },
  { requestId: "SR-2024-105", kind: "in_progress", afterHours: 10, actorId: "O-LEARN-1" },
  {
    requestId: "SR-2024-105",
    kind: "waiting_employee",
    afterHours: 30,
    actorId: "O-LEARN-1",
    note: "Waiting on the course preferences the employee has not sent.",
  },

  // SR-2024-106 · facilities · Facilities · submitted, queue has not picked it up.
  { requestId: "SR-2024-106", kind: "submitted", afterHours: 0, actorId: "E-1051" },

  // SR-2024-107 · training · Learning · acknowledged.
  { requestId: "SR-2024-107", kind: "submitted", afterHours: 0, actorId: "E-1056" },
  { requestId: "SR-2024-107", kind: "acknowledged", afterHours: 20, actorId: "O-LEARN-1" },
];

/**
 * A person's name for the timeline. The employee who submitted is named by
 * their employee id; an owner is named by the pack's people list. When an
 * actor is not in the pack (a service account, a departed owner) the id is
 * shown rather than a guess.
 */
function actorLabelFor(actorId: string): string {
  if (actorId.startsWith("E-")) {
    return employees.find((e) => e.id === actorId)?.displayName ?? actorId;
  }
  return personById(actorId)?.name ?? actorId;
}

/**
 * Build the seed history. It is generated once, lazily, and only for requests
 * that exist in the pack. A seed chain that would break the state machine is
 * skipped rather than written — the log must never contain an illegal move.
 */
function seedEvents(): RequestLifecycleEvent[] {
  const out: RequestLifecycleEvent[] = [];
  const byRequest = new Map<string, SeedEvent[]>();
  for (const seed of SEED_EVENTS) {
    const list = byRequest.get(seed.requestId) ?? [];
    list.push(seed);
    byRequest.set(seed.requestId, list);
  }
  for (const request of serviceRequests) {
    const seeds = byRequest.get(request.id);
    if (!seeds) continue;
    let from: string | null = null;
    for (const seed of seeds) {
      // The opening submission comes from the employee's own request, so the
      // state machine's `draft → validated → submitted` ladder is short-cut
      // for the seed only: the request arrives already submitted.
      const legal = from === null ? seed.kind === "submitted" : canTransition(from, seed.kind);
      if (!legal) continue;
      const base = new Date(request.openedAt).getTime();
      const occurredAt = new Date(base + seed.afterHours * 3600000).toISOString();
      out.push({
        id: nextId(),
        requestId: request.id,
        employeeId: request.employeeId,
        ownerGroup: request.ownerGroup,
        kind: seed.kind,
        fromStatus: from,
        occurredAt,
        recordedAt: occurredAt,
        actorId: seed.actorId,
        actorLabel: actorLabelFor(seed.actorId),
        source: "pack",
        note: seed.note,
      });
      from = seed.kind;
    }
  }
  return out;
}

let seeded = false;

function ensureSeeded(): void {
  if (seeded) return;
  seeded = true;
  for (const event of seedEvents()) events.push(event);
}

/* ============================================================
   Append, read, restore
   ============================================================ */

export interface RecordRequestEventInput {
  requestId: string;
  employeeId: string;
  ownerGroup: string;
  kind: RequestLifecycleKind;
  fromStatus: string | null;
  occurredAt?: string;
  actorId: string;
  actorLabel?: string;
  idempotencyKey?: string;
  note?: string;
}

/**
 * Build one transition event without recording it.
 *
 * The transition route persists the request snapshot and this event in one
 * atomic write before either is visible in memory, so the event has to
 * exist as a value first. The id is reserved even if the write fails; a gap
 * in the sequence is harmless, a duplicate id would not be.
 */
export function buildRequestEvent(input: RecordRequestEventInput): RequestLifecycleEvent {
  ensureSeeded();
  const at = input.occurredAt ?? new Date().toISOString();
  return {
    id: nextId(),
    requestId: input.requestId,
    employeeId: input.employeeId,
    ownerGroup: input.ownerGroup,
    kind: input.kind,
    fromStatus: input.fromStatus,
    occurredAt: at,
    recordedAt: new Date().toISOString(),
    actorId: input.actorId,
    actorLabel: input.actorLabel ?? input.actorId,
    source: "runtime",
    ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {}),
    note: input.note,
  };
}

/** Make a built event visible in this process. Called after its durable write. */
export function appendRequestEvent(event: RequestLifecycleEvent): void {
  events.push(event);
}

/** Append one transition. The only way a lifecycle event comes into being. */
export function recordRequestEvent(input: RecordRequestEventInput): RequestLifecycleEvent {
  const event = buildRequestEvent(input);
  events.push(event);
  persistRecord("request_event", event.id, event);
  return event;
}

/** Every event, oldest first. */
export function allRequestEvents(): RequestLifecycleEvent[] {
  ensureSeeded();
  return [...events].sort(
    (a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id),
  );
}

/** The history of one request, oldest first. */
export function requestTimeline(requestId: string): RequestLifecycleEvent[] {
  return allRequestEvents().filter((e) => e.requestId === requestId);
}

/**
 * The lifecycle event a given idempotency key already produced for this
 * request, if any. A retried transition must find its first attempt here
 * instead of running the state machine a second time.
 */
export function findTransitionByIdempotencyKey(
  requestId: string,
  idempotencyKey: string,
): RequestLifecycleEvent | null {
  ensureSeeded();
  return (
    events.find((e) => e.requestId === requestId && e.idempotencyKey === idempotencyKey) ?? null
  );
}

/** Boot restore from the durable journal. */
export function restoreRequestEvents(rows: RequestLifecycleEvent[]): void {
  ensureSeeded();
  const known = new Set(events.map((e) => e.id));
  for (const row of rows) {
    if (known.has(row.id)) continue;
    events.push({ ...row });
    known.add(row.id);
    const num = Number(row.id.replace(/\D/g, ""));
    if (Number.isFinite(num)) sequence = Math.max(sequence, num);
  }
}

/** Test/seed reset — production code never clears the log. */
export function clearRequestEventsForTesting(): void {
  events.length = 0;
  sequence = 0;
  seeded = false;
}

/* ============================================================
   Derived durations
   ============================================================ */

export interface LatencySample {
  requestId: string;
  /** Chargeable (working) hours between the two events. */
  workingHours: number;
  /** Wall-clock hours between the two events, for reference. */
  wallHours: number;
  fromIso: string;
  toIso: string;
}

function chargeableHoursBetween(
  fromIso: string,
  toIso: string,
  employee: Employee | undefined,
): { workingHours: number; wallHours: number } {
  const from = new Date(fromIso).getTime();
  const to = new Date(toIso).getTime();
  if (!Number.isFinite(from) || !Number.isFinite(to) || to <= from) {
    return { workingHours: 0, wallHours: 0 };
  }
  const cal = calendarFor(employee?.location ?? "DXB");
  const split = elapsedSplit(from, to, cal, [], new Date(to));
  return {
    workingHours: Math.round((split.chargeableMs / 3600000) * 10) / 10,
    wallHours: Math.round((split.wallMs / 3600000) * 10) / 10,
  };
}

function employeeFor(employeeId: string): Employee | undefined {
  return employees.find((e) => e.id === employeeId);
}

/**
 * Time from the opening submission to the first acknowledgement. Null when
 * the request has not been acknowledged — an unacknowledged request is not a
 * zero-latency request, it is an unmeasured one.
 */
export function acknowledgeLatency(requestId: string): LatencySample | null {
  const timeline = requestTimeline(requestId);
  const submitted = timeline.find((e) => e.kind === "submitted");
  const acknowledged = timeline.find((e) => e.kind === "acknowledged");
  if (!submitted || !acknowledged) return null;
  if (acknowledged.occurredAt < submitted.occurredAt) return null;
  const employee = employeeFor(submitted.employeeId);
  const { workingHours, wallHours } = chargeableHoursBetween(
    submitted.occurredAt,
    acknowledged.occurredAt,
    employee,
  );
  return {
    requestId,
    workingHours,
    wallHours,
    fromIso: submitted.occurredAt,
    toIso: acknowledged.occurredAt,
  };
}

/**
 * Time from the opening submission to the resolution (resolved or closed).
 * A reopened request is not resolved: the clock keeps running, so the sample
 * is only produced when the request reached a terminal state and stayed there.
 */
export function resolveLatency(requestId: string): LatencySample | null {
  const timeline = requestTimeline(requestId);
  const submitted = timeline.find((e) => e.kind === "submitted");
  if (!submitted) return null;
  const terminal = timeline.find((e) => e.kind === "resolved" || e.kind === "closed");
  if (!terminal) return null;
  const reopenedAfter = timeline.some(
    (e) => e.kind === "reopened" && e.occurredAt > terminal.occurredAt,
  );
  if (reopenedAfter) return null;
  const employee = employeeFor(submitted.employeeId);
  const { workingHours, wallHours } = chargeableHoursBetween(
    submitted.occurredAt,
    terminal.occurredAt,
    employee,
  );
  return {
    requestId,
    workingHours,
    wallHours,
    fromIso: submitted.occurredAt,
    toIso: terminal.occurredAt,
  };
}

/** The requests that have ever been acknowledged, with their latency. */
export function acknowledgementSamples(): LatencySample[] {
  const submitted = allRequestEvents().filter((e) => e.kind === "submitted");
  const requestIds = [...new Set(submitted.map((e) => e.requestId))];
  return requestIds
    .map((id) => acknowledgeLatency(id))
    .filter((s): s is LatencySample => s !== null);
}

/** The requests that reached a terminal state, with their resolution latency. */
export function resolutionSamples(): LatencySample[] {
  const submitted = allRequestEvents().filter((e) => e.kind === "submitted");
  const requestIds = [...new Set(submitted.map((e) => e.requestId))];
  return requestIds.map((id) => resolveLatency(id)).filter((s): s is LatencySample => s !== null);
}

/** The requests submitted but never acknowledged — the unacknowledged queue. */
export function unacknowledgedRequestIds(): string[] {
  const submitted = allRequestEvents().filter((e) => e.kind === "submitted");
  return submitted
    .filter((e, index) => submitted.findIndex((x) => x.requestId === e.requestId) === index)
    .map((e) => e.requestId)
    .filter((id) => !requestTimeline(id).some((e) => e.kind === "acknowledged"));
}

/** The current status derived from the log — the last event wins. */
export function derivedStatus(requestId: string): string | null {
  const timeline = requestTimeline(requestId);
  const last = timeline[timeline.length - 1];
  return last ? last.kind : null;
}

/** Whether the request's derived status still agrees with the ledger. */
export function statusAgreesWithLedger(requestId: string): boolean {
  const derived = derivedStatus(requestId);
  const request = serviceRequests.find((r) => r.id === requestId);
  if (!derived || !request) return false;
  return derived === request.status;
}

/** The wall clock the engine reads — re-exported so callers stay consistent. */
export function lifecycleNow(): Date {
  return engineNow();
}
