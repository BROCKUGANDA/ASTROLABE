/**
 * ASTROLABE API — /api/v1/scim/v2/Users (SCIM 2.0)
 *
 * GET   list provisioned users.
 * POST  create (or re-activate) a user from the IdP.
 *
 * Authenticated by the IdP's bearer token, resolved through the secret
 * provider and compared in constant time. This is not a browser surface: no
 * cookie session is accepted, and no ASTROLABE role is inferred from the
 * request body. See src/lib/auth/scim.ts.
 */
import { NextRequest, NextResponse } from "next/server";
import { authorizeScim, createUser, listUsers, scimAudit, userResource } from "@/lib/auth/scim";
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
      totalResults: listUsers().length,
      Resources: listUsers().map(userResource),
    },
    { headers: { "content-type": SCIM_JSON } },
  );
}

export async function POST(req: NextRequest) {
  const gate = enforceRateLimit(req, "general", RATE_LIMITS.general, "scim");
  if (!gate.ok) return gate.response ?? scimError(429, "Too many requests");
  if (!authorizeScim(req.headers.get("authorization"))) return scimError(401, "Unauthorized");
  let body: {
    userName?: string;
    displayName?: string;
    externalId?: string | null;
    active?: boolean;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return scimError(400, "Request body must be valid JSON");
  }
  if (!body.userName) return scimError(400, "userName is required");
  try {
    const user = createUser({
      userName: body.userName,
      displayName: body.displayName,
      externalId: body.externalId,
      active: body.active,
    });
    scimAudit("user.create", user.id);
    return NextResponse.json(userResource(user), {
      status: 201,
      headers: { "content-type": SCIM_JSON },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : "create failed";
    return scimError(message === "user_already_exists" ? 409 : 400, message);
  }
}
