import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  clearSubscriptionsForTesting,
  deliverEnvelope,
  listSubscriptions,
  matchingSubscriptions,
  publishSubscriptions,
  registerSubscription,
  revokeSubscription,
  signDelivery,
  subscriptionById,
  suspendSubscription,
} from "../../src/lib/integrations/subscriptions";
import {
  clearOutbox,
  createEnvelope,
  resetOutboxForTesting,
  type EventEnvelope,
} from "../../src/lib/integrations/events";
import { setSecretProvider } from "../../src/lib/integrations/secrets";
import { verifyWebhookSignature } from "../../src/lib/connectors/framework";

const SECRET = "wh-test-secret-value";

function outboundEvent(naturalKey: string, eventType = "service_request.created"): EventEnvelope {
  return createEnvelope({
    eventType,
    source: "itsm-primary",
    aggregateId: "SR-2024-091",
    actor: { kind: "system", id: "itsm-primary" },
    payload: { ref: "SR-2024-091" },
    naturalKey,
  });
}

beforeEach(() => {
  clearSubscriptionsForTesting();
  resetOutboxForTesting();
  process.env.ASTROLABE_TEST_WEBHOOK_SECRET = SECRET;
});

afterEach(() => {
  clearSubscriptionsForTesting();
  clearOutbox();
  setSecretProvider(null);
  delete process.env.ASTROLABE_TEST_WEBHOOK_SECRET;
});

