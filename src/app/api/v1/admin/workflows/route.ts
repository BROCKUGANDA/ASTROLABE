/**
 * ASTROLABE API — /api/v1/admin/workflows (GET list, POST create draft)
 * Workflow administration registry (§8B). Transitions live on [id]/route.ts.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { createWorkflowDraft, currentPublishedWorkflow, listWorkflows } from "@/lib/ops/workflows";
import type { JourneyStep } from "@/lib/data/pack";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await guard(req, "admin.workflows");
  if (!auth.ok) return auth.response;
  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.workflows.list",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
  });
  return success({
    workflows: listWorkflows(),
    currentPublishedId: currentPublishedWorkflow()?.id ?? null,
  });
}

export async function POST(req: NextRequest) {
  const auth = await guard(req, "admin.workflows");
  if (!auth.ok) return auth.response;

  let body: { label?: string; steps?: JourneyStep[] };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  if (body.steps !== undefined && !Array.isArray(body.steps)) {
    return error("E_VALIDATION", "`steps` must be an array of journey steps", 422);
  }

  try {
    // The author is the authenticated admin session — never a body field,
    // because four-eyes compares author against approver by identity.
    const workflow = createWorkflowDraft({
      authorId: auth.session.sub,
      label: body.label ?? "",
      steps: body.steps,
    });
    appendAudit({
      actor: auth.session.sub,
      actorRole: auth.session.role,
      action: "admin.workflows.create",
      subject: workflow.id,
      lawfulBasis: "legitimate_interests",
    });
    return success(workflow);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return error("E_VALIDATION", message, 422);
  }
}
