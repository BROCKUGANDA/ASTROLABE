/**
 * ASTROLABE API — /api/v1/admin/map-fix
 *
 * GET   the journey-map fix proposal queue with status counts.
 * POST  { id, decision: "accept" | "reject", note? } decides one proposal.
 *
 * Accepting creates a workflow DRAFT from the proposal (a target or owner
 * change to the proposed step) and links it back. It never publishes: the
 * draft still goes through submit → second approver → publish, exactly like
 * any other map change, and the four-eyes rule in the registry applies.
 *
 * Role-gated server-side (`admin.workflows`) and audited on every call.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { steps as LIVE_STEPS } from "@/lib/data/pack";
import { createWorkflowDraft } from "@/lib/ops/workflows";
import {
  decideProposal,
  listProposals,
  proposalById,
  type MapFixProposal,
} from "@/lib/ops/map-fix";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const auth = await guard(req, "admin.workflows");
  if (!auth.ok) return auth.response;

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.map_fix.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "journey_map_administration",
  });

  const all = listProposals();
  const counts = { proposed: 0, accepted: 0, rejected: 0 };
  for (const p of all) counts[p.status] += 1;
  return success({ proposals: all, counts });
}

export async function POST(req: NextRequest) {
  const auth = await guard(req, "admin.workflows");
  if (!auth.ok) return auth.response;

  let body: { id?: string; decision?: string; note?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  if (!body.id || (body.decision !== "accept" && body.decision !== "reject")) {
    return error("E_VALIDATION", "`id` and `decision` (accept|reject) are required", 422);
  }
  if (!proposalById(body.id)) {
    return error("E_NOT_FOUND", `Unknown proposal ${body.id}`, 404);
  }

  let decided;
  try {
    decided = decideProposal({
      id: body.id,
      decision: body.decision,
      note: body.note,
      actor: auth.session.sub,
      createDraft:
        body.decision === "accept"
          ? (proposal: MapFixProposal) => {
              // Apply the proposal's intent to the live map as a candidate.
              const candidate = LIVE_STEPS.map((step) => {
                if (step.key !== proposal.stepKey) return step;
                if (proposal.changeType === "adjust_target") {
                  return { ...step, targetHours: Math.round(step.targetHours * 1.5) };
                }
                return step;
              });
              const draft = createWorkflowDraft({
                authorId: auth.session.sub,
                label: `Map fix ${proposal.id} · ${proposal.changeType} · ${proposal.stepKey}`,
                steps: candidate,
              });
              return draft.id;
            }
          : undefined,
    });
  } catch (err) {
    return error("E_CONFLICT", err instanceof Error ? err.message : "Decision failed", 409);
  }

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: `admin.map_fix.${body.decision}`,
    subject: body.id,
    lawfulBasis: "legitimate_interests",
    purpose: "journey_map_administration",
    requestId: decided.workflowId ?? body.id,
  });

  return success(decided);
}
