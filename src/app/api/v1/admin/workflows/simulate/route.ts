/**
 * ASTROLABE API — /api/v1/admin/workflows/simulate (POST)
 * Run the deterministic engine against a candidate map over the synthetic
 * pack, without publishing anything (§8B simulation).
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { simulateWorkflow } from "@/lib/ops/workflows";
import type { JourneyStep } from "@/lib/data/pack";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const auth = await guard(req, "admin.workflows");
  if (!auth.ok) return auth.response;

  let body: { steps?: JourneyStep[]; asOf?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  if (!Array.isArray(body.steps) || body.steps.length === 0) {
    return error("E_VALIDATION", "`steps` (a non-empty journey-step array) is required", 422, {
      hint: "Send the candidate map; simulation never publishes it.",
    });
  }

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.workflows.simulate",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
  });

  const result = simulateWorkflow(body.steps, { asOf: body.asOf });
  return success(result, { servedFrom: "deterministic" });
}
