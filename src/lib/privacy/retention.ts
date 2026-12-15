/**
 * ASTROLABE — Erasure requests and the retention exception (PRD §15).
 *
 * An employee can ask for their data to be erased. The honest answer is not
 * always "yes": some record classes are kept because a law or a live process
 * needs them (the audit chain, consent ledger, an open request). This module
 * makes that answer explicit and auditable instead of silent:
 *
 *  - a request is recorded against the employee's own session;
 *  - every record class is classified `erased`, `retained` (with its reason
 *    and until-when) or `pending` (still in use by an open process);
 *  - erasing is real for the classes that may be erased: consent-derived
 *    in-memory copies are cleared, and the outcome is written to the audit
 *    chain so it can be proved afterwards.
 *
 * It never deletes the audit chain or the consent ledger it writes into:
 * an erasure that destroys its own evidence is not a lawful erasure.
 */

import { persistRecord } from "@/lib/persistence/durable";
import { pulseResponses } from "@/lib/data/pack";
import { appendAudit } from "@/lib/privacy/audit";
import { eraseNotificationsFor, pruneDeliveriesBefore } from "@/lib/notifications/store";
import { eraseIntakeJournal } from "@/lib/requests/intake";

/**
 * The published retention answer for every record class. The employee
 * export (/api/v1/me/data) and the erasure policy below both read this map,
 * so the two can never tell the employee different things about how long a
 * record is kept.
 */
export const RETENTION: Record<string, string> = {
  employeeRecord: "Duration of employment + 6 years",
  journeyEvents: "24 months from occurred_at",
  serviceRequests: "24 months from closed_at",
  pulseScores: "12 months from created_at",
  pulseComments: "90 days, or deleted on revocation",
  consentRecords: "7 years (legal obligation)",
  auditChain: "7 years (legal obligation)",
};

export type ErasureOutcome = "erased" | "retained" | "pending";

export interface ErasureClassResult {
  recordClass: string;
  outcome: ErasureOutcome;
  reason: string;
  retainedUntil: string | null;
}

export interface ErasureRequest {
  id: string;
  employeeId: string;
  requestedBy: string;
  requestedAt: string;
  status: "recorded" | "fulfilled" | "partly_fulfilled";
  classes: ErasureClassResult[];
}

const requests = new Map<string, ErasureRequest>();
let sequence = 0;

/**
 * The record classes and why each may or may not be erased.
 *
 * `retention` classes are the ones the export route already publishes to the
 * employee (`RETENTION` in /api/v1/me/data); this table must agree with it.
 */
export const ERASURE_POLICY: {
  recordClass: string;
  erasable: boolean;
  reason: string;
  retainedUntil: string | null;
}[] = [
  {
    recordClass: "pulseComments",
    erasable: true,
    reason: "Free-text comments are deleted on revocation.",
    retainedUntil: null,
  },
  {
    recordClass: "pulseScores",
    erasable: false,
    reason: "Held 12 months from creation for the consent-based aggregate.",
    retainedUntil: RETENTION.pulseScores,
  },
  {
    recordClass: "journeyEvents",
    erasable: false,
    reason: "Held 24 months from occurrence; they are the journey's own record.",
    retainedUntil: RETENTION.journeyEvents,
  },
  {
    recordClass: "serviceRequests",
    erasable: false,
    reason: "Held 24 months from closure; an open request is still being worked.",
    retainedUntil: RETENTION.serviceRequests,
  },
  {
    recordClass: "consentRecords",
    erasable: false,
    reason: "Kept 7 years under a legal obligation: the ledger is the proof of what was agreed.",
    retainedUntil: RETENTION.consentRecords,
  },
  {
    recordClass: "auditChain",
    erasable: false,
    reason: "Kept 7 years under a legal obligation, and an erasure must remain provable.",
    retainedUntil: RETENTION.auditChain,
  },
  {
    recordClass: "employeeRecord",
    erasable: false,
    reason: "Master data is owned by the HRIS; correction goes through the correction request.",
    retainedUntil: RETENTION.employeeRecord,
  },
];

/**
 * Classify every record class for one employee. `hasOpenWork` marks classes
 * that an open request or case still needs.
 */
export function classifyErasure(hasOpenWork: boolean): ErasureClassResult[] {
  return ERASURE_POLICY.map((entry) => {
    if (!entry.erasable) {
      return {
        recordClass: entry.recordClass,
        outcome: "retained" as const,
        reason: entry.reason,
        retainedUntil: entry.retainedUntil,
      };
    }
    if (hasOpenWork) {
      return {
        recordClass: entry.recordClass,
        outcome: "pending" as const,
        reason: "An open request or case still needs this record.",
        retainedUntil: null,
      };
    }
    return {
      recordClass: entry.recordClass,
      outcome: "erased" as const,
      reason: entry.reason,
      retainedUntil: null,
    };
  });
}

