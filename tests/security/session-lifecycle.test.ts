/**
 * Session lifecycle (directive §5 — session expiration and revocation).
 *
 * "Sign out" has to mean something precise, because a platform that holds
 * someone's journey record has to be able to let them walk away:
 *
 *   - "sign out everywhere" invalidates every session this identity holds,
 *     in every browser, including the ones still open on a desk;
 *   - "sign out on this device" ends only the session in this browser and
 *     leaves the person's other devices alone;
 *   - the browser never holds the session itself — the cookie is httpOnly and
 *     the client keeps no record of it between visits.
 */
import { describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { newSession, signSession } from "../../src/lib/privacy/access";
import { readSession } from "../../src/lib/privacy/guard";

const BASE = "http://localhost:3100";

function post(path: string, body?: unknown, cookie?: string): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`${BASE}${path}`, {
    method: "POST",
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

describe("signing out", () => {
  test("signing out everywhere invalidates the session in every browser", async () => {
    const session = newSession({
      sub: "E-1042",
      role: "employee",
      name: "Maria Santos",
      scope: ["E-1042"],
    });
    const cookie = `astrolabe_session=${await signSession(session)}`;
    const route = await import("../../src/app/api/v1/auth/session/route");

    const res = await route.POST(post("/api/v1/auth/session", { scope: "all" }, cookie));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { signedOut: boolean; scope: string } };
    expect(body.data.signedOut).toBe(true);
    expect(body.data.scope).toBe("all");
    // The cookie is cleared…
    expect(res.headers.get("set-cookie")).toContain("astrolabe_session=");
    expect(res.headers.get("set-cookie")).toContain("Max-Age=0");
    // …and the session it referred to no longer authenticates, in this
    // browser or any other.
    const still = await readSession(
      new NextRequest(`${BASE}/api/v1/auth/session`, { headers: { cookie } }),
    );
    expect(still).toBeNull();
  });

  test("signing out of this device leaves the other browsers alone", async () => {
    const session = newSession({
      sub: "E-1046",
      role: "employee",
      name: "Sara Kovač",
      scope: ["E-1046"],
    });
    const cookie = `astrolabe_session=${await signSession(session)}`;
    const route = await import("../../src/app/api/v1/auth/session/route");

    const res = await route.POST(post("/api/v1/auth/session", { scope: "this-device" }, cookie));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { scope: string } };
    expect(body.data.scope).toBe("this-device");
    // The other browser is still signed in: the same session cookie still
    // authenticates.
    const still = await readSession(
      new NextRequest(`${BASE}/api/v1/auth/session`, { headers: { cookie } }),
    );
    expect(still).not.toBeNull();
    expect(still?.sub).toBe("E-1046");
  });

  test("a body that says nothing signs out everywhere — the safe default", async () => {
    const session = newSession({
      sub: "E-1043",
      role: "employee",
      name: "Daniel Okonkwo",
      scope: ["E-1043"],
    });
    const cookie = `astrolabe_session=${await signSession(session)}`;
    const route = await import("../../src/app/api/v1/auth/session/route");
    const res = await route.POST(post("/api/v1/auth/session", undefined, cookie));
    const body = (await res.json()) as { data: { scope: string } };
    expect(body.data.scope).toBe("all");
    const still = await readSession(
      new NextRequest(`${BASE}/api/v1/auth/session`, { headers: { cookie } }),
    );
    expect(still).toBeNull();
  });

  test("signing out without a session is not an error", async () => {
    const route = await import("../../src/app/api/v1/auth/session/route");
    const res = await route.POST(post("/api/v1/auth/session", { scope: "all" }));
    expect(res.status).toBe(200);
  });
});

describe("the client keeps no session of its own", () => {
  test("the session is server state and is not persisted to local storage", async () => {
    const { readFileSync } = await import("node:fs");
    const store = readFileSync("src/lib/store/app-store.ts", "utf8");
    // The store may remember the view a person liked. It may not remember
    // that they were signed in.
    const partialise = store.slice(store.indexOf("partialize"));
    expect(partialise).not.toContain("session:");
    expect(partialise).not.toContain("sessionStatus");
  });

  test("the session cookie is httpOnly", async () => {
    const { readFileSync } = await import("node:fs");
    const route = readFileSync("src/app/api/v1/auth/session/route.ts", "utf8");
    expect(route).toContain("httpOnly: true");
    expect(route).toContain("sameSite");
  });
});
