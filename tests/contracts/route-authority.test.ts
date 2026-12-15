import { describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { employees } from "../../src/lib/data/pack";
import { newSession, signSession, type Session } from "../../src/lib/privacy/access";

const BASE = "http://localhost:3100";

async function cookieFor(session: Session): Promise<string> {
  return `astrolabe_session=${await signSession(session)}`;
}

const employeeSession = (id = "E-1042") =>
  newSession({ sub: id, role: "employee", name: `Employee ${id}`, scope: [id] });

function get(path: string, cookie?: string): NextRequest {
  const headers = new Headers();
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`${BASE}${path}`, { headers });
}

function post(path: string, body: unknown, cookie?: string): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`${BASE}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

describe("employee-facing route authority", () => {
  test("anonymous callers get 401 on every listed route", async () => {
    const ask = await import("../../src/app/api/v1/ask/route");
    const list = await import("../../src/app/api/v1/employees/route");
    const notifications = await import("../../src/app/api/v1/notifications/route");
    const search = await import("../../src/app/api/v1/search/route");
    const scenarios = await import("../../src/app/api/v1/scenarios/route");
    const policySearch = await import("../../src/app/api/v1/policies/search/route");
    const policyDoc = await import("../../src/app/api/v1/policies/[slug]/route");
    const requests = await import("../../src/app/api/v1/requests/route");

    expect(
      (await ask.POST(post("/api/v1/ask", { question: "Where is my kit?", employeeId: "E-1042" })))
        .status,
    ).toBe(401);
    expect((await list.GET(get("/api/v1/employees"))).status).toBe(401);
    expect((await notifications.GET(get("/api/v1/notifications?employeeId=E-1042"))).status).toBe(
      401,
    );
    expect((await search.GET(get("/api/v1/search?q=visa&employeeId=E-1042"))).status).toBe(401);
    expect((await requests.GET(get("/api/v1/requests?employeeId=E-1042"))).status).toBe(401);
    expect((await scenarios.GET(get("/api/v1/scenarios"))).status).toBe(401);
    expect((await policySearch.GET(get("/api/v1/policies/search?q=visa"))).status).toBe(401);
    expect(
      (
        await policyDoc.GET(get("/api/v1/policies/it-policy"), {
          params: Promise.resolve({ slug: "it-policy" }),
        })
      ).status,
    ).toBe(401);
  });

  test("an employee can read policy documents and their own inbox", async () => {
    const cookie = await cookieFor(employeeSession());
    const policySearch = await import("../../src/app/api/v1/policies/search/route");
    const policyDoc = await import("../../src/app/api/v1/policies/[slug]/route");
    const notifications = await import("../../src/app/api/v1/notifications/route");

    expect((await policySearch.GET(get("/api/v1/policies/search?q=visa", cookie))).status).toBe(
      200,
    );
    expect(
      (
        await policyDoc.GET(get("/api/v1/policies/it-policy", cookie), {
          params: Promise.resolve({ slug: "it-policy" }),
        })
      ).status,
    ).toBe(200);
    expect(
      (await notifications.GET(get("/api/v1/notifications?employeeId=E-1042", cookie))).status,
    ).toBe(200);
  });

  test("row-level scope holds for ask, search and notifications", async () => {
    const cookie = await cookieFor(employeeSession());
    const ask = await import("../../src/app/api/v1/ask/route");
    const search = await import("../../src/app/api/v1/search/route");
    const notifications = await import("../../src/app/api/v1/notifications/route");

    expect(
      (
        await ask.POST(
          post("/api/v1/ask", { question: "Where is my kit?", employeeId: "E-1043" }, cookie),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await ask.POST(
          post("/api/v1/ask", { question: "Where is my kit?", employeeId: "E-NOPE" }, cookie),
        )
      ).status,
    ).toBe(404);
    expect((await search.GET(get("/api/v1/search?q=visa&employeeId=E-1043", cookie))).status).toBe(
      403,
    );
    expect(
      (await notifications.GET(get("/api/v1/notifications?employeeId=E-1043", cookie))).status,
    ).toBe(403);
  });

  test("the request list is forced to the session subject for employees", async () => {
    const requests = await import("../../src/app/api/v1/requests/route");
    const cookie = await cookieFor(employeeSession());

    // Asking for someone else's tickets narrows to your own, never widens.
    const res = await requests.GET(get("/api/v1/requests?employeeId=E-1043", cookie));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { items: { employeeId: string }[] } };
    expect(body.data.items.length).toBeGreaterThan(0);
    expect(body.data.items.every((r) => r.employeeId === "E-1042")).toBe(true);

    // An employee without an explicit filter still sees only their own.
    const own = await requests.GET(get("/api/v1/requests", cookie));
    const ownBody = (await own.json()) as { data: { items: { employeeId: string }[] } };
    expect(ownBody.data.items.every((r) => r.employeeId === "E-1042")).toBe(true);
  });

  test("the employee list is filtered to the session's scope", async () => {
    const list = await import("../../src/app/api/v1/employees/route");
    const employeeRes = await list.GET(
      get("/api/v1/employees", await cookieFor(employeeSession())),
    );
    const employeeBody = (await employeeRes.json()) as { data: { items: { id: string }[] } };
    expect(employeeBody.data.items.map((i) => i.id)).toEqual(["E-1042"]);

    const admin = newSession({
      sub: "admin-console",
      role: "admin",
      name: "Admin",
      scope: employees.map((e) => e.id),
    });
    const adminRes = await list.GET(get("/api/v1/employees", await cookieFor(admin)));
    const adminBody = (await adminRes.json()) as { data: { items: { id: string }[] } };
    expect(adminBody.data.items.length).toBe(employees.length);
  });

  test("scenarios are judge-mode content, not employee content", async () => {
    const scenarios = await import("../../src/app/api/v1/scenarios/route");
    expect(
      (await scenarios.GET(get("/api/v1/scenarios", await cookieFor(employeeSession())))).status,
    ).toBe(403);
    const judge = newSession({
      sub: "judge-mode",
      role: "judge",
      name: "Judge",
      scope: employees.map((e) => e.id),
    });
    expect((await scenarios.GET(get("/api/v1/scenarios", await cookieFor(judge)))).status).toBe(
      200,
    );
  });

  test("notification actions are ownership-scoped", async () => {
    const action = await import("../../src/app/api/v1/notifications/action/route");
    const intruder = await cookieFor(employeeSession("E-1043"));
    const owner = await cookieFor(employeeSession("E-1042"));

    expect(
      (
        await action.POST(
          post("/api/v1/notifications/action", { id: "N-1042-01", action: "read" }, intruder),
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await action.POST(
          post("/api/v1/notifications/action", { id: "N-1042-01", action: "read" }, owner),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await action.POST(
          post(
            "/api/v1/notifications/action",
            { action: "preferences", employeeId: "E-1042", preferences: { digest: true } },
            intruder,
          ),
        )
      ).status,
    ).toBe(403);
  });

  test("ask answers in the employee's own context", async () => {
    const ask = await import("../../src/app/api/v1/ask/route");
    const res = await ask.POST(
      post(
        "/api/v1/ask",
        { question: "When is my flight booked?", employeeId: "E-1042", locale: "en" },
        await cookieFor(employeeSession()),
      ),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; data: { answer: { kind: string } } };
    expect(body.ok).toBe(true);
    expect(["answer", "abstain"]).toContain(body.data.answer.kind);
  });

  test("the assessment route is role-gated and row-scoped", async () => {
    const assessment = await import("../../src/app/api/v1/journey/[id]/assessment/route");
    const params = (id: string) => ({ params: Promise.resolve({ id }) });

    expect(
      (await assessment.GET(get("/api/v1/journey/E-1042/assessment"), params("E-1042"))).status,
    ).toBe(401);
    // Employees read their own journey through /journey/me, not the full trace.
    expect(
      (
        await assessment.GET(
          get("/api/v1/journey/E-1042/assessment", await cookieFor(employeeSession())),
          params("E-1042"),
        )
      ).status,
    ).toBe(403);

    const hrbp = newSession({
      sub: "HRBP-1",
      role: "hrbp",
      name: "Fatima Al-Mansouri",
      scope: ["E-1042"],
    });
    expect(
      (
        await assessment.GET(
          get("/api/v1/journey/E-1042/assessment", await cookieFor(hrbp)),
          params("E-1042"),
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await assessment.GET(
          get("/api/v1/journey/E-1043/assessment", await cookieFor(hrbp)),
          params("E-1043"),
        )
      ).status,
    ).toBe(403);
  });

  test("the return-question route requires a session", async () => {
    const returnQuestion = await import("../../src/app/api/v1/requests/[id]/return-question/route");
    const id = "SR-2024-091";
    expect(
      (
        await returnQuestion.GET(get(`/api/v1/requests/${id}/return-question`), {
          params: Promise.resolve({ id }),
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await returnQuestion.POST(
          post(`/api/v1/requests/${id}/return-question`, {
            question: "Which floor?",
            returnedBy: "O-IT-1",
          }),
          { params: Promise.resolve({ id }) },
        )
      ).status,
    ).toBe(401);
  });
});
