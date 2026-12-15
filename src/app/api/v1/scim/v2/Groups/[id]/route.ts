/**
 * ASTROLABE API — /api/v1/scim/v2/Groups/:id (SCIM 2.0)
 *
 * GET   one group.
 * PATCH replace the member list (the IdP's way of moving people between roles).
 */
import { NextRequest, NextResponse } from "next/server";
import {
  authorizeScim,
  groupById,
  groupResource,
  scimAudit,
  setGroupMembers,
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

export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = enforceRateLimit(req, "general", RATE_LIMITS.general, "scim");
  if (!gate.ok) return gate.response ?? scimError(429, "Too many requests");
  if (!authorizeScim(req.headers.get("authorization"))) return scimError(401, "Unauthorized");
  const { id } = await ctx.params;
  const group = groupById(id);
  if (!group) return scimError(404, "Group not found");
  return NextResponse.json(groupResource(group), { headers: { "content-type": SCIM_JSON } });
}

export async function PATCH(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const gate = enforceRateLimit(req, "general", RATE_LIMITS.general, "scim");
  if (!gate.ok) return gate.response ?? scimError(429, "Too many requests");
  if (!authorizeScim(req.headers.get("authorization"))) return scimError(401, "Unauthorized");
  const { id } = await ctx.params;
  if (!groupById(id)) return scimError(404, "Group not found");
  let body: { Operations?: { op?: string; path?: string; value?: unknown }[] };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return scimError(400, "Request body must be valid JSON");
  }
  let members: string[] | null = null;
  for (const op of body.Operations ?? []) {
    if ((op.op ?? "").toLowerCase() !== "replace") continue;
    if (op.path === "members" && Array.isArray(op.value)) {
      members = (op.value as { value?: string }[])
        .map((m) => m.value)
        .filter((v): v is string => Boolean(v));
    }
  }
  if (members === null) return scimError(400, "Only a replace of `members` is supported");
  const group = setGroupMembers(id, members);
  scimAudit("group.update", id, `members=${members.length}`);
  return NextResponse.json(groupResource(group), { headers: { "content-type": SCIM_JSON } });
}
