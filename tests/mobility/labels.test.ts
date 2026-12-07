import { describe, expect, test } from "bun:test";
import { mobilityDueChip } from "../../src/lib/mobility/labels";

const ASOF = "2026-01-05T09:00:00Z";

describe("mobility due chips", () => {
  test("a completed task is done regardless of the clock", () => {
    expect(mobilityDueChip("2026-01-01T00:00:00Z", ASOF, true, false)).toEqual({
      label: "done",
      tone: "var(--status-steady)",
      late: false,
    });
  });

  test("two days out is on track; six hours out warns", () => {
    const far = mobilityDueChip("2026-01-07T09:00:00Z", ASOF, false, false);
    expect(far.label).toBe("due in 2d 0h");
    expect(far.tone).toBe("var(--text-lo)");
    const soon = mobilityDueChip("2026-01-05T15:00:00Z", ASOF, false, false);
    expect(soon.label).toBe("due in 6h 0m");
    expect(soon.tone).toBe("var(--status-watch)");
  });

  test("the deadline itself counts as late, matching the breach rule", () => {
    const atDue = mobilityDueChip(ASOF, ASOF, false, false);
    expect(atDue.late).toBe(true);
    expect(atDue.label).toBe("late now");
    const late = mobilityDueChip("2026-01-05T06:00:00Z", ASOF, false, false);
    expect(late.label).toBe("late 3h 0m");
    expect(late.tone).toBe("var(--status-friction)");
  });

  test("Arabic labels, and malformed input degrades to a dash", () => {
    expect(mobilityDueChip("2026-01-05T06:00:00Z", ASOF, false, true).label).toBe("متأخرة 3h 0m");
    expect(mobilityDueChip(null, ASOF, false, false).label).toBe("—");
    expect(mobilityDueChip("not-a-date", ASOF, false, false).label).toBe("—");
  });
});
