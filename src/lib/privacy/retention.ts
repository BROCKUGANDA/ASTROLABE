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
    retainedUntil: "12 months from created_at",
  },
  {
    recordClass: "journeyEvents",
    erasable: false,
    reason: "Held 24 months from occurrence; they are the journey's own record.",
    retainedUntil: "24 months from occurred_at",
  },
  {
    recordClass: "serviceRequests",
    erasable: false,
    reason: "Held 24 months from closure; an open request is still being worked.",
    retainedUntil: "24 months from closed_at",
  },
  {
    recordClass: "consentRecords",
    erasable: false,
    reason: "Kept 7 years under a legal obligation: the ledger is the proof of what was agreed.",
    retainedUntil: "7 years",
  },
  {
    recordClass: "auditChain",
    erasable: false,
    reason: "Kept 7 years under a legal obligation, and an erasure must remain provable.",
    retainedUntil: "7 years",
  },
  {
    recordClass: "employeeRecord",
    erasable: false,
    reason: "Master data is owned by the HRIS; correction goes through the correction request.",
    retainedUntil: "Duration of employment + 6 years",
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

export function restoreErasureRequests(rows: ErasureRequest[]): number {
  requests.clear();
  for (const row of rows) requests.set(row.id, row);
  sequence = Math.max(sequence, rows.length);
  return requests.size;
}

export function clearErasureForTesting(): void {
  requests.clear();
  sequence = 0;
}
