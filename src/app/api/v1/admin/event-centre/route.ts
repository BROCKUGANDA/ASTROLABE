/**
 * ASTROLABE API — /api/v1/admin/event-centre
 *
 * GET  the unified event stream (audit · journey · requests · escalations ·
 *      execution · connector dead-letter), filterable and paginated.
 * POST {action:"replay", employeeId, asOf?} previews the deterministic effect
 *      of folding admitted connector events into one employee's assessment.
 *      It writes nothing and triggers no external side effect.
 *
 * Role-gated server-side (`admin.events`) and audited on every call.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { employees } from "@/lib/data/pack";
import {
  EVENT_CATEGORIES,
  buildEventCentre,
  replayEmployeeJourney,
  type EventCategory,
} from "@/lib/ops/event-centre";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function parseDate(
  value: string | null,
  field: string,
): { ok: true; value?: string } | { ok: false; message: string } {
  if (!value) return { ok: true };
  if (Number.isNaN(new Date(value).getTime())) {
    return { ok: false, message: `\`${field}\` must be a valid ISO 8601 date` };
  }
  return { ok: true, value };
}

export async function GET(req: NextRequest) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;

  const params = req.nextUrl.searchParams;
  const categoryParam = params.get("category");
  if (
    categoryParam &&
    categoryParam !== "all" &&
    !(EVENT_CATEGORIES as readonly string[]).includes(categoryParam)
  ) {
    return error("E_VALIDATION", "Unknown event category", 422, {
      hint: `category must be one of: all, ${EVENT_CATEGORIES.join(", ")}`,
    });
  }
  const employeeId = params.get("employeeId") ?? undefined;
  if (employeeId && !employees.some((e) => e.id === employeeId)) {
    return error("E_NOT_FOUND", `Unknown employee ${employeeId}`, 404, {
      hint: "Use an id from GET /api/v1/employees.",
    });
  }
  const from = parseDate(params.get("from"), "from");
  if (!from.ok) return error("E_VALIDATION", from.message, 422);
  const to = parseDate(params.get("to"), "to");
  if (!to.ok) return error("E_VALIDATION", to.message, 422);

  const rawLimit = params.get("limit");
  const rawOffset = params.get("offset");
  const limit = rawLimit === null ? undefined : Number(rawLimit);
  const offset = rawOffset === null ? undefined : Number(rawOffset);
  if (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 250)) {
    return error("E_VALIDATION", "`limit` must be an integer between 1 and 250", 422);
  }
  if (offset !== undefined && (!Number.isInteger(offset) || offset < 0)) {
    return error("E_VALIDATION", "`offset` must be a non-negative integer", 422);
  }

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.event_centre.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "aggregate_analytics",
    requestId: params.get("q") ? "event-centre:search" : "event-centre:list",
  });

  const page = buildEventCentre({
    category: (categoryParam as EventCategory | "all" | null) ?? "all",
    employeeId,
    q: params.get("q") ?? undefined,
    from: from.value,
    to: to.value,
    limit,
    offset,
  });
  return success(page, { servedFrom: "deterministic", asOf: page.generatedAt });
}

export async function POST(req: NextRequest) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;

  let body: { action?: string; employeeId?: string; asOf?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  if (body.action !== "replay") {
    return error("E_VALIDATION", '`action` must be "replay"', 422, {
      hint: "Replay is a read-only preview; it never mutates the event log.",
    });
  }
  if (!body.employeeId) {
    return error("E_VALIDATION", "`employeeId` is required", 422);
  }
  if (body.asOf && Number.isNaN(new Date(body.asOf).getTime())) {
    return error("E_VALIDATION", "`asOf` must be a valid ISO 8601 date", 422);
  }

  const diff = replayEmployeeJourney(body.employeeId, body.asOf);
  if (!diff) {
    return error("E_NOT_FOUND", `Unknown employee ${body.employeeId}`, 404, {
      hint: "Use an id from GET /api/v1/employees.",
    });
  }

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.event_centre.replay",
    subject: body.employeeId,
    lawfulBasis: "legitimate_interests",
    purpose: "replay_preview_no_side_effects",
  });

  return success(diff, { servedFrom: "deterministic", asOf: diff.asOf });
}
