/**
 * ASTROLABE API — /api/v1/admin/workflows/map (GET)
 * The live journey map as the engine sees it right now (pack map, or the
 * hot-swapped published version). This is what the visual editor edits.
 */
import { NextRequest } from "next/server";
import { success } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { packData } from "@/lib/engine/assess";
import { currentPublishedWorkflow } from "@/lib/ops/workflows";
import { MAP_VERSION } from "@/lib/data/pack";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await guard(req, "admin.workflows");
  if (!auth.ok) return auth.response;
  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.workflows.map.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
  });
  const published = currentPublishedWorkflow();
  return success({
    steps: packData().steps,
    mapVersion: MAP_VERSION,
    publishedWorkflowId: published?.id ?? null,
    publishedLabel: published?.label ?? null,
  });
}
