/**
 * /api/v1/auth/session
 *   POST — sign out: clear the cookie, and (by default) revoke every session
 *          this identity holds. `{"scope":"this-device"}` ends only this
 *          browser's session.
 *   GET  — who the current session is, and what scope it carries.
 *   PUT  — re-authenticate, which consent changes and data exports require.
 *
 * The role and the data scope are decided here, on the server. The browser's
 * role picker only asks for one of these sessions; it cannot grant itself one.
 */

import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { SESSION_COOKIE, newSession, signSession } from "@/lib/privacy/access";
import { appendAudit } from "@/lib/privacy/audit";
import { isRevoked, revokeSessionsFor } from "@/lib/privacy/session-store";
import { issueInstant } from "@/lib/privacy/access";
import { readSession } from "@/lib/privacy/guard";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const session = await readSession(req);

  // The scope of the sign-out. "all" is the default because it is the safe
  // one: a person who signs out of a shared machine means it. "this-device"
  // is the explicit, narrower choice, and it is offered as such in the
  // session panel rather than guessed at.
  let scope: "this-device" | "all" = "all";
  try {
    const body = (await req.json()) as { scope?: string };
    if (body?.scope === "this-device" || body?.scope === "all") scope = body.scope;
  } catch {
    // No body, or not JSON: the default stands.
  }

  const response = success({ signedOut: true, scope });
  response.cookies.set(SESSION_COOKIE, "", {
    httpOnly: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
  if (session) {
    // The boundary is the sign-out instant itself, taken from the same issue
    // clock that minted the sessions: everything this identity holds that was
    // minted before now is refused, and the next sign-in — minted after now —
    // is honoured.
    if (scope === "all") revokeSessionsFor(session.sub, issueInstant());
    appendAudit({
      actor: session.sub,
      actorRole: session.role,
      action: scope === "all" ? "auth.sign_out" : "auth.sign_out.this_device",
      subject: session.sub,
      lawfulBasis: "contract_necessary",
      purpose: scope === "all" ? "revoked_all_sessions" : "revoked_this_session",
    });
  }
  return response;
}

export async function GET(req: NextRequest) {
  const session = await readSession(req);
  if (!session) {
    return error("E_AUTH", "No active session.", 401, {
      hint: "POST /api/v1/auth/sign-in.",
      retryable: true,
    });
  }
  return success({
    id: session.sub,
    role: session.role,
    name: session.name,
    scope: session.scope,
    expiresAt: new Date(session.expiresAt * 1000).toISOString(),
    reauthAt: new Date(session.reauthAt * 1000).toISOString(),
  });
}

export async function PUT(req: NextRequest) {
  const existing = await readSession(req);
  if (!existing) {
    return error("E_AUTH", "Sign in before re-authenticating.", 401, { retryable: true });
  }
  const refreshed = newSession({
    sub: existing.sub,
    role: existing.role,
    name: existing.name,
    scope: existing.scope,
  });
  const response = success({
    reauthenticatedAt: new Date(refreshed.reauthAt * 1000).toISOString(),
    role: refreshed.role,
  });
  response.cookies.set(SESSION_COOKIE, await signSession(refreshed), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 15 * 60,
  });
  appendAudit({
    actor: refreshed.sub,
    actorRole: refreshed.role,
    action: "auth.reauth",
    subject: refreshed.sub,
    lawfulBasis: "contract_necessary",
  });
  return response;
}
