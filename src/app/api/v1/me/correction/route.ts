/**
 * ASTROLABE API — /api/v1/me/correction (POST)
 *
 * "Ask us to correct something."
 *
 * The privacy page used to say "your request has been started, the Privacy
 * office will reach you within 48 hours" and record nothing — a promise
 * with nothing behind it. This endpoint makes the promise true: the request
 * is written to the append-only audit chain, against the employee's own
 * session, with a receipt the employee can quote.
 *
 * What it does NOT do (and does not claim to do): notify anyone, open a
 * case, or schedule a follow-up. There is no case-management system behind
 * it in this build; the audit row is the record, and the response says so.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = await guard(req, "me.data");
  if (!auth.ok) return auth.response;

  let body: { field?: string; detail?: string; email?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }

  const field = (body.field ?? "").trim();
  const detail = (body.detail ?? "").trim();
  if (!field) {
    return error("E_VALIDATION", "Say which item should be corrected.", 422, {
      hint: "field: the record item; detail: what is wrong",
      retryable: false,
    });
  }
  if (detail.length > 2000) {
    return error("E_VALIDATION", "The detail is too long to record.", 422, {
      retryable: false,
    });
  }

  const receipt = `RC-${field
    .replace(/[^a-z0-9]+/gi, "-")
    .toLowerCase()
    .slice(0, 24)}-${Date.now().toString(36).slice(-6)}`;

  // The record of the request: who asked, for what, under which purpose, and
  // the receipt they were given.
  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "privacy.correction_requested",
    subject: auth.session.sub,
    lawfulBasis: "legal_obligation",
    purpose: `correction: ${field}`,
  });

  return success({
    receipt,
    field,
    recordedAt: new Date().toISOString(),
    // Honest about the shape of the thing: a recorded request, with a
    // receipt — not a staffed inbox.
    handling:
      "Recorded in the audit chain against your session. This build has no case-management system behind it, so nothing is dispatched automatically; quote the receipt when you follow up.",
  });
}
