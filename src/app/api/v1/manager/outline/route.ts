/**
 * ASTROLABE API — /api/v1/manager/outline
 *
 * GET  ?employeeId=…  the manager's saved 30-60-90 outline for a joiner
 *                     (null outline when none saved yet — an honest empty,
 *                     not a fabricated default presented as saved).
 * PUT  { employeeId, outline }  save it. Server stamps updatedAt.
 *
 * Authority mirrors /api/v1/manager/cohort exactly: a manager session may
 * only touch employees in its own reporting line (`managerId === session.sub`
 * and inside `session.scope`); admin/judge sessions are unrestricted. Every
 * call is audited. This replaces a browser-only save that toasted "saved"
 * while discarding the outline on reload.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { employees } from "@/lib/data/pack";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { getManagerOutline, setManagerOutline } from "@/lib/ops/workspace-prefs";
import type { Session } from "@/lib/privacy/access";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function employeeInScope(session: Session, employeeId: string): boolean {
  const emp = employees.find((e) => e.id === employeeId);
  if (!emp) return false;
  if (session.role === "admin" || session.role === "judge") return true;
  return emp.managerId === session.sub && session.scope.includes(emp.id);
}

export async function GET(req: NextRequest) {
  const auth = await guard(req, "manager.cohort");
  if (!auth.ok) return auth.response;

  const employeeId = req.nextUrl.searchParams.get("employeeId");
  if (!employeeId) return error("E_VALIDATION", "employeeId is required", 422);
  if (!employeeInScope(auth.session, employeeId)) {
    return error("E_FORBIDDEN", "That employee is not in your cohort.", 403);
  }

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "manager.outline.read",
    subject: employeeId,
    lawfulBasis: "legitimate_interests",
    purpose: "team_onboarding_plan",
  });

  const record = getManagerOutline(auth.session.sub, employeeId);

  return success(
    { employeeId, outline: record?.outline ?? null, updatedAt: record?.updatedAt ?? null },
    { servedFrom: "deterministic" },
  );
}

export async function PUT(req: NextRequest) {
  const auth = await guard(req, "manager.cohort");
  if (!auth.ok) return auth.response;

  let body: { employeeId?: unknown; outline?: unknown };
  try {
    body = (await req.json()) as { employeeId?: unknown; outline?: unknown };
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return error("E_VALIDATION", "Body must be an object", 422);
  }
  const employeeId = body.employeeId;
  if (typeof employeeId !== "string" || employeeId.length === 0) {
    return error("E_VALIDATION", "employeeId is required", 422);
  }
  if (!employeeInScope(auth.session, employeeId)) {
    return error("E_FORBIDDEN", "That employee is not in your cohort.", 403);
  }

  let record;
  try {
    record = setManagerOutline(auth.session.sub, employeeId, body.outline, auth.session.sub);
  } catch (err) {
    return error("E_VALIDATION", err instanceof Error ? err.message : "Invalid outline", 422);
  }

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "manager.outline.update",
    subject: employeeId,
    lawfulBasis: "legitimate_interests",
    purpose: "team_onboarding_plan",
  });

  return success(record, { servedFrom: "deterministic" });
}
