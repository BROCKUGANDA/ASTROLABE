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
    const cookie = await cookieFor(employee("E-1042"));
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
    const cookie = await cookieFor(employee("E-1043"));
    let last: Response | null = null;
    for (let i = 0; i < RATE_LIMITS.pulse.limit + 1; i++) {
      const res = await POST(
        post("/api/v1/pulse", { employeeId: "E-1043", score: 3, consentId: "c" }, cookie),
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
    const cookie = await cookieFor(employee("E-1044"));
    const before = consentRecords.length;
    try {
      for (let i = 0; i < RATE_LIMITS.consent.limit; i++) {
        const res = await POST(
          post(
            "/api/v1/consent",
            { employeeId: "E-1044", purpose: "pulse_capture", granted: true, version: "v1" },
            cookie,
          ),
        );
        expect(res.status).toBe(200);
      }
      const blocked = await POST(
        post(
          "/api/v1/consent",
          { employeeId: "E-1044", purpose: "pulse_capture", granted: true, version: "v1" },
          cookie,
        ),
      );
      expect(blocked.status).toBe(429);
    } finally {
      while (consentRecords.length > before) consentRecords.pop();
    }
  });
});
