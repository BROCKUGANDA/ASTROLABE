import { beforeEach, describe, expect, test } from "bun:test";
import {
  QUIET_HOURS,
  decideDelivery,
  defaultPreferences,
  inWindow,
  isOnLeave,
  isWithinQuietHours,
  localTimeMinutes,
  minutesOfDay,
  type DeliveryInput,
} from "../../src/lib/notifications/policy";
import {
  clearNotificationsForTesting,
  deliveryLog,
  flushDigest,
  getNotifications,
  getPreferences,
  pendingDigestItems,
  pushNotification,
  setKillSwitch,
  updatePreferences,
  type NewNotification,
} from "../../src/lib/notifications/store";

const AT = (iso: string) => new Date(iso);

function input(overrides: Partial<DeliveryInput> = {}): DeliveryInput {
  return {
    now: AT("2024-10-19T10:00:00Z"),
    type: "step_due",
    category: "journey",
    priority: "normal",
    onLeave: false,
    quiet: QUIET_HOURS,
    preferences: defaultPreferences(),
    deliveredLastHour: 0,
    ...overrides,
  };
}

function note(overrides: Partial<NewNotification> = {}): NewNotification {
  return {
    employeeId: "E-1042",
    type: "step_due",
    priority: "normal",
    category: "journey",
    title: "A thing happened",
    titleAr: "حدث شيء",
    body: "Body",
    bodyAr: "نص",
    ...overrides,
  };
}

describe("quiet hours", () => {
  test("half-open window, start inclusive and end exclusive", () => {
    expect(inWindow(0, 22 * 60, 7 * 60)).toBe(true); // midnight is inside
    expect(inWindow(22 * 60, 22 * 60, 7 * 60)).toBe(true); // exactly 22:00
    expect(inWindow(21 * 60 + 59, 22 * 60, 7 * 60)).toBe(false);
    expect(inWindow(6 * 60 + 59, 22 * 60, 7 * 60)).toBe(true);
    expect(inWindow(7 * 60, 22 * 60, 7 * 60)).toBe(false); // exactly 07:00
    expect(inWindow(12 * 60, 12 * 60, 12 * 60)).toBe(false); // no window
  });

  test("is evaluated in the employee's timezone, not UTC", () => {
    // 18:00Z is 22:00 in Dubai; 10:00Z is 14:00 there.
    expect(localTimeMinutes(AT("2024-10-19T18:00:00Z"), "Asia/Dubai")).toBe(22 * 60);
    expect(isWithinQuietHours(AT("2024-10-19T18:00:00Z"), QUIET_HOURS)).toBe(true);
    expect(isWithinQuietHours(AT("2024-10-19T02:59:00Z"), QUIET_HOURS)).toBe(true);
    expect(isWithinQuietHours(AT("2024-10-19T03:00:00Z"), QUIET_HOURS)).toBe(false);
    expect(isWithinQuietHours(AT("2024-10-19T10:00:00Z"), QUIET_HOURS)).toBe(false);
  });

  test("malformed times disable the window rather than matching everything", () => {
    expect(minutesOfDay("24:00")).toBeNull();
    expect(minutesOfDay("7:00")).toBeNull();
    expect(
      isWithinQuietHours(AT("2024-10-19T18:00:00Z"), {
        start: "nope",
        end: "07:00",
        tz: "Asia/Dubai",
      }),
    ).toBe(false);
  });
});

describe("leave windows", () => {
  test("inclusive on both ends", () => {
    const windows = [{ from: "2024-10-17T00:00:00Z", to: "2024-10-18T23:59:00Z" }];
    expect(isOnLeave("2024-10-17T00:00:00Z", windows)).toBe(true);
    expect(isOnLeave("2024-10-18T23:59:00Z", windows)).toBe(true);
    expect(isOnLeave("2024-10-19T00:00:00Z", windows)).toBe(false);
    expect(isOnLeave("2024-10-19T10:00:00Z", undefined)).toBe(false);
  });
});

