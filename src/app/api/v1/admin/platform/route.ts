/**
 * ASTROLABE API — /api/v1/admin/platform (GET)
 *
 * Platform administration read model (§8E): release identity, environment
 * separation, persistence mode, worker state, database backup status,
 * configured-secret booleans, audit integrity and the RBAC matrix. The
 * aggregation lives in `lib/ops/platform.ts`; this route authorises, audits
 * and serves it.
 */
import { NextRequest } from "next/server";
import { success } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { buildPlatformSnapshot } from "@/lib/ops/platform";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const start = Date.now();
  const auth = await guard(req, "admin");
  if (!auth.ok) return auth.response;

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.platform.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
  });

  const snapshot = await buildPlatformSnapshot();
  return success(snapshot, {
    servedFrom: "deterministic",
    latencyMs: Date.now() - start,
  });
}
