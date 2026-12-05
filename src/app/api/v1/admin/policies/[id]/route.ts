/**
 * ASTROLABE API — /api/v1/admin/policies/[id] (POST transition)
 * Actions: submit | approve | reject | publish | retire.
 * The acting human is the authenticated session, for the same four-eyes
 * reason as workflow transitions.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import {
  approvePolicy,
  publishPolicy,
  rejectPolicy,
  retirePolicy,
  submitPolicy,
} from "@/lib/ops/policies";

export const dynamic = "force-dynamic";

const ACTIONS = ["submit", "approve", "reject", "publish", "retire"] as const;
type Action = (typeof ACTIONS)[number];

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await guard(req, "admin.policies");
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;

  let body: { action?: string; reason?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  if (!body.action || !(ACTIONS as readonly string[]).includes(body.action)) {
    return error("E_VALIDATION", `action must be one of: ${ACTIONS.join(", ")}`, 422);
  }
  const action = body.action as Action;
  const actor = auth.session.sub;

  try {
    const policy =
      action === "submit"
        ? submitPolicy(id, actor)
        : action === "approve"
          ? approvePolicy(id, actor)
          : action === "reject"
            ? rejectPolicy(id, actor, body.reason ?? "")
            : action === "publish"
              ? publishPolicy(id, actor)
              : retirePolicy(id, actor, body.reason ?? "");
    appendAudit({
      actor,
      actorRole: auth.session.role,
      action: `admin.policies.${action}`,
      subject: id,
      lawfulBasis: "legitimate_interests",
    });
    return success(policy);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return error("E_VALIDATION", message, 422);
  }
}
