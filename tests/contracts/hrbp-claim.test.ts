/**
 * The HRBP claim (and the honest handover).
 *
 * The HRBP queue used to toast "Case claimed by Fatima — employee notified"
 * and change nothing: no claim was recorded, no message was delivered, and
 * the card looked the same afterwards. These tests pin the replacement:
 *
 *   - a claim is refused to an anonymous caller and to a caller without a
 *     declared purpose (it is a pulse-derived surface);
 *   - a claim outside the HRBP's own portfolio is refused;
 *   - a claim is written to the audit chain and reports what it did with the
 *     notification — delivered, or held back by policy, named.
 */
import { describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { newSession, signSession, type Session } from "../../src/lib/privacy/access";
import { readAuditChain } from "../../src/lib/privacy/audit";
import { clearNotificationsForTesting, getNotifications } from "../../src/lib/notifications/store";

const BASE = "http://localhost:3100";

async function cookieFor(session: Session): Promise<string> {
  return `astrolabe_session=${await signSession(session)}`;
}

function post(path: string, body: unknown, cookie?: string, purpose?: string): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  if (cookie) headers.set("cookie", cookie);
  if (purpose) headers.set("x-purpose", purpose);
  return new NextRequest(`${BASE}${path}`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

const hrbpSession = (scope: string[] = ["E-1042"]) =>
  newSession({ sub: "HRBP-1", role: "hrbp", name: "Fatima Al-Mansouri", scope });

describe("claiming a case from the HRBP queue", () => {
  test("an anonymous caller is refused", async () => {
    const route = await import("../../src/app/api/v1/hrbp/queue/claim/route");
    const res = await route.POST(post("/api/v1/hrbp/queue/claim", { employeeId: "E-1042" }));
    expect(res.status).toBe(401);
  });

  test("a claim without a declared purpose is refused", async () => {
    const route = await import("../../src/app/api/v1/hrbp/queue/claim/route");
    const cookie = await cookieFor(hrbpSession());
    const res = await route.POST(
      post("/api/v1/hrbp/queue/claim", { employeeId: "E-1042" }, cookie),
    );
    expect(res.status).toBe(403);
  });

  test("a case outside the HRBP's portfolio is refused", async () => {
    const route = await import("../../src/app/api/v1/hrbp/queue/claim/route");
    const cookie = await cookieFor(hrbpSession(["E-1042"]));
    const res = await route.POST(
      post("/api/v1/hrbp/queue/claim", { employeeId: "E-1044" }, cookie, "early_warning"),
    );
    expect(res.status).toBe(403);
  });

  test("a claim is recorded in the audit chain and reports what it did", async () => {
    clearNotificationsForTesting();
    const route = await import("../../src/app/api/v1/hrbp/queue/claim/route");
    const cookie = await cookieFor(hrbpSession());
    const res = await route.POST(
      post("/api/v1/hrbp/queue/claim", { employeeId: "E-1042" }, cookie, "early_warning"),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data?: {
        employeeId: string;
        claimedBy: string;
        durable: string[];
        sessionOnly: string[];
        notification: { status: string; reasons: string[]; id: string | null };
      };
    };
    expect(body.ok).toBe(true);
    expect(body.data?.employeeId).toBe("E-1042");
    expect(body.data?.claimedBy).toBe("HRBP-1");
    // The claim is durable; only the badge on the card is per-session.
    expect(body.data?.durable).toContain("audit_chain");
    expect(body.data?.sessionOnly).toContain("queue_badge");
    // The notification outcome is reported, never assumed.
    expect(["delivered", "suppressed", "kill_switch"]).toContain(
      body.data?.notification.status as string,
    );

    const claimed = readAuditChain().filter((r) => r.action === "hrbp.queue.claim");
    expect(claimed.length).toBe(1);
    expect(claimed[0]?.subject).toBe("E-1042");

    // If the policy delivered it, the message is in the employee's inbox.
    if (body.data?.notification.status === "delivered") {
      const notificationId = body.data.notification.id;
      expect(notificationId).not.toBeNull();
      expect(
        getNotifications("E-1042").some((n) => n.id === (notificationId as string)),
      ).toBe(true);
    }
  });

  test("an unknown case is a 404, not a silent success", async () => {
    const route = await import("../../src/app/api/v1/hrbp/queue/claim/route");
    const cookie = await cookieFor(hrbpSession());
    const res = await route.POST(
      post("/api/v1/hrbp/queue/claim", { employeeId: "E-NOPE" }, cookie, "early_warning"),
    );
    expect(res.status).toBe(404);
  });
});
