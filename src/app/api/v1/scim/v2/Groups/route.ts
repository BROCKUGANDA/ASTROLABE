/**
 * ASTROLABE API — /api/v1/scim/v2/Groups (SCIM 2.0)
 *
 * GET   list groups.
 * POST  create a group carrying ASTROLABE roles (filtered to the allowlist).
 *
 * Bearer-token authenticated through the secret provider. See
 * src/lib/auth/scim.ts.
 */
import { NextRequest, NextResponse } from "next/server";
import { authorizeScim, createGroup, groupResource, listGroups, scimAudit } from "@/lib/auth/scim";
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

export async function GET(req: NextRequest) {
  const gate = enforceRateLimit(req, "general", RATE_LIMITS.general, "scim");
  if (!gate.ok) return gate.response ?? scimError(429, "Too many requests");
  if (!authorizeScim(req.headers.get("authorization"))) return scimError(401, "Unauthorized");
  return NextResponse.json(
    {
      schemas: ["urn:ietf:params:scim:api:messages:2.0:ListResponse"],
      totalResults: listGroups().length,
      Resources: listGroups().map(groupResource),
    },
    { headers: { "content-type": SCIM_JSON } },
  );
}

export async function POST(req: NextRequest) {
  const gate = enforceRateLimit(req, "general", RATE_LIMITS.general, "scim");
  if (!gate.ok) return gate.response ?? scimError(429, "Too many requests");
  if (!authorizeScim(req.headers.get("authorization"))) return scimError(401, "Unauthorized");
  let body: {
    displayName?: string;
    members?: { value?: string }[];
    roles?: string[];
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return scimError(400, "Request body must be valid JSON");
  }
  if (!body.displayName) return scimError(400, "displayName is required");
  try {
    const group = createGroup({
      displayName: body.displayName,
      members: (body.members ?? []).map((m) => m.value).filter((v): v is string => Boolean(v)),
      roles: body.roles,
    });
    scimAudit("group.create", group.id);
    return NextResponse.json(groupResource(group), {
      status: 201,
      headers: { "content-type": SCIM_JSON },
    });
  } catch (err) {
    return scimError(400, err instanceof Error ? err.message : "create failed");
  }
}
