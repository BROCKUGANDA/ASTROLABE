/**
 * ASTROLABE — Event Centre read model (flagship directive §6).
 *
 * The platform already writes several append-only histories: the hash-chained
 * audit log, the journey event log (synthetic pack + connector admissions),
 * quarantined connector deliveries, execution-queue jobs and escalation
 * packets. Each had its own console corner; none of them could be searched as
 * one history. This module joins them into a single, filterable event stream
 * with provenance and integrity per row.
 *
 * Honesty rules:
 *  - Nothing is invented. A row is always a projection of a record some store
 *    actually holds, and `provenance` names that store.
 *  - Integrity is stated per source, not per row: audit rows are `verified`
 *    only when the chain verifies end to end; journey events are
 *    `hash_recorded` (the payload hash came from the sender and is not
 *    re-derivable here); quarantined deliveries are `quarantined`.
 *  - Replay is a preview. It recomputes an employee's assessment with the
 *    admitted connector events folded in, on the same clock as the baseline,
 *    and writes nothing. No external side effect is triggered or duplicated.
 */

import {
  employees as PACK_EMPLOYEES,
  events as PACK_EVENTS,
  serviceRequests as PACK_REQUESTS,
  type JourneyEvent,
} from "@/lib/data/pack";
import { assess, nextBestSteps, packData } from "@/lib/engine/assess";
import { engineNow } from "@/lib/engine/clock";
import { readAuditChain, verifyChain, type ChainVerification } from "@/lib/privacy/audit";
import { admittedEvents, deadLetterEvents } from "@/lib/events/store";
import { allRequestEvents } from "@/lib/requests/lifecycle";
import { listJobs } from "@/lib/execution/queue";
import { allEscalations } from "@/lib/escalations/store";
import { redactSecrets } from "@/lib/logger";

export const EVENT_CATEGORIES = [
  "journey",
  "request",
  "sla",
  "ownership",
  "consent",
  "policy",
  "escalation",
  "human",
  "admin",
  "integration",
] as const;

export type EventCategory = (typeof EVENT_CATEGORIES)[number];

export type EventIntegrity = "verified" | "hash_recorded" | "quarantined" | "unverified";

export interface EventCentreRow {
  id: string;
  category: EventCategory;
  /** ISO timestamp of the underlying record. */
  at: string;
  actor: string;
  actorRole: string;
  subject: string;
  summary: string;
  /** What the event is about across sources (employee, request ref, job target). */
  correlationId: string | null;
  /** What directly caused it, when the record carries that link. */
  causationId: string | null;
  /** Which store this row was projected from. */
  provenance: string;
  integrity: EventIntegrity;
  /** Extra operator detail; sensitive values are redacted before it leaves. */
  detail?: string;
}

export interface EventCentreQuery {
  category?: EventCategory | "all";
  employeeId?: string;
  q?: string;
  from?: string;
  to?: string;
  limit?: number;
  offset?: number;
}

export interface EventCentrePage {
  rows: EventCentreRow[];
  /** Rows matching the filters, before pagination. */
  matched: number;
  /** Every row in the stream, per category (filters other than category applied). */
  counts: Record<EventCategory, number>;
  total: number;
  sources: Record<string, number>;
  integrity: ChainVerification;
  generatedAt: string;
  clockNote: string;
}

export interface ReplaySide {
  band: string;
  score: number;
  stage: string;
  dayInStage: number;
  nextStepKey: string | null;
  nextStepLabel: string | null;
}

export interface ReplayDiff {
  employeeId: string;
  employeeName: string;
  asOf: string;
  /** Admitted connector events that fell at or before the clock and were folded in. */
  appliedEventIds: string[];
  /** Admitted connector events after the clock, therefore excluded. */
  excludedEventIds: string[];
  baseline: ReplaySide;
  replayed: ReplaySide;
  changed: { band: boolean; score: boolean; stage: boolean; nextStep: boolean };
  note: string;
}

