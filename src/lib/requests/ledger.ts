/**
 * ASTROLABE — Durable service-request ledger (§9).
 *
 * `serviceRequests` in the pack is the seed (the synthetic 2024 baseline).
 * Runtime-created requests — and every mutation of any request — used to
 * live only in that array, so a restart erased the ledger. This module
 * owns the durable side: every mutation persists a snapshot of the request
 * through the write-through seam, and boot rehydration overlays the
 * durable snapshots onto the seed by id (a request created at runtime
 * appears; a seed request that was mutated — status, counters,
 * returnQuestion — is restored to its last persisted state).
 *
 * The seam stays synchronous: callers keep mutating the pack array in
 * place (single-writer, event-loop ordering, as before) and this module
 * observes and mirrors those writes.
 */

import {
  serviceRequests,
  type ServiceRequest,
} from "@/lib/data/pack";
import { persistRecord } from "@/lib/persistence/durable";

function clone(r: ServiceRequest): ServiceRequest {
  return JSON.parse(JSON.stringify(r)) as ServiceRequest;
}

/** Persist the current state of one request. Call after any mutation. */
export function persistRequest(request: ServiceRequest): void {
  persistRecord("request", request.id, clone(request));
}

/** Persist every request currently in the ledger (bulk / safety net). */
export function persistAllRequests(): void {
  for (const r of serviceRequests) persistRequest(r);
}

/**
 * Boot restore: overlay durable snapshots onto the pack seed by id.
 * A durable row for a seed id replaces the seed row (it is the mutated
 * truth); a durable row with no seed match is a runtime-created request
 * and is appended. The array identity of `serviceRequests` is preserved —
 * every module that imported it keeps seeing the same reference.
 */
export function restoreRequests(restored: ServiceRequest[]): void {
  const byId = new Map(serviceRequests.map((r) => [r.id, r]));
  for (const snap of restored) {
    const existing = byId.get(snap.id);
    if (existing) {
      const record = existing as unknown as Record<string, unknown>;
      Object.keys(record).forEach((k) => delete record[k]);
      Object.assign(existing, clone(snap));
    } else {
      const copy = clone(snap);
      serviceRequests.push(copy);
      byId.set(copy.id, copy);
    }
  }
}
