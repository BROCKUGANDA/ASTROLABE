/**
 * ASTROLABE API — /api/v1/admin/directory/[id] (POST transition)
 * Actions: submit | approve | reject | publish | rollback.
 * The acting human is the authenticated session; four-eyes is enforced in
 * the registry, not in the interface.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import {
  approveDirectoryVersion,
  publishDirectoryVersion,
  rejectDirectoryVersion,
  rollbackDirectoryVersion,
  submitDirectoryVersion,
} from "@/lib/requests/directory";

export const dynamic = "force-dynamic";

const ACTIONS = ["submit", "approve", "reject", "publish", "rollback"] as const;
type Action = (typeof ACTIONS)[number];

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await guard(req, "admin");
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
    const version =
      action === "submit"
        ? submitDirectoryVersion(id, actor)
        : action === "approve"
          ? approveDirectoryVersion(id, actor)
          : action === "reject"
            ? rejectDirectoryVersion(id, actor, body.reason ?? "")
            : action === "publish"
              ? publishDirectoryVersion(id, actor)
              : rollbackDirectoryVersion(id, actor);
    appendAudit({
      actor,
      actorRole: auth.session.role,
      action: `admin.directory.${action}`,
      subject: id,
      lawfulBasis: "legitimate_interests",
    });
    return success(version);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const status = message.includes("not_found") ? 404 : 422;
    return error(status === 404 ? "E_NOT_FOUND" : "E_VALIDATION", message, status);
  }
}
