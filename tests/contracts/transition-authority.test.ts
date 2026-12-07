import { describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { newSession, signSession, type Session } from "../../src/lib/privacy/access";
import { serviceRequests } from "../../src/lib/data/pack";

const route = await import("../../src/app/api/v1/requests/[id]/transition/route");

const BASE = "http://localhost:3100";

async function cookieFor(session: Session): Promise<string> {
  return `astrolabe_session=${await signSession(session)}`;
}

function transitionRequest(id: string, to: string, cookie?: string): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`${BASE}/api/v1/requests/${id}/transition`, {
    method: "POST",
    headers,
    body: JSON.stringify({ to, idempotencyKey: `auth-test-${id}-${to}` }),
  });
}

describe("request transition authority", () => {
  test("an anonymous caller cannot mutate a request", async () => {
    const target = serviceRequests[0];
    const res = await route.POST(transitionRequest(target.id, "closed"), {
      params: Promise.resolve({ id: target.id }),
    });
    expect(res.status).toBe(401);
  });

  test("an employee cannot mutate someone else's request", async () => {
    const other = serviceRequests.find((r) => r.employeeId !== "E-1042");
    expect(other).toBeDefined();
    const session = newSession({
      sub: "E-1042",
      role: "employee",
      name: "Maria Santos",
      scope: ["E-1042"],
    });
    const res = await route.POST(
      transitionRequest(other!.id, "closed", await cookieFor(session)),
      { params: Promise.resolve({ id: other!.id }) },
    );
    expect(res.status).toBe(403);
  });

  test("an employee may act on their own request", async () => {
    const own = serviceRequests.find((r) => r.employeeId === "E-1042");
    expect(own).toBeDefined();
    const session = newSession({
      sub: "E-1042",
      role: "employee",
      name: "Maria Santos",
      scope: ["E-1042"],
    });
    const res = await route.POST(
      transitionRequest(own!.id, "closed", await cookieFor(session)),
      { params: Promise.resolve({ id: own!.id }) },
    );
    expect([401, 403]).not.toContain(res.status);
  });

  test("a service role with requests.transition passes the authority gate", async () => {
    const target = serviceRequests[0];
    const session = newSession({
      sub: "O-IT-1",
      role: "service_owner",
      name: "Ahmed Al-Rashid",
      scope: ["IT"],
    });
    const res = await route.POST(
      transitionRequest(target.id, "closed", await cookieFor(session)),
      { params: Promise.resolve({ id: target.id }) },
    );
    expect([401, 403]).not.toContain(res.status);
  });
});