const ACTION_LABELS: Record<string, string> = {
  "ops.dashboard.read": "Read the Operations dashboard",
  "admin.workflows.list": "Listed workflow versions",
  "admin.workflows.create": "Created a workflow draft",
  "admin.policies.read": "Read the policy registry",
  "admin.events.read": "Read the connector event store",
  "admin.events.ingest": "Ingested connector events",
  "admin.platform.read": "Read the platform snapshot",
};

function auditCategory(action: string): EventCategory {
  const a = action.toLowerCase();
  if (a.includes("consent")) return "consent";
  if (a.includes("escalation")) return "escalation";
  if (a.includes("policy")) return "policy";
  if (a.includes("owner") || a.includes("reassign") || a.includes("directory")) return "ownership";
  if (a.includes("sla")) return "sla";
  if (
    a.includes("connector") ||
    a.includes("integration") ||
    a === "admin.events.read" ||
    a === "admin.events.ingest"
  ) {
    return "integration";
  }
  if (
    a.startsWith("admin.") ||
    a.startsWith("ops.") ||
    a.includes("event_centre") ||
    a.includes("workflow") ||
    a.includes("platform") ||
    a.includes("execution")
  ) {
    return "admin";
  }
  if (a.includes("request")) return "request";
  if (a.includes("journey") || a.includes("assess") || a.includes("pulse")) return "journey";
  return "human";
}

function emptyCounts(): Record<EventCategory, number> {
  return {
    journey: 0,
    request: 0,
    sla: 0,
    ownership: 0,
    consent: 0,
    policy: 0,
    escalation: 0,
    human: 0,
    admin: 0,
    integration: 0,
  };
}

function requestCategory(status: string): EventCategory {
  if (status === "reassigned") return "ownership";
  return "request";
}

function jobCategory(kind: string): EventCategory {
  const k = kind.toLowerCase();
  return k.includes("sync") || k.includes("connector") || k.includes("webhook")
    ? "integration"
    : "admin";
}

function fromAudit(): EventCentreRow[] {
  return readAuditChain().map((row) => ({
    id: row.id,
    category: auditCategory(row.action),
    at: row.timestamp,
    actor: row.actor,
    actorRole: row.actorRole,
    subject: row.subject,
    summary: ACTION_LABELS[row.action] ?? row.action.replace(/[._]/g, " "),
    correlationId: row.subject,
    causationId: row.requestId === "internal" ? null : row.requestId,
    provenance: "audit chain",
    integrity: "verified",
    detail: row.purpose ? `purpose: ${row.purpose} · basis: ${row.lawfulBasis}` : undefined,
  }));
}

function journeyRow(
  event: JourneyEvent,
  provenance: string,
  category: EventCategory,
): EventCentreRow {
  return {
    id: event.id,
    category,
    at: event.occurredAt,
    actor: event.source,
    actorRole: "system",
    subject: event.employeeId,
    summary: `${event.type.replace(/_/g, " ")} · ${event.stepKey}`,
    correlationId: event.employeeId,
    causationId: event.stepKey,
    provenance,
    integrity: event.payloadHash ? "hash_recorded" : "unverified",
    detail: `recorded ${event.recordedAt}${event.payloadHash ? ` · payload ${event.payloadHash.slice(0, 12)}…` : ""}`,
  };
}

/**
 * One row per request TRANSITION, from the lifecycle log — not one row per
 * request. The Event Centre is a history of what happened, so a request that
 * was acknowledged, returned and re-assigned is three facts, and an operator
 * filtering on "request" needs to see the acknowledgement, not just the
 * submission.
 */