describe("delivery decisions", () => {
  test("system messages always deliver", () => {
    const decision = decideDelivery(
      input({
        type: "system",
        category: "system",
        onLeave: true,
        deliveredLastHour: 99,
        now: AT("2024-10-19T18:00:00Z"),
      }),
    );
    expect(decision).toEqual({ deliver: true, digest: false, reasons: ["system_message"] });
  });

  test("an opted-out category is held for the digest", () => {
    const preferences = defaultPreferences();
    preferences.categories.pulse = false;
    const decision = decideDelivery(
      input({ type: "pulse_prompt", category: "pulse", preferences }),
    );
    expect(decision.deliver).toBe(false);
    expect(decision.digest).toBe(true);
    expect(decision.reasons).toContain("category_opted_out");
  });

  test("leave suppresses non-urgent and lets urgent through with a reason", () => {
    const held = decideDelivery(input({ onLeave: true }));
    expect(held.deliver).toBe(false);
    expect(held.reasons).toContain("employee_on_leave");

    const urgent = decideDelivery(input({ onLeave: true, priority: "urgent" }));
    expect(urgent.deliver).toBe(true);
    expect(urgent.reasons).toContain("urgent_during_leave");
  });

  test("quiet hours suppress non-urgent and let urgent through with a reason", () => {
    const night = AT("2024-10-19T19:00:00Z"); // 23:00 Dubai
    const held = decideDelivery(input({ now: night }));
    expect(held.deliver).toBe(false);
    expect(held.reasons).toContain("quiet_hours");

    const urgent = decideDelivery(input({ now: night, priority: "urgent" }));
    expect(urgent.deliver).toBe(true);
    expect(urgent.reasons).toContain("urgent_bypasses_quiet_hours");

    const optedOutOfQuiet = decideDelivery(
      input({ now: night, preferences: { ...defaultPreferences(), quietHours: false } }),
    );
    expect(optedOutOfQuiet.deliver).toBe(true);
  });

  test("the hourly cap holds the rest", () => {
    const decision = decideDelivery(input({ deliveredLastHour: 4 }));
    expect(decision.deliver).toBe(false);
    expect(decision.reasons).toContain("rate_capped");
  });
});

describe("store governance", () => {
  beforeEach(() => clearNotificationsForTesting());

  test("preferences merge over the defaults", () => {
    expect(getPreferences("E-1042").categories.journey).toBe(true);
    updatePreferences("E-1042", { categories: { journey: false }, digest: false });
    const prefs = getPreferences("E-1042");
    expect(prefs.categories.journey).toBe(false);
    expect(prefs.categories.request).toBe(true);
    expect(prefs.digest).toBe(false);
  });

  test("a held message is not dropped, and the digest releases it", () => {
    updatePreferences("E-1042", { categories: { pulse: false } });
    expect(pushNotification(note({ type: "pulse_prompt", category: "pulse" }))).toBeNull();
    expect(pendingDigestItems("E-1042").length).toBe(1);
    expect(deliveryLog("E-1042")[0]).toMatchObject({
      status: "suppressed",
      reasons: ["category_opted_out"],
    });

    const digest = flushDigest("E-1042");
    expect(digest?.type).toBe("digest");
    expect(pendingDigestItems("E-1042").length).toBe(0);
    expect(getNotifications("E-1042").some((n) => n.id === digest!.id)).toBe(true);
    expect(flushDigest("E-1042")).toBeNull();
  });

  test("the hourly cap holds the fifth message as a digest item", () => {
    for (let i = 0; i < 4; i += 1) {
      expect(pushNotification(note({ title: `message ${i}` }))).not.toBeNull();
    }
    expect(pushNotification(note({ title: "fifth" }))).toBeNull();
    expect(deliveryLog("E-1042")[0].reasons).toContain("rate_capped");
    expect(pendingDigestItems("E-1042").length).toBe(1);
  });

  test("the kill switch stops delivery and holds nothing", () => {
    setKillSwitch(true);
    expect(pushNotification(note())).toBeNull();
    expect(pendingDigestItems("E-1042").length).toBe(0);
    expect(deliveryLog("E-1042")[0].reasons).toContain("kill_switch");
    expect(flushDigest("E-1042")).toBeNull();
    setKillSwitch(false);
    expect(flushDigest("E-1042")).toBeNull();
  });
});
