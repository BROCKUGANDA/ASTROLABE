import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { buildEventCentre, replayEmployeeJourney } from "../../src/lib/ops/event-centre";
import { clearEventStore, ingestEvents } from "../../src/lib/events/store";

beforeEach(() => {
  clearEventStore();
});

afterEach(() => {
  clearEventStore();
});

describe("Event Centre read model", () => {
  test("joins the pack event log and the request ledger", () => {
    const page = buildEventCentre({ limit: 10 });
    expect(page.rows.length).toBe(10);
    expect(page.total).toBeGreaterThan(100);
    expect(page.counts.journey).toBeGreaterThan(0);
    expect(page.counts.request).toBeGreaterThan(0);
    expect(page.sources["synthetic pack"]).toBeGreaterThan(0);
    expect(page.sources["request lifecycle log"]).toBeGreaterThan(0);
    expect(typeof page.integrity.valid).toBe("boolean");
  });

  test("filters by employee, category and free text", () => {
    const mine = buildEventCentre({ employeeId: "E-1042", limit: 250 });
    expect(mine.rows.length).toBeGreaterThan(0);
    for (const row of mine.rows) {
      expect(row.subject === "E-1042" || row.correlationId === "E-1042").toBe(true);
    }

    const requests = buildEventCentre({ category: "request", limit: 250 });
    expect(requests.rows.every((r) => r.category === "request")).toBe(true);

    const text = buildEventCentre({ q: "ob_kit_issued", limit: 250 });
    expect(text.matched).toBeGreaterThan(0);
    expect(
      text.rows.every((r) =>
        `${r.id} ${r.summary} ${r.actor} ${r.subject} ${r.correlationId ?? ""} ${r.causationId ?? ""} ${r.detail ?? ""}`
          .toLowerCase()
          .includes("ob_kit_issued"),
      ),
    ).toBe(true);
  });

  test("paginates deterministically", () => {
    const first = buildEventCentre({ limit: 5 });
    const second = buildEventCentre({ limit: 5, offset: 5 });
    expect(first.rows.map((r) => r.id)).not.toEqual(second.rows.map((r) => r.id));
    expect(buildEventCentre({ limit: 5 }).rows.map((r) => r.id)).toEqual(
      first.rows.map((r) => r.id),
    );
  });

  test("quarantined deliveries are visible, categorised and redacted", () => {
    ingestEvents(
      [{ id: "DLQ-SECRET-1", employeeId: "E-1042", apiKey: "hunter2" }],
      "2024-10-19T10:00:00Z",
    );
    const page = buildEventCentre({ q: "DLQ-SECRET-1", limit: 250 });
    const row = page.rows.find((r) => r.id.includes("DLQ-SECRET-1"));
    expect(row).toBeDefined();
    expect(row?.category).toBe("integration");
    expect(row?.integrity).toBe("quarantined");
    expect(row?.detail).toContain("[REDACTED]");
    expect(row?.detail).not.toContain("hunter2");
  });
});

describe("replay preview", () => {
  test("is deterministic and folds admitted connector events", () => {
    ingestEvents(
      [
        {
          id: "EV-REPLAY-1",
          employeeId: "E-1042",
          stepKey: "ob_kit_issued",
          type: "completed",
          occurredAt: "2024-10-17T09:00:00Z",
          recordedAt: "2024-10-17T09:00:00Z",
          source: "connector",
          payloadHash: "h-replay",
        },
      ],
      "2024-10-19T10:00:00Z",
    );
    const a = replayEmployeeJourney("E-1042", "2024-10-19T10:00:00Z");
    const b = replayEmployeeJourney("E-1042", "2024-10-19T10:00:00Z");
    expect(a).not.toBeNull();
    expect(a?.appliedEventIds).toContain("EV-REPLAY-1");
    expect(a).toEqual(b);
    expect(a?.changed.band).toBe(a?.baseline.band !== a?.replayed.band);
  });

  test("returns null for an unknown employee and never mutates", () => {
    expect(replayEmployeeJourney("E-NOPE", "2024-10-19T10:00:00Z")).toBeNull();
    const before = buildEventCentre({ limit: 250 }).total;
    replayEmployeeJourney("E-1042", "2024-10-19T10:00:00Z");
    expect(buildEventCentre({ limit: 250 }).total).toBe(before);
  });
});