function fromRequests(): EventCentreRow[] {
  const meta = new Map(PACK_REQUESTS.map((r) => [r.id, r]));
  return allRequestEvents().map((e) => {
    const request = meta.get(e.requestId);
    const opening = e.kind === "submitted";
    const detail =
      opening && request
        ? `by ${e.actorLabel} · owner group ${request.ownerGroup} · SLA ${request.slaHours}h${
            request.reassignCount ? ` · reassigned ${request.reassignCount}×` : ""
          }${request.returnCount ? ` · returned ${request.returnCount}×` : ""}`
        : `by ${e.actorLabel}${e.fromStatus ? ` · from ${e.fromStatus.replace(/_/g, " ")}` : ""}${
            e.note ? ` · ${e.note}` : ""
          }`;
    return {
      id: `RLE-${e.id}`,
      category: requestCategory(e.kind),
      at: e.occurredAt,
      actor: e.actorId,
      actorRole: e.actorId.startsWith("E-") ? "employee" : "service_owner",
      subject: e.employeeId,
      summary: `${e.requestId} · ${e.kind.replace(/_/g, " ")}`,
      correlationId: e.requestId,
      causationId: e.fromStatus,
      provenance: "request lifecycle log",
      integrity: e.source === "runtime" ? "hash_recorded" : "unverified",
      detail,
    };
  });
}

function fromEscalations(): EventCentreRow[] {
  return allEscalations().map((e) => ({
    id: `ESC-${e.packet.id}`,
    category: "escalation",
    at: e.createdAt,
    actor: e.packet.namedOwner.id,
    actorRole: "hrbp",
    subject: e.packet.employeeId,
    summary: `Escalation filed · ${e.packet.band} · ${e.packet.decisionRequested}`,
    correlationId: e.packet.id,
    causationId: e.rootCause || null,
    provenance: "escalation store",
    integrity: "unverified",
    detail: `ack deadline ${e.ackDeadlineAt}${e.acknowledgedAt ? ` · acknowledged ${e.acknowledgedAt}` : " · awaiting acknowledgement"}${e.reroutedAt ? ` · rerouted ${e.reroutedAt}` : ""}`,
  }));
}

function fromJobs(): EventCentreRow[] {
  return listJobs().map((job) => ({
    id: `JOB-${job.id}`,
    category: jobCategory(job.kind),
    at: job.updatedAt,
    actor: "execution worker",
    actorRole: "system",
    subject: job.target,
    summary: `${job.kind} · ${job.status.replace(/_/g, " ")}`,
    correlationId: job.id,
    causationId: job.idempotencyKey,
    provenance: "execution queue",
    integrity: "unverified",
    detail: `${job.attempts}/${job.maxAttempts} attempts${job.lastError ? ` · ${job.lastError}` : ""}`,
  }));
}

function fromDeadLetters(): EventCentreRow[] {
  return deadLetterEvents().map((row, i) => ({
    id: `DLQ-${String(i + 1).padStart(4, "0")}-${row.eventId || "no-id"}`,
    category: "integration",
    at: row.quarantinedAt,
    actor: "connector ingestion",
    actorRole: "system",
    subject: row.employeeId ?? "unknown",
    summary: `Quarantined delivery · ${row.reason}`,
    correlationId: row.eventId || null,
    causationId: row.stepKey,
    provenance: "event dead-letter",
    integrity: "quarantined",
    detail: `${row.detail} · payload ${JSON.stringify(redactSecrets(safeJson(row.raw))).slice(0, 280)}`,
  }));
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw.slice(0, 280);
  }
}

function matches(row: EventCentreRow, query: EventCentreQuery): boolean {
  if (query.category && query.category !== "all" && row.category !== query.category) return false;
  if (
    query.employeeId &&
    row.subject !== query.employeeId &&
    row.correlationId !== query.employeeId
  ) {
    return false;
  }
  if (query.from && row.at < query.from) return false;
  if (query.to && row.at > query.to) return false;
  if (query.q) {
    const needle = query.q.toLowerCase();
    const haystack =
      `${row.id} ${row.summary} ${row.actor} ${row.subject} ${row.correlationId ?? ""} ${row.causationId ?? ""} ${row.detail ?? ""}`.toLowerCase();
    if (!haystack.includes(needle)) return false;
  }
  return true;
}

