import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  MemoryBackend,
  flushDurable,
  rehydrateDurable,
  setDurableBackendForTesting,
} from "../../src/lib/persistence/durable";
import {
  clearRevocationsForTesting,
  isRevoked,
  revokeSessionsFor,
} from "../../src/lib/privacy/session-store";
import {
  clearNotificationsForTesting,
  getPreferences,
  updatePreferences,
} from "../../src/lib/notifications/store";

const shared = new MemoryBackend();

beforeEach(() => {
  shared.clear();
  setDurableBackendForTesting(shared);
  clearRevocationsForTesting();
  clearNotificationsForTesting();
});

afterEach(() => {
  setDurableBackendForTesting(null);
  clearRevocationsForTesting();
  clearNotificationsForTesting();
});

describe("durable revocation and preferences", () => {
  test("a signed-out session stays refused across a restart", async () => {
    // A session minted at t=1000, signed out at t=2000.
    revokeSessionsFor("E-1042", 2000);
    expect(isRevoked({ sub: "E-1042", issuedAt: 1, issuedAtMs: 1000 })).toBe(true);
    expect(isRevoked({ sub: "E-1042", issuedAt: 3, issuedAtMs: 3000 })).toBe(false);
    await flushDurable();

    // --- simulated restart ---
    clearRevocationsForTesting();
    expect(isRevoked({ sub: "E-1042", issuedAt: 1, issuedAtMs: 1000 })).toBe(false);

    const report = await rehydrateDurable();
    expect(report.sessionRevocations).toBe(1);
    // The boundary is back: the old session is refused again.
    expect(isRevoked({ sub: "E-1042", issuedAt: 1, issuedAtMs: 1000 })).toBe(true);
  });

  test("the boundary never moves backwards, in memory or after restore", async () => {
    revokeSessionsFor("E-1043", 5000);
    revokeSessionsFor("E-1043", 3000); // an older instant must not win
    await flushDurable();
    clearRevocationsForTesting();
    await rehydrateDurable();
    expect(isRevoked({ sub: "E-1043", issuedAt: 4, issuedAtMs: 4000 })).toBe(true);
  });

  test("notification preferences survive a restart", async () => {
    // The default is quiet hours ON; the employee turns them off and opts out
    // of pulse messages.
    updatePreferences("E-1042", { quietHours: false, categories: { pulse: false } });
    expect(getPreferences("E-1042").quietHours).toBe(false);
    await flushDurable();

    clearNotificationsForTesting();
    expect(getPreferences("E-1042").quietHours).toBe(true); // back to default

    const report = await rehydrateDurable();
    expect(report.notificationPreferences).toBe(1);
    expect(getPreferences("E-1042").quietHours).toBe(false);
    expect(getPreferences("E-1042").categories.pulse).toBe(false);
  });
});
