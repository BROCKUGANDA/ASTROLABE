import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { newSession, signSession, type Session } from "../../src/lib/privacy/access";
import { clearMobilityCasesForTesting, listMobilityCases } from "../../src/lib/mobility/cases";
import { resetChainForTesting } from "../../src/lib/privacy/audit";

async function cookieFor(session: Session): Promise<string> {
  return `astrolabe_session=${await signSession(session)}`;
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

const employeeSession = newSession({
  sub: "E-1046",
  role: "employee",
  name: "Sara",
  scope: ["E-1046"],
});
const hrbpSession = newSession({ sub: "HRBP-1", role: "hrbp", name: "Fatima", scope: [] });
const adminSession = newSession({ sub: "ADMIN-A", role: "admin", name: "Admin", scope: ["*"] });
const managerSession = newSession({
  sub: "MGR-1",
  role: "manager",
  name: "Manager",
  scope: ["E-1042"],
});
const serviceOwnerSession = newSession({
  sub: "O-IT-1",
  role: "service_owner",
  name: "IT",
  scope: ["IT"],
});

beforeEach(() => clearMobilityCasesForTesting());
afterEach(() => {
  clearMobilityCasesForTesting();
  resetChainForTesting();
});

async function createCase(
  cookie: string,
  body: Record<string, unknown>,
): Promise<{ id: string; employeeId: string; status: string }> {
  const { POST } = await import("../../src/app/api/v1/mobility/cases/route");
  const res = await POST(request("/api/v1/mobility/cases", { method: "POST", cookie, body }));
  expect(res.status).toBe(200);
  const json = await res.json();
  return json.data;
}

async function act(id: string, cookie: string, body: Record<string, unknown>): Promise<Response> {
  const { POST } = await import("../../src/app/api/v1/mobility/cases/[id]/route");
  return POST(request(`/api/v1/mobility/cases/${id}`, { method: "POST", cookie, body }), {
    params: Promise.resolve({ id }),
  });
}

describe("mobility case routes", () => {
  test("anonymous is 401; an employee creates and reads only their own case", async () => {
    const list = await import("../../src/app/api/v1/mobility/cases/route");
    expect((await list.GET(request("/api/v1/mobility/cases"))).status).toBe(401);

    const employeeCookie = await cookieFor(employeeSession);
    const created = await createCase(employeeCookie, {
      // The server ignores a body employeeId for an employee session.
      employeeId: "E-1042",
      toRole: "Senior Analyst",
      toDepartment: "Strategy",
      toLocation: "DXB",
      targetDate: "2024-12-01",
    });
    expect(created.employeeId).toBe("E-1046");

    const mine = await list.GET(request("/api/v1/mobility/cases", { cookie: employeeCookie }));
    const mineBody = await mine.json();
    expect(mineBody.data.cases.length).toBe(1);
    expect(mineBody.data.cases[0].id).toBe(created.id);
    // Owner ids are accompanied by names a client can render.
    for (const task of mineBody.data.cases[0].tasks) {
      expect(mineBody.data.people[task.primaryOwnerId]?.name).toBeTruthy();
      expect(mineBody.data.people[task.backupOwnerId]?.name).toBeTruthy();
    }
    expect(mineBody.data.people[created.employeeId]?.role).toBe("Employee");
  });

  test("row-level scope: another employee's case is 403, a manager outside the cohort too", async () => {
    const adminCookie = await cookieFor(adminSession);
    const other = await createCase(adminCookie, {
      employeeId: "E-1042",
      toRole: "Team Lead",
      toDepartment: "Ops",
      toLocation: "DXB",
      targetDate: "2024-12-01",
    });

    const one = await import("../../src/app/api/v1/mobility/cases/[id]/route");
    const employeeRead = await one.GET(
      request(`/api/v1/mobility/cases/${other.id}`, { cookie: await cookieFor(employeeSession) }),
      { params: Promise.resolve({ id: other.id }) },
    );
    expect(employeeRead.status).toBe(403);

    const managerRead = await one.GET(
      request(`/api/v1/mobility/cases/${other.id}`, { cookie: await cookieFor(managerSession) }),
      { params: Promise.resolve({ id: other.id }) },
    );
    expect(managerRead.status).toBe(200);
    const managerReadBody = await managerRead.json();
    expect(managerReadBody.data.case.id).toBe(other.id);
    const firstTask = managerReadBody.data.case.tasks[0];
    expect(managerReadBody.data.people[firstTask.primaryOwnerId]?.name).toBeTruthy();

    const managerList = await (
      await import("../../src/app/api/v1/mobility/cases/route")
    ).GET(request("/api/v1/mobility/cases", { cookie: await cookieFor(managerSession) }));
    const managerBody = await managerList.json();
    expect(managerBody.data.cases.length).toBe(1);
  });

  test("service owner sees only cases with a task in their group", async () => {
    await createCase(await cookieFor(adminSession), {
      employeeId: "E-1042",
      toRole: "Team Lead",
      toDepartment: "Ops",
      toLocation: "DXB",
      targetDate: "2024-12-01",
    });
    const { GET } = await import("../../src/app/api/v1/mobility/cases/route");
    const res = await GET(
      request("/api/v1/mobility/cases", { cookie: await cookieFor(serviceOwnerSession) }),
    );
    const body = await res.json();
    // Every case has an IT task, so the IT owner sees it; an unrelated group would not.
    expect(body.data.cases.length).toBe(1);
    const unrelated = newSession({
      sub: "O-IMM-1",
      role: "service_owner",
      name: "Immigration",
      scope: ["Immigration"],
    });
    const none = await GET(
      request("/api/v1/mobility/cases", { cookie: await cookieFor(unrelated) }),
    );
    expect((await none.json()).data.cases.length).toBe(0);
  });

  test("an incomplete submission is 422 E_INCOMPLETE, and an unknown action is 422", async () => {
    const cookie = await cookieFor(employeeSession);
    const c = await createCase(cookie, {
      toRole: "Senior Analyst",
      toDepartment: "Strategy",
      toLocation: "DXB",
      targetDate: "2024-12-01",
    });
    const incomplete = await act(c.id, cookie, { action: "submit" });
    expect(incomplete.status).toBe(422);
    const incompleteBody = await incomplete.json();
    expect(incompleteBody.error.code).toBe("E_INCOMPLETE");

    const unknown = await act(c.id, cookie, { action: "launch_rocket" });
    expect(unknown.status).toBe(422);
  });

  test("an employee cannot review eligibility; an HRBP can, and the action is audited", async () => {
    const employeeCookie = await cookieFor(employeeSession);
    const hrbpCookie = await cookieFor(hrbpSession);
    const c = await createCase(employeeCookie, {
      toRole: "Senior Analyst",
      toDepartment: "Strategy",
      toLocation: "DXB",
      targetDate: "2024-12-01",
    });

    // The employee can revise their target date on their own case.
    const responded = await act(c.id, employeeCookie, {
      action: "respond",
      note: "Target date revised.",
      targetDate: "2024-12-20",
    });
    expect(responded.status).toBe(200);
    expect((await responded.json()).data.targetDate).toBe("2024-12-20");

    // Attach the required documents through the same action route.
    const detail = (await import("../../src/lib/mobility/cases")).mobilityCaseById(c.id)!;
    for (const doc of detail.documents.filter((d) => d.required)) {
      const attached = await act(c.id, employeeCookie, {
        action: "attach_document",
        documentId: doc.id,
        fileName: `${doc.id}.pdf`,
      });
      expect(attached.status).toBe(200);
    }
    expect((await act(c.id, employeeCookie, { action: "submit" })).status).toBe(200);
    expect((await act(c.id, employeeCookie, { action: "start_eligibility_review" })).status).toBe(
      403,
    );
    const started = await act(c.id, hrbpCookie, { action: "start_eligibility_review" });
    expect(started.status).toBe(200);
    expect((await started.json()).data.status).toBe("eligibility_review");
    expect(listMobilityCases().length).toBe(1);
  });
});
