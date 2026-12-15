/**
 * ASTROLABE API — /api/v1/service-owner/prefs
 *
 * GET  the signed-in service owner's saved weekly capacity declaration,
 *      leave flags and notification-channel preferences (nulls when never
 *      saved — the screen then shows its defaults as unsaved declarations).
 * PUT  { capacityByDay?, leaveByDay?, notifications? }  merge and save.
 *      The subject is always the session; a body cannot aim prefs at
 *      another owner.
 *
 * Authority: `service_owner.inbox`, the same gate as the map-fix inbox.
 * Every call is audited. Replaces browser-session-only saves that toasted
 * "saved" and discarded the declaration on reload.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import {
  getServicePrefs,
  setServicePrefs,
  type ServicePrefsPatch,
} from "@/lib/ops/workspace-prefs";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const auth = await guard(req, "service_owner.inbox");
  if (!auth.ok) return auth.response;

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "service_owner.prefs.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "service_capacity_declaration",
  });

  const record = getServicePrefs(auth.session.sub);
  return success(
    {
      capacityByDay: record?.capacityByDay ?? null,
      leaveByDay: record?.leaveByDay ?? null,
      notifications: record?.notifications ?? null,
      updatedAt: record?.updatedAt ?? null,
    },
    { servedFrom: "deterministic" },
  );
}

export async function PUT(req: NextRequest) {
  const auth = await guard(req, "service_owner.inbox");
  if (!auth.ok) return auth.response;

  let body: ServicePrefsPatch;
  try {
    body = (await req.json()) as ServicePrefsPatch;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return error("E_VALIDATION", "Body must be an object", 422);
  }

  let record;
  try {
    record = setServicePrefs(auth.session.sub, body, auth.session.sub);
  } catch (err) {
    return error("E_VALIDATION", err instanceof Error ? err.message : "Invalid prefs", 422);
  }

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "service_owner.prefs.update",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "service_capacity_declaration",
  });

  return success(record, { servedFrom: "deterministic" });
}
