import { afterEach, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { consentRecords } from "../../src/lib/data/pack";
import { resetChainForTesting } from "../../src/lib/privacy/audit";
import { newSession, signSession, type Session } from "../../src/lib/privacy/access";
import { RATE_LIMITS } from "../../src/lib/rate-limit";

const BASE = "http://localhost:3100";

async function cookieFor(session: Session): Promise<string> {
  return `astrolabe_session=${await signSession(session)}`;
}

function post(path: string, body: unknown, cookie: string): NextRequest {
  return new NextRequest(`${BASE}${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", cookie },
    body: JSON.stringify(body),
  });
}

const employee = (id: string) =>
  newSession({ sub: id, role: "employee", name: `Employee ${id}`, scope: [id] });

afterEach(() => {
  resetChainForTesting();
});

describe("write-endpoint rate limits", () => {
  test("request creation is capped per session, not per body field", async () => {
    const { POST } = await import("../../src/app/api/v1/requests/route");
    // A subject unique to this file: the bucket map is process-wide, so the
    // test must not spend a real employee's budget for other test files.
    const cookie = await cookieFor(
      newSession({
        sub: "RL-TEST-REQ",
        role: "employee",
        name: "Limiter test",
        scope: ["RL-TEST-REQ"],
      }),
    );
    let last = 0;
    // An invalid type never mutates state, but the limiter runs before the
    // type check, so it still proves the budget is consumed.
    for (let i = 0; i < RATE_LIMITS.requests.limit + 1; i++) {
      const res = await POST(
        post("/api/v1/requests", { employeeId: "E-1042", type: "nope" }, cookie),
      );
      last = res.status;
      if (i < RATE_LIMITS.requests.limit) expect(res.status).toBe(422);
    }
    expect(last).toBe(429);
  });

  test("pulse submissions are capped and answer with Retry-After", async () => {
    const { POST } = await import("../../src/app/api/v1/pulse/route");
    const cookie = await cookieFor(employee("E-1047"));
    let last: Response | null = null;
    for (let i = 0; i < RATE_LIMITS.pulse.limit + 1; i++) {
      const res = await POST(
        post("/api/v1/pulse", { employeeId: "E-1047", score: 3, consentId: "c" }, cookie),
      );
      last = res;
      if (i < RATE_LIMITS.pulse.limit) expect(res.status).toBe(422);
    }
    expect(last?.status).toBe(429);
    expect(last?.headers.get("Retry-After")).toBeTruthy();
    expect(last?.headers.get("X-RateLimit-Remaining")).toBe("0");
  });

  test("consent changes are capped per employee", async () => {
    const { POST } = await import("../../src/app/api/v1/consent/route");
    const cookie = await cookieFor(employee("E-1046"));
    const before = consentRecords.length;
    try {
      for (let i = 0; i < RATE_LIMITS.consent.limit; i++) {
        const res = await POST(
          post(
            "/api/v1/consent",
            { employeeId: "E-1046", purpose: "pulse_capture", granted: true, version: "v1" },
            cookie,
          ),
        );
        expect(res.status).toBe(200);
      }
      const blocked = await POST(
        post(
          "/api/v1/consent",
          { employeeId: "E-1046", purpose: "pulse_capture", granted: true, version: "v1" },
          cookie,
        ),
      );
      expect(blocked.status).toBe(429);
    } finally {
      while (consentRecords.length > before) consentRecords.pop();
    }
  });

  test("escalations are capped per session", async () => {
    const { POST } = await import("../../src/app/api/v1/escalations/route");
    const hrbp = newSession({
      sub: "HRBP-2",
      role: "hrbp",
      name: "Second HRBP",
      scope: ["E-1043"],
    });
    const cookie = await cookieFor(hrbp);
    let last = 0;
    for (let i = 0; i < RATE_LIMITS.escalations.limit + 1; i++) {
      const res = await POST(post("/api/v1/escalations", {}, cookie));
      last = res.status;
      if (i < RATE_LIMITS.escalations.limit) expect(res.status).toBe(422);
    }
    expect(last).toBe(429);
  });

  test("the whole API surface has a general per-IP ceiling", async () => {
    // The edge gate lives in `src/proxy.ts` (Next 16 renamed the middleware
    // convention); the ceiling is enforced there, once, for every API route.
    const { proxy } = await import("../../src/proxy");
    let last: Response | null = null;
    for (let i = 0; i < RATE_LIMITS.general.limit + 1; i++) {
      last = proxy(
        new NextRequest(`${BASE}/api/healthz`, { headers: { "x-real-ip": "203.0.113.9" } }),
      );
    }
    expect(last?.status).toBe(429);
    expect(last?.headers.get("Retry-After")).toBeTruthy();
    expect(last?.headers.get("Content-Security-Policy")).toBeTruthy();
  });
});
