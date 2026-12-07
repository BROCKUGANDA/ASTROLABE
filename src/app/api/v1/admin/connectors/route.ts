/**
 * ASTROLABE API — /api/v1/admin/connectors (GET list, POST sync)
 *
 * Connector operations surface (§9). GET lists registered connectors and
 * their health. POST { id, dryRun? } runs one connector: pull → map →
 * ingest through the same idempotent seam the webhook uses. dryRun
 * validates without admitting anything.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { listConnectors, runConnectorSync, capabilityCatalogue } from "@/lib/connectors/framework";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;
  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.connectors.list",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
  });
  return success({
    connectors: listConnectors(),
    // What the platform can do, and which connection offers it — the gap
    // between the two is the deployment's integration debt, made visible.
    capabilities: capabilityCatalogue(),
  });
}

export async function POST(req: NextRequest) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;

  let body: { id?: string; dryRun?: boolean };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  if (!body.id || typeof body.id !== "string") {
    return error("E_VALIDATION", "`id` (connector id) is required", 422);
  }

  const result = await runConnectorSync(body.id, { dryRun: body.dryRun === true });
  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: result.dryRun ? "admin.connectors.dry_run" : "admin.connectors.sync",
    subject: body.id,
    lawfulBasis: "legitimate_interests",
    purpose: result.skippedReason ?? `admitted=${result.report?.accepted.length ?? 0}`,
  });
  if (result.skippedReason?.startsWith("sync_failed")) {
    return error("E_UPSTREAM", result.skippedReason, 502, { retryable: true });
  }
  return success(result);
}