export function createErasureRequest(input: {
  employeeId: string;
  requestedBy: string;
  hasOpenWork: boolean;
  now?: Date;
}): ErasureRequest {
  sequence += 1;
  const classes = classifyErasure(input.hasOpenWork);
  const erased = classes.filter((c) => c.outcome === "erased").length;
  const request: ErasureRequest = {
    id: `ER-${String(sequence).padStart(4, "0")}`,
    employeeId: input.employeeId,
    requestedBy: input.requestedBy,
    requestedAt: (input.now ?? new Date()).toISOString(),
    status:
      erased === 0
        ? "recorded"
        : classes.some((c) => c.outcome !== "erased")
          ? "partly_fulfilled"
          : "fulfilled",
    classes,
  };
  requests.set(request.id, request);
  persistRecord("erasure_request", request.id, request);
  return { ...request, classes: request.classes.map((c) => ({ ...c })) };
}

export function erasureRequestById(id: string): ErasureRequest | null {
  const r = requests.get(id);
  return r ? { ...r, classes: r.classes.map((c) => ({ ...c })) } : null;
}

export function listErasureRequests(employeeId?: string): ErasureRequest[] {
  return [...requests.values()]
    .filter((r) => (employeeId ? r.employeeId === employeeId : true))
    .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))
    .map((r) => ({ ...r, classes: r.classes.map((c) => ({ ...c })) }));
}

export interface ErasureExecution {
  requestId: string;
  erasedCopies: { pulseComments: number; notifications: number; intakeJournal: number };
}

/**
 * Carry out the erasable part of a recorded request: blank the free-text
 * comments (the same effect a comment-retention revocation has), and remove
 * the inbox copies and intake payloads for the employee. Every outcome is
 * written to the audit chain, because an erasure that cannot be proved is
 * indistinguishable from one that never ran.
 */
export function executeErasure(requestId: string): ErasureExecution | null {
  const request = requests.get(requestId);
  if (!request) return null;

  const commentsErasable = request.classes.some(
    (c) => c.recordClass === "pulseComments" && c.outcome === "erased",
  );
  let pulseComments = 0;
  if (commentsErasable) {
    for (const p of pulseResponses) {
      if (p.employeeId === request.employeeId && p.commentText) {
        p.commentText = undefined;
        pulseComments += 1;
      }
    }
  }
  const notifications = eraseNotificationsFor(request.employeeId);
  const intakeJournal = eraseIntakeJournal(request.employeeId);

  appendAudit({
    actor: request.requestedBy,
    actorRole: "employee",
    action: "privacy.erasure_executed",
    subject: request.employeeId,
    lawfulBasis: "legal_obligation",
    purpose: `erasure ${request.id}: comments=${pulseComments} notifications=${notifications} intake=${intakeJournal}`,
    requestId: request.id,
  });

  return { requestId: request.id, erasedCopies: { pulseComments, notifications, intakeJournal } };
}

export interface PurgeReport {
  pulseComments: number;
  deliveries: number;
}

/**
 * The retention tick: delete what has outlived its published window.
 * Free-text pulse comments go after 90 days; delivery records after 90
 * days. Retained classes (audit chain, consent ledger) are never touched.
 */
export function purgeExpired(now: Date = new Date()): PurgeReport {
  const cutoff = now.getTime() - 90 * 24 * 3600 * 1000;
  let pulseComments = 0;
  for (const p of pulseResponses) {
    if (p.commentText && new Date(p.createdAt).getTime() < cutoff) {
      p.commentText = undefined;
      pulseComments += 1;
    }
  }
  const deliveries = pruneDeliveriesBefore(cutoff);
  if (pulseComments > 0 || deliveries > 0) {
    appendAudit({
      actor: "retention-worker",
      actorRole: "system",
      action: "privacy.retention_purge",
      subject: "retention",
      lawfulBasis: "legal_obligation",
      purpose: `purged comments=${pulseComments} deliveries=${deliveries}`,
    });
  }
  return { pulseComments, deliveries };
}

export function restoreErasureRequests(rows: ErasureRequest[]): number {
  requests.clear();
  for (const row of rows) requests.set(row.id, row);
  // High-water mark from the ids, not the row count: ER-0007 can be the
  // only row left after older requests were removed.
  for (const row of rows) {
    const n = Number(/^ER-(\d+)$/.exec(row.id)?.[1] ?? 0);
    if (Number.isFinite(n) && n > sequence) sequence = n;
  }
  return requests.size;
}

export function clearErasureForTesting(): void {
  requests.clear();
  sequence = 0;
}
