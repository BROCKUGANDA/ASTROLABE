/**
 * ASTROLABE API — /api/v1/admin/events (GET snapshot, POST ingest)
 * Idempotent connector ingestion with dead-letter reconciliation (§8E/§9):
 * duplicates collapse, id conflicts and malformed deliveries are
 * quarantined with reason codes for a human to reconcile.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { eventStoreSnapshot, ingestEvents } from "@/lib/events/store";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;
  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.events.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
  });
  const snapshot = eventStoreSnapshot();
  return success({
    admittedCount: snapshot.admitted.length,
    deadLetterCount: snapshot.deadLetter.length,
    duplicateCount: snapshot.duplicateCount,
    deadLetter: snapshot.deadLetter.slice(-20),
  });
}

export async function POST(req: NextRequest) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;

  let body: { events?: unknown[] };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  if (!Array.isArray(body.events)) {
    return error("E_VALIDATION", "`events` (an array of journey events) is required", 422);
  }

  const report = ingestEvents(body.events);
  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.events.ingest",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: `admitted=${report.accepted.length} duplicates=${report.duplicates} quarantined=${report.quarantined.length}`,
  });
  return success(report);
}
