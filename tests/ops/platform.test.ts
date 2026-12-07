import { afterEach, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { newSession, signSession, type Session } from "../../src/lib/privacy/access";
import { resetChainForTesting } from "../../src/lib/privacy/audit";
import type { PlatformSnapshot } from "../../src/lib/ops/platform";

const originalSessionSecret = process.env.SESSION_SECRET;

async function cookieFor(session: Session): Promise<string> {
  return `astrolabe_session=${await signSession(session)}`;
}

function request(path: string, cookie?: string): NextRequest {
  const headers = new Headers();
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`http://localhost:3100${path}`, { headers });
}

afterEach(() => {
  resetChainForTesting();
  if (originalSessionSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = originalSessionSecret;
});

describe("platform administration route", () => {
  test("anonymous 401, employee 403, admin gets the platform snapshot", async () => {
    const { GET } = await import("../../src/app/api/v1/admin/platform/route");
    expect((await GET(request("/api/v1/admin/platform"))).status).toBe(401);

    const employee = newSession({
      sub: "E-1042",
      role: "employee",
      name: "Maria",
      scope: ["E-1042"],
    });
    expect((await GET(request("/api/v1/admin/platform", await cookieFor(employee)))).status).toBe(
      403,
    );

    const admin = newSession({ sub: "ADMIN-A", role: "admin", name: "Admin", scope: ["*"] });
    const response = await GET(request("/api/v1/admin/platform", await cookieFor(admin)));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { ok: boolean; data: PlatformSnapshot };
    expect(body.ok).toBe(true);
    const data = body.data;

    expect(data.release.name).toBe("ASTROLABE");
    expect(typeof data.release.version).toBe("string");
    expect(data.release.engineVersion).toMatch(/^engine-/);
    expect(data.environment.persistence).toBe("memory");
    expect(data.environment.asyncWorker).toBe(false);
    expect(["live", "frozen_demo"]).toContain(data.environment.clock);

    // The RBAC matrix is the real permission table, not a UI copy.
    expect(data.access.matrix["ops.dashboard"]).toContain("hrbp");
    expect(data.access.matrix["ops.dashboard"]).not.toContain("manager");
    expect(data.access.matrix["admin"]).toEqual(["admin", "judge"]);
    expect(data.access.resources).toContain("admin.execution");

    expect(typeof data.audit.rows).toBe("number");
    expect(typeof data.audit.chainValid).toBe("boolean");
    expect(["sqlite", "external", "none"]).toContain(data.database.kind);
    if (data.database.kind === "sqlite") {
      expect(data.database.file).not.toContain("/");
      expect(data.database.file).not.toContain("\\");
    }
  });

  test("secret values never leave the server, only their presence", async () => {
    process.env.SESSION_SECRET = "platform-test-secret-value";
    const { GET } = await import("../../src/app/api/v1/admin/platform/route");
    const admin = newSession({ sub: "ADMIN-A", role: "admin", name: "Admin", scope: ["*"] });
    const response = await GET(request("/api/v1/admin/platform", await cookieFor(admin)));
    const raw = await response.text();
    expect(raw).not.toContain("platform-test-secret-value");
    const data = (JSON.parse(raw) as { data: PlatformSnapshot }).data;
    expect(data.secretsConfigured.sessionSecret).toBe(true);
    expect(typeof data.secretsConfigured.adminToken).toBe("boolean");
  });
});
