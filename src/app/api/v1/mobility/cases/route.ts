/**
 * ASTROLABE API — /api/v1/mobility/cases (GET list, POST create)
 *
 * Internal mobility orchestration (§5). Reads are scoped by the session:
 * the employee sees their own cases, a manager their cohort, an HRBP their
 * portfolio, a service owner the cases with a task in their group, and
 * admin/judge everything. Creation is the employee's own move request or an
 * HR-initiated case for someone in scope.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard, subjectGuard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { canAccessEmployee, type Session } from "@/lib/privacy/access";
import type { Location } from "@/lib/data/pack";
import { engineNow } from "@/lib/engine/clock";
import {
  MobilityError,
  casePeople,
  createMobilityCase,
  listMobilityCases,
  type CasePerson,
  type MobilityCase,
} from "@/lib/mobility/cases";

export const dynamic = "force-dynamic";

const LOCATIONS: Location[] = ["DXB", "AUH", "SHJ", "REMOTE"];

function visibleCases(session: Session): MobilityCase[] {
  const all = listMobilityCases();
  switch (session.role) {
    case "employee":
      return all.filter((c) => c.employeeId === session.sub);
    case "manager":
      return all.filter((c) => session.scope.includes(c.employeeId));
    case "hrbp":
      return session.scope.length === 0
        ? all
        : all.filter((c) => session.scope.includes(c.employeeId));
    case "service_owner":
      return all.filter((c) => c.tasks.some((t) => session.scope.includes(t.ownerGroup)));
    default:
      return all;
  }
}

export async function GET(req: NextRequest) {
  const start = Date.now();
  const auth = await guard(req, "mobility.cases.read");
  if (!auth.ok) return auth.response;

  const employeeId = req.nextUrl.searchParams.get("employeeId");
  if (employeeId && !canAccessEmployee(auth.session, employeeId)) {
    return error("E_FORBIDDEN", "That employee is outside this session's scope.", 403, {
      retryable: false,
    });
  }
  const status = req.nextUrl.searchParams.get("status") ?? undefined;
  let cases = visibleCases(auth.session);
  if (employeeId) cases = cases.filter((c) => c.employeeId === employeeId);
  if (status) cases = cases.filter((c) => c.status === status);

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "mobility.cases.list",
    subject: employeeId ?? auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "case_coordination",
  });

  const people: Record<string, CasePerson> = {};
  for (const c of cases) Object.assign(people, casePeople(c));

  return success(
    { cases, total: cases.length, people, asOf: engineNow().toISOString() },
    { servedFrom: "deterministic", latencyMs: Date.now() - start },
  );
}

interface CreateBody {
  employeeId?: string;
  toRole?: string;
  toDepartment?: string;
  toLocation?: Location;
  targetDate?: string | null;
  reason?: string;
}

export async function POST(req: NextRequest) {
  const start = Date.now();
  const auth = await guard(req, "mobility.cases.write");
  if (!auth.ok) return auth.response;

  let body: CreateBody;
  try {
    body = (await req.json()) as CreateBody;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }

  // The employee opens their own case. HR may open one for someone in scope.
  const isHr = auth.session.role === "hrbp" || auth.session.role === "admin";
  if (!isHr && auth.session.role !== "employee") {
    return error(
      "E_FORBIDDEN",
      "Only the employee (or HR on their behalf) may open a mobility case.",
      403,
      { retryable: false },
    );
  }
  const employeeId = auth.session.role === "employee" ? auth.session.sub : (body.employeeId ?? "");
  if (!employeeId) {
    return error("E_VALIDATION", "`employeeId` is required for an HR-created case.", 422);
  }
  if (isHr) {
    const subject = subjectGuard(auth.session, employeeId, "mobility.case.create");
    if (!subject.ok) return subject.response;
  }
  if (!body.toRole || !body.toDepartment) {
    return error("E_VALIDATION", "`toRole` and `toDepartment` are required.", 422);
  }
  if (body.toLocation && !LOCATIONS.includes(body.toLocation)) {
    return error("E_VALIDATION", `\`toLocation\` must be one of ${LOCATIONS.join(", ")}.`, 422);
  }

  try {
    const mobilityCase = createMobilityCase({
      employeeId,
      toRole: body.toRole,
      toDepartment: body.toDepartment,
      toLocation: body.toLocation ?? "DXB",
      targetDate: body.targetDate ?? null,
      reason: body.reason ?? "",
      actor: { id: auth.session.sub, role: auth.session.role },
    });
    appendAudit({
      actor: auth.session.sub,
      actorRole: auth.session.role,
      action: "mobility.case.created",
      subject: employeeId,
      lawfulBasis: "legitimate_interests",
      purpose: mobilityCase.ref,
    });
    return success(mobilityCase, { servedFrom: "live", latencyMs: Date.now() - start });
  } catch (err) {
    if (err instanceof MobilityError) {
      return error(
        err.code === "not_found"
          ? "E_NOT_FOUND"
          : err.code === "validation"
            ? "E_VALIDATION"
            : "E_CONFLICT",
        err.message,
        err.code === "not_found" ? 404 : err.code === "validation" ? 422 : 409,
        { retryable: false },
      );
    }
    throw err;
  }
}
