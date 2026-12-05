/**
 * ASTROLABE API — /api/v1/admin/policies (GET list, POST create draft)
 * Policy administration registry (§8C). Transitions live on [id]/route.ts.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { createPolicyDraft, listPolicies, retrievableChunks } from "@/lib/ops/policies";
import { engineNow } from "@/lib/engine/engine";
import type { PolicyChunk } from "@/lib/data/pack";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await guard(req, "admin.policies");
  if (!auth.ok) return auth.response;
  const asOf = engineNow();
  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.policies.list",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
  });
  const policies = listPolicies(asOf);
  return success({
    policies,
    retrievableNow: retrievableChunks(asOf).length,
    asOf: asOf.toISOString(),
  });
}

export async function POST(req: NextRequest) {
  const auth = await guard(req, "admin.policies");
  if (!auth.ok) return auth.response;

  let body: { chunk?: PolicyChunk; ownerId?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  if (!body.chunk || typeof body.chunk !== "object") {
    return error("E_VALIDATION", "`chunk` (a PolicyChunk object) is required", 422);
  }

  try {
    const policy = createPolicyDraft({
      authorId: auth.session.sub,
      ownerId: body.ownerId ?? "",
      chunk: body.chunk,
    });
    appendAudit({
      actor: auth.session.sub,
      actorRole: auth.session.role,
      action: "admin.policies.create",
      subject: policy.chunk.id,
      lawfulBasis: "legitimate_interests",
    });
    return success(policy);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return error("E_VALIDATION", message, 422);
  }
}