/** Build one page of the unified event stream. Pure over the stores' current state. */
export function buildEventCentre(query: EventCentreQuery = {}): EventCentrePage {
  const rows: EventCentreRow[] = [
    ...fromAudit(),
    ...PACK_EVENTS.map((e) => journeyRow(e, "synthetic pack", "journey")),
    ...admittedEvents().map((e) =>
      journeyRow(
        e,
        "connector admission",
        e.source.includes("connector") ? "integration" : "journey",
      ),
    ),
    ...fromRequests(),
    ...fromEscalations(),
    ...fromJobs(),
    ...fromDeadLetters(),
  ].sort((a, b) => b.at.localeCompare(a.at) || a.id.localeCompare(b.id));

  const integrity = verifyChain();
  // Per-row audit integrity follows the chain verdict: a broken chain must not
  // keep showing green rows past the break.
  if (!integrity.valid) {
    for (const row of rows) {
      if (row.provenance === "audit chain") row.integrity = "unverified";
    }
  }

  const counts = emptyCounts();
  for (const row of rows) counts[row.category] += 1;

  const sources: Record<string, number> = {};
  for (const row of rows) sources[row.provenance] = (sources[row.provenance] ?? 0) + 1;

  const filtered = rows.filter((row) => matches(row, query));
  const limit = Math.min(Math.max(query.limit ?? 60, 1), 250);
  const offset = Math.max(query.offset ?? 0, 0);

  return {
    rows: filtered.slice(offset, offset + limit),
    matched: filtered.length,
    counts,
    total: rows.length,
    sources,
    integrity,
    generatedAt: new Date().toISOString(),
    clockNote:
      "Journey, request and escalation records use the synthetic pack clock (19 Oct 2024). Administrative and connector actions are stamped with the real clock.",
  };
}

function sideOf(
  employee: (typeof PACK_EMPLOYEES)[number],
  asOf: Date,
  data: ReturnType<typeof packData>,
): ReplaySide {
  const assessment = assess(employee, asOf, data);
  const next = nextBestSteps(employee, asOf, data);
  return {
    band: assessment.band,
    score: assessment.score,
    stage: assessment.stage,
    dayInStage: assessment.dayInStage,
    nextStepKey: next.primary?.stepKey ?? null,
    nextStepLabel: next.primary?.label ?? null,
  };
}

/**
 * Preview what the admitted connector events would change for one employee.
 * Both sides run on the SAME clock, so the diff isolates the folded events
 * rather than mixing in the passage of time. Writes nothing.
 */
export function replayEmployeeJourney(employeeId: string, asOfInput?: string): ReplayDiff | null {
  const employee = PACK_EMPLOYEES.find((e) => e.id === employeeId);
  if (!employee) return null;

  const connector = admittedEvents().filter((e) => e.employeeId === employeeId);
  const fallback = engineNow();
  const latest = connector.map((e) => e.occurredAt).sort((a, b) => b.localeCompare(a))[0];
  const asOf = asOfInput ? new Date(asOfInput) : latest ? new Date(latest) : fallback;

  const data = packData();
  const known = new Set(data.events.map((e) => e.id));
  const applied = connector.filter(
    (e) => !known.has(e.id) && new Date(e.occurredAt).getTime() <= asOf.getTime(),
  );
  const excluded = connector.filter(
    (e) => !known.has(e.id) && new Date(e.occurredAt).getTime() > asOf.getTime(),
  );

  const baseline = sideOf(employee, asOf, data);
  const replayedData = { ...data, events: [...data.events, ...applied] };
  const replayed = sideOf(employee, asOf, replayedData);

  return {
    employeeId,
    employeeName: employee.displayName,
    asOf: asOf.toISOString(),
    appliedEventIds: applied.map((e) => e.id),
    excludedEventIds: excluded.map((e) => e.id),
    baseline,
    replayed,
    changed: {
      band: baseline.band !== replayed.band,
      score: baseline.score !== replayed.score,
      stage: baseline.stage !== replayed.stage,
      nextStep: baseline.nextStepKey !== replayed.nextStepKey,
    },
    note:
      applied.length === 0
        ? "No admitted connector events fall at or before this clock, so the replay equals the baseline. Change the clock or ingest events first."
        : `Folded ${applied.length} admitted event${applied.length === 1 ? "" : "s"} into the event log and re-ran the deterministic engine. Nothing was written and no external side effect ran.`,
  };
}
