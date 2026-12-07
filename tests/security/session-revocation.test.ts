/**
 * Sign-out has to order two events against each other: the sessions it kills
 * and the session the person mints when they come straight back.
 *
 * The first version of the revocation store marked whole seconds, so a person
 * who signed out and then signed back in — within the same second or the next
 * one — was refused their new session and told they were not signed in. The
 * same rule made the test suite order-dependent: any file that signed in for
 * a subject after another file had signed that subject out failed, and which
 * file ran first was up to the runner.
 *
 * The boundary is now the sign-out instant in milliseconds, so:
 *   - a session minted before the sign-out is refused;
 *   - a session minted after it is honoured, however quickly it follows.
 */
import { describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { newSession, signSession } from "../../src/lib/privacy/access";
import { readSession } from "../../src/lib/privacy/guard";

const BASE = "http://localhost:3100";

function request(path: string, cookie?: string, method = "GET"): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`${BASE}${path}`, { method, headers });
}

async function cookieFor(sub: string, now?: number): Promise<string> {
  const session = newSession({
    sub,
    role: "employee",
    name: "Maria Santos",
    scope: [sub],
    ...(now === undefined ? {} : { now }),
  });
  return `astrolabe_session=${await signSession(session)}`;
}

async function accepted(cookie: string): Promise<boolean> {
  const session = await readSession(request("/api/v1/journey/me", cookie));
  return Boolean(session);
}

describe("sign-out boundary", () => {
  test("the session that signed out stops authenticating", async () => {
    const cookie = await cookieFor("E-1042");
    const route = await import("../../src/app/api/v1/auth/session/route");
    const res = await route.POST(request("/api/v1/auth/session", cookie, "POST"));
    expect(res.status).toBe(200);
    expect(await accepted(cookie)).toBe(false);
  });

  test("signing straight back in after a sign-out is honoured", async () => {
    const first = await cookieFor("E-1043");
    const route = await import("../../src/app/api/v1/auth/session/route");
    await route.POST(request("/api/v1/auth/session", first, "POST"));

    // No pause, no clock manipulation: the next sign-in happens immediately.
    const second = await cookieFor("E-1043");
    expect(await accepted(second)).toBe(true);
  });

  test("a session minted before the sign-out is refused, one minted after is not", async () => {
    const before = await cookieFor("E-1044", Date.now() - 5_000);
    const route = await import("../../src/app/api/v1/auth/session/route");
    await route.POST(request("/api/v1/auth/session", before, "POST"));

    expect(await accepted(before)).toBe(false);
    expect(await accepted(await cookieFor("E-1044"))).toBe(true);
  });

  test("one subject's sign-out does not touch another subject", async () => {
    const other = await cookieFor("E-1045");
    const mine = await cookieFor("E-1046");
    const route = await import("../../src/app/api/v1/auth/session/route");
    await route.POST(request("/api/v1/auth/session", mine, "POST"));

    expect(await accepted(other)).toBe(true);
    expect(await accepted(mine)).toBe(false);
  });
});
