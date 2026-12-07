/**
 * ASTROLABE API — /api/v1/mobility/cases/[id] (GET one, POST an action)
 *
 * The action vocabulary is the case engine's (submit, eligibility, tasks,
 * approve/reject/return, documents, reassignment, waiver). This route
 * authorises the session, enforces row-level scope, dispatches, writes the
 * platform audit row and maps the engine's typed refusals onto HTTP.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { canAccessEmployee } from "@/lib/privacy/access";
import { engineNow } from "@/lib/engine/clock";
import {
  MobilityError,
  applyMobilityAction,
  casePeople,
  mobilityCaseById,
  type ActionOptions,
  type MobilityAction,
  type MobilityCase,
} from "@/lib/mobility/cases";

export const dynamic = "force-dynamic";

const ACTIONS: MobilityAction[] = [
  "submit",
  "respond",
  "start_eligibility_review",
  "complete_eligibility",
  "start_task",
  "complete_task",
  "approve",
  "reject",
  "return",
  "start_move",
  "complete",
  "cancel",
  "attach_document",
  "verify_document",
  "reassign_task",
  "waive_check",
];

function maySee(
  session: Parameters<typeof canAccessEmployee>[0],
  mobilityCase: MobilityCase,
): boolean {
  if (!canAccessEmployee(session, mobilityCase.employeeId)) return false;
  // A service owner only sees cases with a task in one of their groups.
  if (session.role === "service_owner") {
    return mobilityCase.tasks.some((t) => session.scope.includes(t.ownerGroup));
  }
  return true;
}

function refusal(err: MobilityError) {
  switch (err.code) {
    case "not_found":
      return error("E_NOT_FOUND", err.message, 404, { retryable: false });
    case "forbidden":
      return error("E_FORBIDDEN", err.message, 403, { retryable: false });
    case "conflict":
      return error("E_CONFLICT", err.message, 409, { retryable: false });
    case "incomplete_submission":
      return error("E_INCOMPLETE", err.message, 422, {
        hint: "Complete the named items, then retry.",
        retryable: false,
      });
    case "validation":
      return error("E_VALIDATION", err.message, 422, { retryable: false });
  }
}

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx) {
  const start = Date.now();
  const auth = await guard(req, "mobility.cases.read");
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const mobilityCase = mobilityCaseById(id);
  if (!mobilityCase) return error("E_NOT_FOUND", `Mobility case ${id} does not exist.`, 404);
  if (!maySee(auth.session, mobilityCase)) {
    return error("E_FORBIDDEN", "That mobility case is outside this session's scope.", 403, {
      retryable: false,
    });
  }
  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "mobility.case.read",
    subject: mobilityCase.employeeId,
    lawfulBasis: "legitimate_interests",
    purpose: mobilityCase.ref,
  });
  return success(
    { case: mobilityCase, people: casePeople(mobilityCase), asOf: engineNow().toISOString() },
    { servedFrom: "deterministic", latencyMs: Date.now() - start },
  );
}

interface ActionBody extends ActionOptions {
  action?: string;
}

export async function POST(req: NextRequest, ctx: Ctx) {
  const start = Date.now();
  const auth = await guard(req, "mobility.cases.write");
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const mobilityCase = mobilityCaseById(id);
  if (!mobilityCase) return error("E_NOT_FOUND", `Mobility case ${id} does not exist.`, 404);
  if (!maySee(auth.session, mobilityCase)) {
    return error("E_FORBIDDEN", "That mobility case is outside this session's scope.", 403, {
      retryable: false,
    });
  }

  let body: ActionBody;
  try {
    body = (await req.json()) as ActionBody;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  const action = body.action as MobilityAction | undefined;
  if (!action || !ACTIONS.includes(action)) {
    return error("E_VALIDATION", `\`action\` must be one of ${ACTIONS.join(", ")}.`, 422);
  }

  try {
    const updated = applyMobilityAction(
      id,
      action,
      { id: auth.session.sub, role: auth.session.role },
      {
        taskId: body.taskId,
        documentId: body.documentId,
        fileName: body.fileName,
        primaryOwnerId: body.primaryOwnerId,
        backupOwnerId: body.backupOwnerId,
        checkId: body.checkId,
        note: body.note,
        targetDate: body.targetDate,
      },
    );
    appendAudit({
      actor: auth.session.sub,
      actorRole: auth.session.role,
      action: `mobility.case.${action}`,
      subject: updated.employeeId,
      lawfulBasis: "legitimate_interests",
      purpose: `${updated.ref}:${updated.status}`,
    });
    return success(updated, { servedFrom: "live", latencyMs: Date.now() - start });
  } catch (err) {
    if (err instanceof MobilityError) return refusal(err);
    throw err;
  }
}
