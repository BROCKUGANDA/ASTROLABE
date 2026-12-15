/**
 * ASTROLABE — Durable consent ledger.
 *
 * The consent ledger is append-only: a revocation is a new row, never an
 * edit of the grant. That makes it the proof of what was agreed, which is
 * exactly why it must survive a restart. The pack array stays the in-memory
 * read surface; every append is mirrored through the durable seam and
 * replayed at boot.
 */

import { consentRecords, type ConsentRecord } from "@/lib/data/pack";
import { persistRecord } from "@/lib/persistence/durable";

/** Append one row (never an edit) and mirror it durably. */
export function appendConsentRecord(record: ConsentRecord): void {
  consentRecords.push(record);
  persistRecord("consent_ledger", record.id, record);
}

/** Boot restore: replay durable rows the pack seed does not already hold. */
export function restoreConsentLedger(rows: ConsentRecord[]): number {
  const known = new Set(consentRecords.map((r) => r.id));
  for (const row of rows) {
    if (known.has(row.id)) continue;
    consentRecords.push({ ...row });
    known.add(row.id);
  }
  return consentRecords.length;
}
