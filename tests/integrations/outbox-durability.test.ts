/**
 * The durable outbox (enterprise directive §7, "event infrastructure").
 *
 * An outbox that lives only in memory is an outbox that loses whatever had
 * not been delivered when the process stopped. This file proves the opposite:
 * an event that was queued, or that had already failed, or that had already
 * claimed an irreversible side effect, is still there after a restart — and
 * a deliberately cleared outbox stays cleared.
 *
 * The restart is simulated the way the platform's own durability test does
 * it: the in-memory stores are wiped, the durable backend is kept, and
 * `rehydrateDurable()` runs again.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import {
  MemoryBackend,
  flushDurable,
  rehydrateDurable,
  setDurableBackendForTesting,
} from "../../src/lib/persistence/durable";
import {
  claimSideEffect,
  clearOutbox,
  createEnvelope,
  enqueueEvent,
  outboxSnapshot,
  publishOutbox,
  resetOutboxForTesting,
  restoreOutbox,
  type OutboxEntry,
} from "../../src/lib/integrations/events";

const shared = new MemoryBackend();

function envelope(naturalKey: string) {
  return createEnvelope({
    eventType: "employee.updated",
    source: "hris-primary",
    aggregateId: "E-1042",
    actor: { kind: "system", id: "connector" },
    payload: { name: "Amina Farouk" },
    naturalKey,
  });
}

beforeEach(() => {
  shared.clear();
  setDurableBackendForTesting(shared);
  resetOutboxForTesting();
});

describe("the outbox survives a restart", () => {
  test("an event that was queued is still queued after a restart, and then delivers", async () => {
    const queued = enqueueEvent(envelope("restart-1"));
    expect(queued.queued).toBe(true);
    await flushDurable();

    // --- restart: memory is empty, the durable rows are not ---
    resetOutboxForTesting();
    expect(outboxSnapshot().total).toBe(0);

    const report = await rehydrateDurable();
    expect(report.outboxEntries).toBe(1);
    expect(outboxSnapshot().total).toBe(1);
    expect(outboxSnapshot().byState.pending).toBe(1);

    // And the restored event is a real event, not a stub.
    const restored = outboxSnapshot().entries[0];
    const queuedEventId = queued.entry?.envelope.eventId;
    expect(queuedEventId).toBeDefined();
    expect(restored?.envelope.eventId).toBe(queuedEventId as string);
    expect(restored?.envelope.eventType).toBe("employee.updated");

    const delivered: string[] = [];
    const result = await publishOutbox(async (e) => {
      delivered.push(e.eventId);
    });
    expect(result.published).toBe(1);
    expect(delivered).toHaveLength(1);
  });

  test("a failed event keeps its attempts, its error and its retry time", async () => {
    enqueueEvent(envelope("restart-fail"));
    await flushDurable();

    const now = new Date("2026-02-01T09:00:00Z");
    const failed = await publishOutbox(
      async () => {
        throw new Error("upstream refused");
      },
      { now, maxAttempts: 3 },
    );
    expect(failed.failed).toBe(1);

    resetOutboxForTesting();
    await rehydrateDurable();

    const entry = outboxSnapshot().entries[0];
    expect(entry?.state).toBe("failed");
    expect(entry?.attempts).toBe(1);
    expect(entry?.lastError).toBe("upstream refused");
    expect(entry?.nextAttemptAt).not.toBeNull();
  });

  test("a dead-lettered event stays dead-lettered after a restart", async () => {
    enqueueEvent(envelope("restart-dead"));
    await flushDurable();

    await publishOutbox(
      async () => {
        throw new Error("permanently broken");
      },
      { now: new Date("2026-02-01T09:00:00Z"), maxAttempts: 1 },
    );
    expect(outboxSnapshot().byState.dead_letter).toBe(1);

    resetOutboxForTesting();
    await rehydrateDurable();
    expect(outboxSnapshot().byState.dead_letter).toBe(1);
    expect(outboxSnapshot().entries[0]?.lastError).toBe("permanently broken");
  });
});

describe("the replay guard survives a restart", () => {
  test("a claimed irreversible effect cannot be claimed again after a restart", async () => {
    const first = claimSideEffect({ eventId: "evt-a", effect: "ticket.create:SR-1" });
    expect(first.ok).toBe(true);
    await flushDurable();

    resetOutboxForTesting();
    const report = await rehydrateDurable();
    expect(report.outboxClaims).toBe(1);

    const second = claimSideEffect({ eventId: "evt-b", effect: "ticket.create:SR-1" });
    expect(second.ok).toBe(false);
    if (!second.ok) {
      expect(second.reason).toBe("already_applied");
      expect(second.claimedBy).toBe("evt-a");
    }
  });
});

describe("a cleared outbox stays cleared", () => {
  test("clearOutbox records tombstones, so the entries do not come back", async () => {
    enqueueEvent(envelope("clear-1"));
    enqueueEvent(envelope("clear-2"));
    await flushDurable();
    expect(outboxSnapshot().total).toBe(2);

    clearOutbox();
    expect(outboxSnapshot().total).toBe(0);
    await flushDurable();

    resetOutboxForTesting();
    const report = await rehydrateDurable();
    expect(report.outboxEntries).toBe(0);
    expect(outboxSnapshot().total).toBe(0);
  });
});

describe("restore is fail-closed", () => {
  test("a row that is not an outbox row is ignored, not trusted", () => {
    const report = restoreOutbox([
      { kind: "entry", entry: { state: "pending" } }, // missing envelope
      { kind: "entry", entry: { ...validEntry(), state: "discarded" } }, // a tombstone
      "not an object",
      null,
      { kind: "entry", entry: validEntry() },
    ]);
    expect(report.entries).toBe(1);
    expect(report.discarded).toBe(1);
    expect(outboxSnapshot().total).toBe(1);
  });

  test("restoring twice yields the same outbox", () => {
    restoreOutbox([{ kind: "entry", entry: validEntry() }]);
    const first = outboxSnapshot().total;
    restoreOutbox([{ kind: "entry", entry: validEntry() }]);
    expect(outboxSnapshot().total).toBe(first);
  });
});

function validEntry(): OutboxEntry {
  return {
    envelope: envelope("row-shape"),
    state: "pending",
    attempts: 0,
    lastError: null,
    nextAttemptAt: null,
    createdAt: "2026-02-01T09:00:00.000Z",
    publishedAt: null,
  };
}
