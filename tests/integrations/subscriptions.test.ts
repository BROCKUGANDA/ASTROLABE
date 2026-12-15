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
    expect(sent[0].headers["x-astrolabe-timestamp"]).toBe("2026-01-05T09:00:00.000Z");
    // The secret itself never appears in the outgoing request.
    expect(JSON.stringify(sent[0])).not.toContain(SECRET);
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
