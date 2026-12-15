/**
 * ASTROLABE API — /api/v1/admin/handover
 *
 * GET   the client administrator's handover record (ownership roster,
 *       training completions, acceptance-checklist sign-offs).
 * POST  merge a patch into it. The server stamps the sign-off time and the
 *       signer is the session, never a body field.
 *
 * This was browser localStorage in the Handover Centre; it is platform state
 * now, written through the durable seam like every other store.
 *
 * Role-gated server-side (`admin.events`, the same gate as the governance
 * console) and audited on every call.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { applyHandoverPatch, handoverRecord, type HandoverPatch } from "@/lib/ops/handover";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.handover.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "operational_handover",
  });

  return success(handoverRecord(), { servedFrom: "deterministic" });
}

export async function POST(req: NextRequest) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;

  let body: HandoverPatch;
  try {
    body = (await req.json()) as HandoverPatch;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return error("E_VALIDATION", "Body must be an object", 422);
  }

  let record;
  try {
    record = applyHandoverPatch(body, auth.session.sub);
  } catch (err) {
    return error("E_VALIDATION", err instanceof Error ? err.message : "Invalid patch", 422);
  }

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.handover.update",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "operational_handover",
  });

  return success(record, { servedFrom: "deterministic" });
}
