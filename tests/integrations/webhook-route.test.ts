/**
 * The machine front door.
 *
 * A webhook is authenticated by an HMAC over the raw body plus a fresh
 * timestamp. Two properties are load-bearing and easy to lose:
 *   - a suspended or revoked connector accepts nothing, however valid the
 *     signature (an operator's pause must hold);
 *   - the signing key is resolved through the secret seam, not read from
 *     the environment by the route itself.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { createHmac } from "node:crypto";
import { resumeConnector, suspendConnector } from "@/lib/connectors/framework";
import { clearEventStore, admittedEvents } from "@/lib/events/store";

const SECRET = "test-webhook-secret";
const CONNECTOR = "hris-primary";

beforeEach(() => {
  clearEventStore();
  process.env.ASTROLABE_WEBHOOK_SECRET_HRIS_PRIMARY = SECRET;
  resumeConnector(CONNECTOR);
});

afterEach(() => {
  delete process.env.ASTROLABE_WEBHOOK_SECRET_HRIS_PRIMARY;
  resumeConnector(CONNECTOR);
  clearEventStore();
});

function signedRequest(body: string, secret = SECRET): NextRequest {
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature =
    "sha256=" + createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex");
  return new NextRequest(`http://localhost:3100/api/v1/integrations/${CONNECTOR}/webhook`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      "x-astrolabe-signature": signature,
      "x-astrolabe-timestamp": timestamp,
    },
    body,
  });
}

async function post(req: NextRequest) {
  const route = await import("../../src/app/api/v1/integrations/[connector]/webhook/route");
  const res = await route.POST(req, { params: Promise.resolve({ connector: CONNECTOR }) });
  return { status: res.status, body: await res.json() };
}

describe("the webhook front door", () => {
  test("a valid signature passes the gate (and reaches body validation)", async () => {
    const res = await post(signedRequest("not json"));
    // 400 E_BAD_BODY proves signature + timestamp + rate gate were passed.
    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe("E_BAD_BODY");
  });

  test("a bad signature is refused and ingests nothing", async () => {
    const res = await post(signedRequest("{}", "wrong-secret"));
    expect(res.status).toBe(401);
    expect(admittedEvents()).toEqual([]);
  });

  test("a suspended connector refuses even a valid signature", async () => {
    suspendConnector(CONNECTOR);
    const res = await post(signedRequest("{}"));
    expect(res.status).toBe(403);
    expect(admittedEvents()).toEqual([]);
  });
});
