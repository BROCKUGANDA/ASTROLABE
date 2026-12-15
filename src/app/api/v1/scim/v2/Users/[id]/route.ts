/**
 * ASTROLABE API — /api/v1/scim/v2/Users/:id (SCIM 2.0)
 *
 * GET    one user.
 * PATCH  apply a SCIM PatchOp: `active` true/false (deprovision revokes the
 *        subject's sessions in the same step).
 * DELETE deactivates (never hard-deletes) so the audit trail keeps its subject.
 */
import { NextRequest, NextResponse } from "next/server";
import {
  authorizeScim,
  deactivateUser,
  scimAudit,
  setUserActive,
  userById,
  userResource,
} from "@/lib/auth/scim";
import { enforceRateLimit } from "@/lib/api/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const SCIM_JSON = "application/scim+json";

function scimError(status: number, detail: string) {
  return NextResponse.json(
    { schemas: ["urn:ietf:params:scim:api:messages:2.0:Error"], status: String(status), detail },
    { status, headers: { "content-type": SCIM_JSON } },
  );
}

interface ScimPatch {
  Operations?: { op?: string; path?: string; value?: unknown }[];
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = enforceRateLimit(req, "general", RATE_LIMITS.general, "scim");
  if (!gate.ok) return gate.response ?? scimError(429, "Too many requests");
  if (!authorizeScim(req.headers.get("authorization"))) return scimError(401, "Unauthorized");
  const { id } = await ctx.params;
  const user = userById(id);
  if (!user) return scimError(404, "User not found");
  return NextResponse.json(userResource(user), { headers: { "content-type": SCIM_JSON } });
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = enforceRateLimit(req, "general", RATE_LIMITS.general, "scim");
  if (!gate.ok) return gate.response ?? scimError(429, "Too many requests");
  if (!authorizeScim(req.headers.get("authorization"))) return scimError(401, "Unauthorized");
  const { id } = await ctx.params;
  if (!userById(id)) return scimError(404, "User not found");
  let body: ScimPatch;
  try {
    body = (await req.json()) as ScimPatch;
  } catch {
    return scimError(400, "Request body must be valid JSON");
  }
  let next: boolean | null = null;
  for (const op of body.Operations ?? []) {
    if ((op.op ?? "").toLowerCase() !== "replace") continue;
    if (op.path === "active" && typeof op.value === "boolean") next = op.value;
  }
  if (next === null) return scimError(400, "Only a replace of `active` is supported");
  const result = setUserActive(id, next);
  scimAudit("user.update", id, `active=${next}`);
  return NextResponse.json(
    { ...userResource(result.user), sessionsRevoked: result.sessionsRevoked },
    { headers: { "content-type": SCIM_JSON } },
  );
}

export async function DELETE(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = enforceRateLimit(req, "general", RATE_LIMITS.general, "scim");
  if (!gate.ok) return gate.response ?? scimError(429, "Too many requests");
  if (!authorizeScim(req.headers.get("authorization"))) return scimError(401, "Unauthorized");
  const { id } = await ctx.params;
  if (!userById(id)) return scimError(404, "User not found");
  const user = deactivateUser(id);
  scimAudit("user.deactivate", id);
  return NextResponse.json(userResource(user), { headers: { "content-type": SCIM_JSON } });
}
