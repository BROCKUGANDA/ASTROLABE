/**
 * ASTROLABE API — /api/v1/admin/ops (GET)
 * Emirates Operations Centre read model (§8A/D): request volumes, SLA
 * breaches, pending acknowledgements, outstanding tasks, queue health,
 * bottlenecks, escalations and resolution history, all derived at `asOf`
 * from the event log + request ledger + escalation store.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { allEscalations } from "@/lib/escalations/store";
import { buildOpsDashboard } from "@/lib/ops/dashboard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const start = Date.now();
  const auth = await guard(req, "ops.dashboard");
  if (!auth.ok) return auth.response;

  const asOfParam = req.nextUrl.searchParams.get("asOf");
  const asOf = asOfParam ? new Date(asOfParam) : undefined;
  if (asOfParam && (Number.isNaN(asOf?.getTime()) ?? true)) {
    return error("E_VALIDATION", "`asOf` must be a valid ISO 8601 date", 422);
  }

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "ops.dashboard.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "aggregate_analytics",
  });

  const escalations = allEscalations().map((e) => ({
    id: e.packet.id,
    employeeId: e.packet.employeeId,
    createdAt: e.createdAt,
    ackDeadlineAt: e.ackDeadlineAt,
    acknowledgedAt: e.acknowledgedAt,
    reroutedAt: e.reroutedAt,
  }));

  const dashboard = buildOpsDashboard({ asOf, escalations });
  return success(dashboard, {
    servedFrom: "deterministic",
    asOf: dashboard.asOf,
    latencyMs: Date.now() - start,
  });
}
