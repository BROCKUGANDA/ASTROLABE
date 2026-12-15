/**
 * ASTROLABE API — /api/v1/map-fix
 *
 * GET   the proposal queue. A service owner sees every proposal's status; the
 *       full queue is what the journey-map owner reviews.
 * POST  { requestRef, stepKey, changeType, reason } creates a proposal.
 *
 * A proposal is a request for a map change, never the change itself: only an
 * administrator can accept one (see /api/v1/admin/map-fix), and even then it
 * becomes a workflow DRAFT that still needs a second approver before publish.
 *
 * Role-gated server-side (`service_owner.inbox`) and audited on every call.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import {
  CHANGE_TYPES,
  createProposal,
  listProposals,
  type ChangeType,
  type ProposalStatus,
} from "@/lib/ops/map-fix";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const STATUSES: ProposalStatus[] = ["proposed", "accepted", "rejected"];

export async function GET(req: NextRequest) {
  const auth = await guard(req, "service_owner.inbox");
  if (!auth.ok) return auth.response;

  const statusParam = req.nextUrl.searchParams.get("status");
  if (statusParam && !STATUSES.includes(statusParam as ProposalStatus)) {
    return error("E_VALIDATION", "Unknown status", 422, {
      hint: `status must be one of: ${STATUSES.join(", ")}`,
    });
  }

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "map_fix.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "journey_map_administration",
  });

  return success({ proposals: listProposals(statusParam as ProposalStatus | undefined) });
}

export async function POST(req: NextRequest) {
  const auth = await guard(req, "service_owner.inbox");
  if (!auth.ok) return auth.response;

  let body: {
    requestRef?: string;
    stepKey?: string;
    changeType?: string;
    reason?: string;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  if (!body.requestRef || !body.stepKey || !body.changeType || !body.reason) {
    return error(
      "E_VALIDATION",
      "`requestRef`, `stepKey`, `changeType` and `reason` are required",
      422,
    );
  }
  if (!CHANGE_TYPES.includes(body.changeType as ChangeType)) {
    return error("E_VALIDATION", "Unknown change type", 422, {
      hint: `changeType must be one of: ${CHANGE_TYPES.join(", ")}`,
    });
  }

  let proposal;
  try {
    proposal = createProposal({
      requestRef: body.requestRef,
      stepKey: body.stepKey,
      changeType: body.changeType as ChangeType,
      reason: body.reason,
      actor: auth.session.sub,
    });
  } catch (err) {
    return error("E_VALIDATION", err instanceof Error ? err.message : "Invalid proposal", 422);
  }

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "map_fix.propose",
    subject: body.requestRef,
    lawfulBasis: "legitimate_interests",
    purpose: "journey_map_administration",
    requestId: proposal.id,
  });

  return success(proposal);
}
