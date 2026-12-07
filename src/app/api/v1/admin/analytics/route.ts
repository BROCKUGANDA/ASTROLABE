/**
 * ASTROLABE API — /api/v1/admin/analytics (GET)
 *
 * Operational analytics computed from the pack, the request ledger, the
 * answer log and the escalation store. Every figure is derived at `asOf`;
 * metrics the data cannot support are returned as `notMeasured` with a reason
 * instead of being estimated.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { buildAnalytics, type JourneyFilter } from "@/lib/ops/analytics";
import { GROUP_OWNERS } from "@/lib/requests/directory";

export const dynamic = "force-dynamic";

const JOURNEY_FILTERS: JourneyFilter[] = ["all", "onboarding", "mobility"];

export async function GET(req: NextRequest) {
  const start = Date.now();
  const auth = await guard(req, "ops.dashboard");
  if (!auth.ok) return auth.response;

  const params = req.nextUrl.searchParams;
  const journeyParam = (params.get("journeyType") ?? "all") as JourneyFilter;
  if (!JOURNEY_FILTERS.includes(journeyParam)) {
    return error("E_VALIDATION", "`journeyType` must be all, onboarding or mobility", 422);
  }
  const ownerGroup = params.get("ownerGroup") ?? "all";
  if (ownerGroup !== "all" && !(ownerGroup in GROUP_OWNERS)) {
    return error("E_VALIDATION", `Unknown owner group ${ownerGroup}`, 422, {
      hint: `Known groups: ${Object.keys(GROUP_OWNERS).join(", ")}`,
    });
  }
  const asOfParam = params.get("asOf");
  if (asOfParam && Number.isNaN(new Date(asOfParam).getTime())) {
    return error("E_VALIDATION", "`asOf` must be a valid ISO 8601 date", 422);
  }

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "ops.analytics.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "aggregate_analytics",
  });

  const result = buildAnalytics({
    asOf: asOfParam ?? undefined,
    journeyType: journeyParam,
    ownerGroup,
  });
  return success(result, {
    servedFrom: "deterministic",
    asOf: result.asOf,
    latencyMs: Date.now() - start,
  });
}
