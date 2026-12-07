/**
 * The public door (directive §5, §10 and the public-readiness pass).
 *
 * ASTROLABE used to open straight into a synthetic session: the page asked
 * the server for one on mount, so a visitor was already an employee before
 * they had decided to be. The door now exists, and these tests pin the
 * properties that make it safe to publish:
 *
 *   - the entry endpoint says what the deployment offers and nothing else;
 *   - it never carries a secret;
 *   - a browser with no session is told so, without a 401 in the console;
 *   - the demo entry points disappear — and refuse — the moment the
 *     deployment turns the demo off.
 */
import { describe, expect, test, afterEach } from "bun:test";
import { NextRequest } from "next/server";

const BASE = "http://localhost:3100";

function get(path: string): NextRequest {
  return new NextRequest(`${BASE}${path}`, { headers: {} });
}

function post(path: string, body: unknown): NextRequest {
  return new NextRequest(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const originalDemoMode = process.env.ASTROLABE_DEMO_MODE;

afterEach(() => {
  if (originalDemoMode === undefined) delete process.env.ASTROLABE_DEMO_MODE;
  else process.env.ASTROLABE_DEMO_MODE = originalDemoMode;
});

describe("the entry endpoint", () => {
  test("it says what this deployment offers", async () => {
    process.env.ASTROLABE_DEMO_MODE = "on";
    const route = await import("../../src/app/api/v1/auth/entry/route");
    const res = await route.GET(get("/api/v1/auth/entry"));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data: {
        demoMode: boolean;
        signedIn: boolean;
        session: unknown;
        sso: { enabled: boolean; provider: string | null; startUrl: string | null };
        personas: { id: string; name: string }[];
        consoles: { id: string }[];
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data.demoMode).toBe(true);
    // An anonymous browser is told it is anonymous — not handed a 401.
    expect(body.data.signedIn).toBe(false);
    expect(body.data.session).toBeNull();
    expect(body.data.personas.length).toBeGreaterThan(0);
    expect(body.data.consoles.length).toBeGreaterThan(0);
  });

  test("it never carries a secret", async () => {
    process.env.ASTROLABE_DEMO_MODE = "on";
    const route = await import("../../src/app/api/v1/auth/entry/route");
    const res = await route.GET(get("/api/v1/auth/entry"));
    const raw = JSON.stringify(await res.json());
    for (const forbidden of ["secret", "token", "password", "certPem", "privateKey", "issuer"]) {
      expect(raw.toLowerCase()).not.toContain(forbidden.toLowerCase());
    }
  });

  test("it reports a live session to the browser that holds one", async () => {
    process.env.ASTROLABE_DEMO_MODE = "on";
    const { newSession, signSession } = await import("../../src/lib/privacy/access");
    const session = newSession({
      sub: "E-1042",
      role: "employee",
      name: "Maria",
      scope: ["E-1042"],
    });
    const req = new NextRequest(`${BASE}/api/v1/auth/entry`, {
      headers: { cookie: `astrolabe_session=${await signSession(session)}` },
    });
    const route = await import("../../src/app/api/v1/auth/entry/route");
    const body = (await (await route.GET(req)).json()) as {
      data: { signedIn: boolean; session: { id: string; role: string } | null };
    };
    expect(body.data.signedIn).toBe(true);
    expect(body.data.session?.id).toBe("E-1042");
    expect(body.data.session?.role).toBe("employee");
  });
});

describe("the demo can be turned off", () => {
  test("the entry endpoint offers nothing synthetic", async () => {
    process.env.ASTROLABE_DEMO_MODE = "off";
    const route = await import("../../src/app/api/v1/auth/entry/route");
    const body = (await (await route.GET(get("/api/v1/auth/entry"))).json()) as {
      data: { demoMode: boolean; personas: unknown[]; consoles: unknown[] };
    };
    expect(body.data.demoMode).toBe(false);
    expect(body.data.personas).toHaveLength(0);
    expect(body.data.consoles).toHaveLength(0);
  });

  test("the demo consoles refuse to open", async () => {
    process.env.ASTROLABE_DEMO_MODE = "off";
    const route = await import("../../src/app/api/v1/auth/console/route");
    const res = await route.POST(post("/api/v1/auth/console", { console: "admin" }));
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toBeNull();
  });

  test("the synthetic sign-in refuses to mint a session", async () => {
    process.env.ASTROLABE_DEMO_MODE = "off";
    const route = await import("../../src/app/api/v1/auth/sign-in/route");
    const res = await route.POST(post("/api/v1/auth/sign-in", { employeeId: "E-1042" }));
    expect(res.status).toBe(403);
    expect(res.headers.get("set-cookie")).toBeNull();
  });
});

describe("the demo consoles", () => {
  test("the demo opens the operations console and issues a session", async () => {
    process.env.ASTROLABE_DEMO_MODE = "on";
    const route = await import("../../src/app/api/v1/auth/console/route");
    const res = await route.POST(post("/api/v1/auth/console", { console: "admin" }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { signedInAs: { role: string } } };
    expect(body.data.signedInAs.role).toBe("admin");
    const cookie = res.headers.get("set-cookie");
    expect(cookie).toContain("astrolabe_session=");
    // httpOnly: the browser must never read the session itself.
    expect(cookie).toContain("HttpOnly");
  });

  test("an unknown console is refused", async () => {
    process.env.ASTROLABE_DEMO_MODE = "on";
    const route = await import("../../src/app/api/v1/auth/console/route");
    const res = await route.POST(post("/api/v1/auth/console", { console: "root" }));
    expect(res.status).toBe(400);
  });
});
