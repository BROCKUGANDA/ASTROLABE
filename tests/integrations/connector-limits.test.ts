/**
 * ConnectorLimits are enforced, not just declared.
 *
 * A manifest used to advertise a timeout, a retry count and a rate budget
 * that nothing read. These tests pin the three behaviours that make them
 * real: a hung call is aborted at the timeout, a rate budget refuses the
 * call after it is spent, and a transient failure is retried while an
 * authentication failure is not.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  registerConnector,
  resetConnectorHealth,
  runConnectorSync,
  unregisterConnector,
  type ConnectorLimits,
  type SyncConnector,
} from "../../src/lib/connectors/framework";
import type { JourneyEvent } from "../../src/lib/data/pack";

const ids: string[] = [];

function register(
  id: string,
  fetchEvents: SyncConnector["fetchEvents"],
  limits: Partial<ConnectorLimits>,
): void {
  ids.push(id);
  registerConnector(
    { id, kind: "custom", name: id, mode: "simulated", secretEnv: null, fetchEvents },
    {
      limits: {
        timeoutMs: 10_000,
        maxRetries: 0,
        rateLimitPerMinute: 120,
        backoffBaseMs: 1,
        ...limits,
      },
    },
  );
}

afterEach(() => {
  for (const id of ids.splice(0)) unregisterConnector(id);
  resetConnectorHealth();
});

describe("connector limits", () => {
  test("a hung call is aborted at the manifest timeout", async () => {
    register(
      "lim-timeout",
      ({ signal } = {}) =>
        new Promise<JourneyEvent[]>((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(new Error("The operation was aborted")));
        }),
      { timeoutMs: 20, maxRetries: 0, rateLimitPerMinute: 100 },
    );
    const res = await runConnectorSync("lim-timeout");
    expect(res.errorClass).toBe("timeout");
    expect(res.skippedReason).toStartWith("sync_failed:");
  });

  test("the rate budget refuses a call once spent", async () => {
    register("lim-rate", async () => [], { rateLimitPerMinute: 1, maxRetries: 0 });
    const first = await runConnectorSync("lim-rate");
    expect(first.skippedReason).toBeUndefined();
    const second = await runConnectorSync("lim-rate");
    expect(second.errorClass).toBe("rate_limited");
    expect(second.skippedReason).toStartWith("rate_limited:");
  });

  test("a transient failure is retried; an auth failure is not", async () => {
    let upstreamAttempts = 0;
    register(
      "lim-retry",
      async () => {
        upstreamAttempts += 1;
        if (upstreamAttempts < 3) throw new Error("upstream 503 unavailable");
        return [];
      },
      { maxRetries: 3, backoffBaseMs: 1, rateLimitPerMinute: 100 },
    );
    const retried = await runConnectorSync("lim-retry");
    expect(retried.skippedReason).toBeUndefined();
    expect(upstreamAttempts).toBe(3);

    let authAttempts = 0;
    register(
      "lim-auth",
      async () => {
        authAttempts += 1;
        throw new Error("401 unauthorized");
      },
      { maxRetries: 3, backoffBaseMs: 1, rateLimitPerMinute: 100 },
    );
    const refused = await runConnectorSync("lim-auth");
    expect(refused.errorClass).toBe("authentication");
    expect(authAttempts).toBe(1);
  });
});
