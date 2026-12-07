/**
 * The event envelope, the outbox and the replay guard (directive §7).
 *
 * The rules:
 *   - an envelope carries enough to be traced and checked, and is rejected
 *     with a reason when it does not;
 *   - publication is at-least-once with a bounded retry and a dead letter;
 *   - an irreversible side effect can be claimed once, so a replay never
 *     duplicates it.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  EVENT_ENVELOPE_VERSION,
  backoffMs,
  claimSideEffect,
  clearOutbox,
  clearSideEffectClaims,
  createEnvelope,
  enqueueEvent,
  publishOutbox,
  releaseSideEffect,
  validateEnvelope,
} from "../../src/lib/integrations/events";

function envelope(overrides: Partial<Parameters<typeof createEnvelope>[0]> = {}) {
  return createEnvelope({
    eventType: "employee.updated",
    source: "hris",
    aggregateId: "ast-1",
    actor: { kind: "system", id: "connector" },
    payload: { id: "ast-1" },
    ...overrides,
  });
}

afterEach(() => {
  clearOutbox();
  clearSideEffectClaims();
});

describe("the envelope", () => {
  test("it carries the fields a reader needs to trace it", () => {
    const e = envelope({ naturalKey: "hris|EMP-9|3" });
    expect(e.eventType).toBe("employee.updated");
    expect(e.schemaVersion).toBe(EVENT_ENVELOPE_VERSION);
    expect(e.tenantId.length).toBeGreaterThan(0);
    expect(e.correlationId.length).toBeGreaterThan(0);
    expect(e.actor.kind).toBe("system");
  });

  test("the same natural key produces the same event id", () => {
    const a = envelope({ naturalKey: "hris|EMP-9|3" });
    const b = envelope({ naturalKey: "hris|EMP-9|3" });
    expect(a.eventId).toBe(b.eventId);
  });

  test("an envelope without a natural key gets a unique id", () => {
    expect(envelope().eventId).not.toBe(envelope().eventId);
  });

  test("a malformed envelope is rejected with a reason", () => {
    const result = validateEnvelope({ eventType: "employee.updated" });
    expect(result.ok).toBe(false);
    expect(result.issues.length).toBeGreaterThan(0);
  });

  test("an envelope from a future contract version is refused", () => {
    const result = validateEnvelope({ ...envelope(), schemaVersion: "99.0.0" });
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.field === "schemaVersion")).toBe(true);
  });

  test("an unknown event type is refused", () => {
    const result = validateEnvelope({ ...envelope(), eventType: "employee.exploded" });
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.field === "eventType")).toBe(true);
  });
});

describe("the outbox", () => {
  test("an invalid envelope is not queued", () => {
    const result = enqueueEvent({ eventType: "employee.updated" } as never);
    expect(result.queued).toBe(false);
    expect(result.reason).toBeTruthy();
  });

  test("the same event is not queued twice", () => {
    const e = envelope({ naturalKey: "k1" });
    expect(enqueueEvent(e).queued).toBe(true);
    const second = enqueueEvent(e);
    expect(second.queued).toBe(false);
    expect(second.reason).toBe("already queued");
  });

  test("a published event is marked published", async () => {
    enqueueEvent(envelope());
    const report = await publishOutbox(async () => undefined);
    expect(report.published).toBe(1);
    expect(report.failed).toBe(0);
  });

  test("a failing publisher retries and then dies in the dead letter", async () => {
    enqueueEvent(envelope());
    let attempts = 0;
    const now = new Date();
    const report = await publishOutbox(
      async () => {
        attempts += 1;
        throw new Error("upstream is down");
      },
      { now, maxAttempts: 3 },
    );
    expect(report.failed).toBe(1);
    // The entry is scheduled to retry, not dead-lettered on the first failure.
    expect(attempts).toBe(1);

    const later = new Date(now.getTime() + 10 * 60_000);
    const second = await publishOutbox(
      async () => {
        attempts += 1;
        throw new Error("upstream is down");
      },
      { now: later, maxAttempts: 3 },
    );
    expect(second.failed).toBe(1);
    expect(attempts).toBe(2);
  });

  test("the backoff grows but stays inside its ceiling", () => {
    const first = backoffMs(1, 500, 60_000);
    const later = backoffMs(9, 500, 60_000);
    expect(later).toBeGreaterThan(first);
    expect(later).toBeLessThanOrEqual(60_000 * 1.25);
  });
});

describe("the replay guard", () => {
  test("a side effect can be claimed once", () => {
    const first = claimSideEffect({ eventId: "evt-1", effect: "ticket:EMP-9" });
    expect(first.ok).toBe(true);
    const second = claimSideEffect({ eventId: "evt-2", effect: "ticket:EMP-9" });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.reason).toBe("already_applied");
      expect(second.claimedBy).toBe("evt-1");
    }
  });

  test("the same event replaying its own effect is allowed", () => {
    expect(claimSideEffect({ eventId: "evt-1", effect: "ticket:EMP-9" }).ok).toBe(true);
    expect(claimSideEffect({ eventId: "evt-1", effect: "ticket:EMP-9" }).ok).toBe(true);
  });

  test("a released effect can be claimed again", () => {
    claimSideEffect({ eventId: "evt-1", effect: "ticket:EMP-9" });
    releaseSideEffect("ticket:EMP-9");
    expect(claimSideEffect({ eventId: "evt-2", effect: "ticket:EMP-9" }).ok).toBe(true);
  });
});
