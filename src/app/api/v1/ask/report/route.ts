/**
 * ASTROLABE API — /api/v1/ask/report (POST)
 *
 * "This answer is wrong."
 *
 * The Ask screen used to thank the employee and say the team would review
 * the answer, without recording that anyone had ever said so. A feedback
 * button that leaves no trace is a feedback button that does not exist.
 *
 * This records the report in the append-only audit chain — with the answer
 * id, the question as it was asked, and the employee's own note — and
 * returns a reference the employee can quote. It does not promise a reply:
 * nothing is dispatched, because there is no dispatching system behind it in
 * this build.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = await guard(req, "ask");
  if (!auth.ok) return auth.response;

  let body: { answerId?: string; question?: string; note?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }

  const answerId = (body.answerId ?? "").trim();
  if (!answerId) {
    return error("E_VALIDATION", "The answer being reported is required.", 422, {
      retryable: false,
    });
  }

  const note = (body.note ?? "").trim().slice(0, 2000);
  const question = (body.question ?? "").trim().slice(0, 2000);

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "ask.answer_disputed",
    subject: answerId,
    lawfulBasis: "legitimate_interests",
    purpose: `disputed answer ${answerId}: ${question.slice(0, 120)}${note ? ` — ${note.slice(0, 120)}` : ""}`,
  });

  return success({
    answerId,
    recordedAt: new Date().toISOString(),
    handling:
      "Recorded against the answer id in the audit chain. This build has no review queue behind it, so nothing is dispatched automatically; the record is what an administrator reads.",
  });
}
