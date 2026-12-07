/**
 * The employee is actually told.
 *
 * The service owner's console used to toast "Employee notified: we need one
 * more detail" and "Employee notified: your request is resolved" — while the
 * transition route changed nothing but the request status. The employee was
 * never told anything.
 *
 * Now the transition route puts the message through the real notification
 * store, so the delivery policy applies (consent, quiet hours, leave, the
 * kill switch, the digest), and the response reports what actually happened.
 * These tests pin that: the response always names an outcome, and when the
 * outcome is "delivered" the message is in the employee's inbox.
 */
import { describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { newSession, signSession, type Session } from "../../src/lib/privacy/access";
import { serviceRequests } from "../../src/lib/data/pack";
import {
  clearNotificationsForTesting,
  getNotifications,
} from "../../src/lib/notifications/store";

const route = await import("../../src/app/api/v1/requests/[id]/transition/route");

const BASE = "http://localhost:3100";

async function cookieFor(session: Session): Promise<string> {
  return `astrolabe_session=${await signSession(session)}`;
}

function transition(
  id: string,
  body: Record<string, unknown>,
  cookie?: string,
): NextRequest {
  const headers = new Headers({ "content-type": "application/json" });
  if (cookie) headers.set("cookie", cookie);
  return new NextRequest(`${BASE}/api/v1/requests/${id}/transition`, {
    method: "POST",
    headers,
    body: JSON.stringify({ idempotencyKey: `notify-test-${id}-${Date.now()}`, ...body }),
  });
}

const owner = () =>
  newSession({ sub: "O-IT-1", role: "service_owner", name: "Ahmed Al-Rashid", scope: ["IT"] });

/** A request that is mid-flight, so a return or a resolve is a legal move. */
function liveRequest() {
  const request = serviceRequests.find(
    (r) => r.status === "submitted" || r.status === "acknowledged" || r.status === "in_progress",
  );
  if (!request) throw new Error("pack has no live service request");
  return request;
}

describe("telling the employee about their request", () => {
  test("returning a request with a question notifies the employee", async () => {
    clearNotificationsForTesting();
    const request = liveRequest();
    const cookie = await cookieFor(owner());
    const res = await route.POST(
      transition(
        request.id,
        {
          to: "returned",
          returnQuestion: { question: "Which airport do you fly from?", returnedBy: "Ahmed" },
        },
        cookie,
      ),
      { params: Promise.resolve({ id: request.id }) },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      data?: {
        notification?: { status: string; reasons: string[]; id: string | null } | null;
      };
    };
    // The response always names an outcome — never an assumed notification.
    expect(body.data?.notification).not.toBeNull();
    const status = body.data?.notification?.status as string;
    expect(["delivered", "suppressed", "kill_switch"]).toContain(status);
    if (status === "delivered") {
      const id = body.data?.notification?.id as string;
      expect(getNotifications(request.employeeId).some((n) => n.id === id)).toBe(true);
    }
  });

  test("resolving a request notifies the employee", async () => {
    clearNotificationsForTesting();
    const request = liveRequest();
    const cookie = await cookieFor(owner());
    const res = await route.POST(
      transition(request.id, { to: "resolved" }, cookie),
      { params: Promise.resolve({ id: request.id }) },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data?: { notification?: { status: string; id: string | null } | null };
    };
    expect(body.data?.notification).not.toBeNull();
    if (body.data?.notification?.status === "delivered") {
      const id = body.data.notification.id as string;
      expect(getNotifications(request.employeeId).some((n) => n.id === id)).toBe(true);
    }
  });

  test("an internal move notifies nobody", async () => {
    clearNotificationsForTesting();
    const request = liveRequest();
    const cookie = await cookieFor(owner());
    const res = await route.POST(
      transition(request.id, { to: "acknowledged" }, cookie),
      { params: Promise.resolve({ id: request.id }) },
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data?: { notification?: { status: string } | null };
    };
    expect(body.data?.notification ?? null).toBeNull();
  });
});
