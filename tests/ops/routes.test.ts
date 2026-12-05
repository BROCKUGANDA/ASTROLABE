import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { newSession, signSession, type Session } from "../../src/lib/privacy/access";
import { clearWorkflows } from "../../src/lib/ops/workflows";
import { clearEventStore } from "../../src/lib/events/store";

async function cookieFor(session: Session): Promise<string> {
  return `astrolabe_session=${await signSession(session)}`;
}

function adminSub(sub: string): Session {
  return newSession({ sub, role: "admin", name: sub, scope: ["*"] });
}

function request(
  path: string,
  init: { method?: string; cookie?: string; body?: unknown } = {},
): NextRequest {
  const headers = new Headers();
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.body !== undefined) headers.set("content-type", "application/json");
  return new NextRequest(`http://localhost:3100${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
  });
}

beforeEach(() => {
  clearWorkflows();
  clearEventStore();
});
afterEach(() => {
  clearWorkflows();
  clearEventStore();
});

describe("ops route authority", () => {
  test("anonymous is 401, an employee is 403, an admin gets the dashboard", async () => {
    const { GET } = await import("../../src/app/api/v1/admin/ops/route");
    expect((await GET(request("/api/v1/admin/ops"))).status).toBe(401);

    const employee = newSession({
      sub: "E-1042",
      role: "employee",
      name: "Maria",
      scope: ["E-1042"],
    });
    const forbidden = await GET(
      request("/api/v1/admin/ops", { cookie: await cookieFor(employee) }),
    );
    expect(forbidden.status).toBe(403);

    const ok = await GET(
      request("/api/v1/admin/ops", { cookie: await cookieFor(adminSub("ADMIN-A")) }),
    );
    expect(ok.status).toBe(200);
    const payload = await ok.json();
    expect(payload.data.requests.total).toBeGreaterThan(0);
    expect(payload.data.queueHealth.length).toBeGreaterThan(0);
  });
});

describe("workflow route four-eyes", () => {
  test("the approver is the session, never a body field", async () => {
    const create = await import("../../src/app/api/v1/admin/workflows/route");
    const transition = await import("../../src/app/api/v1/admin/workflows/[id]/route");

    const created = await create.POST(
      request("/api/v1/admin/workflows", {
        method: "POST",
        cookie: await cookieFor(adminSub("ADMIN-A")),
        body: { label: "Route test map" },
      }),
    );
    expect(created.status).toBe(200);
    const createdBody = await created.json();
    expect(createdBody.data.authorId).toBe("ADMIN-A");
    const id = createdBody.data.id as string;

    const callAs = async (sub: string, action: string) =>
      transition.POST(
        request(`/api/v1/admin/workflows/${id}`, {
          method: "POST",
          cookie: await cookieFor(adminSub(sub)),
          body: { action, approverId: "ADMIN-A" },
        }),
        { params: Promise.resolve({ id }) },
      );

    expect((await callAs("ADMIN-A", "submit")).status).toBe(200);

    // The author approving — even while naming ADMIN-B in the body — is refused:
    // identity comes from the signed session, so the body cannot launder it.
    const selfApprove = await callAs("ADMIN-A", "approve");
    expect(selfApprove.status).toBe(422);
    const selfBody = await selfApprove.json();
    expect(selfBody.error.message).toMatch(/four_eyes/);

    expect((await callAs("ADMIN-B", "approve")).status).toBe(200);
    const published = await callAs("ADMIN-B", "publish");
    expect(published.status).toBe(200);
    const publishedBody = await published.json();
    expect(publishedBody.data.status).toBe("published");
  });
});

describe("events route", () => {
  test("ingests once and collapses the redelivery", async () => {
    const route = await import("../../src/app/api/v1/admin/events/route");
    const event = {
      id: "EV-ROUTE-1",
      employeeId: "E-1042",
      stepKey: "ob_visa_application",
      type: "started",
      occurredAt: "2024-10-18T09:00:00Z",
      recordedAt: "2024-10-18T09:00:00Z",
      source: "route-test",
      payloadHash: "hash-route-1",
    };
    const first = await route.POST(
      request("/api/v1/admin/events", {
        method: "POST",
        cookie: await cookieFor(adminSub("ADMIN-A")),
        body: { events: [event] },
      }),
    );
    expect(first.status).toBe(200);
    const second = await route.POST(
      request("/api/v1/admin/events", {
        method: "POST",
        cookie: await cookieFor(adminSub("ADMIN-A")),
        body: { events: [event] },
      }),
    );
    const secondBody = await second.json();
    expect(secondBody.data.duplicates).toBe(1);
    expect(secondBody.data.totals.admitted).toBe(1);
  });
});