describe("webhook subscriptions", () => {
  test("registration validates the target and the event types", () => {
    expect(() =>
      registerSubscription({
        connectorId: "itsm-primary",
        targetUrl: "http://insecure.example/hook",
        actor: "ADMIN-1",
      }),
    ).toThrow(/https/);
    expect(() =>
      registerSubscription({
        connectorId: "itsm-primary",
        targetUrl: "https://example.com/hook",
        eventTypes: ["not.an.event"],
        actor: "ADMIN-1",
      }),
    ).toThrow(/unknown event type/);
    const sub = registerSubscription({
      connectorId: "itsm-primary",
      targetUrl: "https://example.com/hook",
      eventTypes: ["service_request.created"],
      secretRef: "ASTROLABE_TEST_WEBHOOK_SECRET",
      actor: "ADMIN-1",
    });
    expect(sub.id).toBe("WH-0001");
    expect(sub.state).toBe("active");
  });

  test("only an active subscription matches", () => {
    const sub = registerSubscription({
      connectorId: "itsm-primary",
      targetUrl: "https://example.com/hook",
      eventTypes: ["service_request.created"],
      actor: "ADMIN-1",
    });
    expect(matchingSubscriptions("service_request.created")).toHaveLength(1);
    expect(matchingSubscriptions("employee.updated")).toHaveLength(0);
    suspendSubscription(sub.id);
    expect(matchingSubscriptions("service_request.created")).toHaveLength(0);
  });

  test("revocation is terminal", () => {
    const sub = registerSubscription({
      connectorId: "itsm-primary",
      targetUrl: "https://example.com/hook",
      actor: "ADMIN-1",
    });
    revokeSubscription(sub.id);
    expect(subscriptionById(sub.id)?.state).toBe("revoked");
    expect(() => suspendSubscription(sub.id)).toThrow(/revoked/);
  });

  test("a redelivered event queues one delivery per subscription", () => {
    registerSubscription({
      connectorId: "itsm-primary",
      targetUrl: "https://example.com/hook",
      eventTypes: ["service_request.created"],
      actor: "ADMIN-1",
    });
    const event = outboundEvent("SR-2024-091:created");
    const first = deliverEnvelope(event);
    const second = deliverEnvelope(event);
    expect(first.queued).toBe(1);
    expect(second.queued).toBe(0);
    expect(second.duplicates).toBe(1);
    expect(listSubscriptions()).toHaveLength(1);
  });

  test("a delivery is signed, and never sent unsigned", async () => {
    const sub = registerSubscription({
      connectorId: "itsm-primary",
      targetUrl: "https://example.com/hook",
      eventTypes: ["service_request.created"],
      secretRef: "ASTROLABE_TEST_WEBHOOK_SECRET",
      actor: "ADMIN-1",
    });
    expect(signDelivery("{}", "2026-01-05T09:00:00Z", sub.secretRef)).toMatch(
      /^sha256=[0-9a-f]{64}$/,
    );
    expect(signDelivery("{}", "2026-01-05T09:00:00Z", "ASTROLABE_MISSING")).toBeNull();

    deliverEnvelope(outboundEvent("signed-1"));
    const sent: { url: string; headers: Record<string, string>; body: string }[] = [];
    const report = await publishSubscriptions({
      now: new Date("2026-01-05T09:00:00Z"),
      fetchImpl: (async (url: string, init: RequestInit) => {
        sent.push({
          url: String(url),
          headers: init.headers as Record<string, string>,
          body: String(init.body),
        });
        return new Response("ok", { status: 200 });
      }) as typeof fetch,
    });
    expect(report.published).toBe(1);
    expect(sent).toHaveLength(1);
    expect(sent[0].headers["x-astrolabe-signature"]).toMatch(/^sha256=[0-9a-f]{64}$/);
    // Unix seconds: the inbound verifier's format, so a receiver can check
    // a delivery with the same code the platform uses for its webhooks.
    const ts = sent[0].headers["x-astrolabe-timestamp"];
    expect(ts).toBe(String(Math.floor(new Date("2026-01-05T09:00:00Z").getTime() / 1000)));
    // The secret itself never appears in the outgoing request.
    expect(JSON.stringify(sent[0])).not.toContain(SECRET);

    const roundTrip = verifyWebhookSignature({
      rawBody: sent[0].body,
      signatureHeader: sent[0].headers["x-astrolabe-signature"],
      timestampHeader: ts,
      secret: SECRET,
      nowSeconds: Number(ts),
    });
    expect(roundTrip.ok).toBe(true);
  });

  test("fan-out never crosses tenants", () => {
    registerSubscription({
      connectorId: "itsm-primary",
      targetUrl: "https://example.com/hook",
      eventTypes: ["service_request.created"],
      actor: "ADMIN-1",
      tenantId: "other-tenant",
    });
    expect(matchingSubscriptions("service_request.created", "default")).toHaveLength(0);
    expect(matchingSubscriptions("service_request.created", "other-tenant")).toHaveLength(1);
    // The default-tenant envelope queues nothing for the other tenant's hook.
    expect(deliverEnvelope(outboundEvent("tenant-1")).queued).toBe(0);
  });

  test("a target that keeps failing is circuit-broken", async () => {
    registerSubscription({
      connectorId: "itsm-primary",
      targetUrl: "https://example.com/hook",
      eventTypes: ["service_request.created"],
      secretRef: "ASTROLABE_TEST_WEBHOOK_SECRET",
      actor: "ADMIN-1",
    });
    const at = new Date("2026-01-05T09:00:00Z");
    for (const k of ["bk-1", "bk-2", "bk-3"]) deliverEnvelope(outboundEvent(k));
    const failing = (async () => new Response("down", { status: 503 })) as unknown as typeof fetch;
    const first = await publishSubscriptions({ now: at, fetchImpl: failing });
    expect(first.failed).toBe(3);

    let calls = 0;
    const counting = (async () => {
      calls += 1;
      return new Response("ok", { status: 200 });
    }) as unknown as typeof fetch;
    deliverEnvelope(outboundEvent("bk-4"));
    const second = await publishSubscriptions({
      now: new Date(at.getTime() + 10_000),
      fetchImpl: counting,
    });
    // The breaker is open: the three retries and the fourth delivery are all
    // refused without a single request leaving the process.
    expect(second.failed).toBe(4);
    expect(calls).toBe(0);
  });

  test("a failing endpoint is retried, not counted as delivered", async () => {
    registerSubscription({
      connectorId: "itsm-primary",
      targetUrl: "https://example.com/hook",
      eventTypes: ["service_request.created"],
      secretRef: "ASTROLABE_TEST_WEBHOOK_SECRET",
      actor: "ADMIN-1",
    });
    deliverEnvelope(outboundEvent("failing-1"));
    const report = await publishSubscriptions({
      now: new Date("2026-01-05T09:00:00Z"),
      fetchImpl: (async () => new Response("nope", { status: 503 })) as unknown as typeof fetch,
    });
    expect(report.published).toBe(0);
    expect(report.failed).toBe(1);
    // The entry stays queued for the next attempt rather than being lost.
    const next = await publishSubscriptions({
      now: new Date("2026-01-05T09:05:00Z"),
      fetchImpl: (async () => new Response("ok", { status: 200 })) as unknown as typeof fetch,
    });
    expect(next.published).toBe(1);
  });
});
