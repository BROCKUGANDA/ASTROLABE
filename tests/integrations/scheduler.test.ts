import { afterEach, describe, expect, test } from "bun:test";
import { dueConnectors, runSchedulerTick } from "../../src/lib/connectors/scheduler";
import {
  listConnectors,
  registerConnector,
  resumeConnector,
  suspendConnector,
  unregisterConnector,
  type SyncConnector,
} from "../../src/lib/connectors/framework";
import { clearExecutionForTesting } from "../../src/lib/execution/queue";

/** A connector with a fixed interval and no secret, for the scheduler only. */
function registerTestConnector(): void {
  const connector: SyncConnector = {
    id: "sched-test",
    kind: "custom",
    name: "Scheduler test",
    mode: "simulated",
    secretEnv: null,
    async fetchEvents() {
      return [];
    },
  };
  registerConnector(connector, {
    version: "1.0.0",
    description: "scheduler test",
    sync: {
      mode: "scheduled",
      intervalMinutes: 30,
      cursorPath: null,
      cursor: null,
      watermark: null,
    },
  });
}

afterEach(() => {
  unregisterConnector("sched-test");
  clearExecutionForTesting();
});

describe("connector sync scheduler", () => {
  test("a connector that never ran is due", () => {
    registerTestConnector();
    const decision = dueConnectors(new Date("2026-01-05T09:00:00Z")).find(
      (d) => d.connectorId === "sched-test",
    );
    expect(decision?.outcome).toBe("enqueued");
    expect(decision?.reason).toBe("interval elapsed");
  });

  test("a suspended connector is skipped with the reason, not synced", () => {
    registerTestConnector();
    suspendConnector("sched-test");
    const decision = dueConnectors(new Date("2026-01-05T09:00:00Z")).find(
      (d) => d.connectorId === "sched-test",
    );
    expect(decision?.outcome).toBe("skipped");
    expect(decision?.reason).toContain("suspended");
    resumeConnector("sched-test");
  });

  test("two ticks in the same interval window enqueue one job", () => {
    registerTestConnector();
    const at = new Date("2026-01-05T09:10:00Z");
    const first = runSchedulerTick(at);
    const second = runSchedulerTick(new Date(at.getTime() + 60_000));
    const firstJob = first.decisions.find((d) => d.connectorId === "sched-test");
    const secondJob = second.decisions.find((d) => d.connectorId === "sched-test");
    expect(firstJob?.outcome).toBe("enqueued");
    expect(secondJob?.outcome).toBe("duplicate");
    expect(secondJob?.jobId).toBe(firstJob?.jobId ?? null);
  });

  test("every registered connector gets a decision", () => {
    const decisions = dueConnectors(new Date("2026-01-05T09:00:00Z"));
    expect(decisions.map((d) => d.connectorId).sort()).toEqual(
      listConnectors()
        .map((c) => c.id)
        .sort(),
    );
  });
});
