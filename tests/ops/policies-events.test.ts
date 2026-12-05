import { beforeEach, describe, expect, test } from "bun:test";
import type { PolicyChunk } from "../../src/lib/data/pack";
import {
  approvePolicy,
  clearPolicies,
  createPolicyDraft,
  isChunkInForce,
  publishPolicy,
  rejectPolicy,
  retrievableChunks,
  retirePolicy,
  submitPolicy,
} from "../../src/lib/ops/policies";
import { admittedEvents, clearEventStore, ingestEvents } from "../../src/lib/events/store";
import { world, CLOCK, hoursAgo } from "../engine/world";

function chunk(overrides: Partial<PolicyChunk> = {}): PolicyChunk {
  return {
    id: "test-policy-en",
    docSlug: "test-policy",
    title: "Test Policy",
    titleAr: "سياسة اختبار",
    section: "housing",
    effectiveDate: "2024-01-01",
    reviewDate: "2025-01-01",
    lang: "en",
    text: "Employees receive temporary housing support.",
    pairId: "test-pair-1",
    ...overrides,
  };
}

describe("policy lifecycle", () => {
  beforeEach(() => clearPolicies());

  test("the effective window gates citability at the frozen clock", () => {
    expect(isChunkInForce(chunk(), CLOCK)).toBe(true);
    expect(
      isChunkInForce(chunk({ effectiveDate: "2025-01-01", reviewDate: "2026-01-01" }), CLOCK),
    ).toBe(false);
    expect(isChunkInForce(chunk({ reviewDate: "2024-01-01" }), CLOCK)).toBe(false);
    // Day boundaries are inclusive: effective today is citable today.
    expect(isChunkInForce(chunk({ effectiveDate: "2024-10-19" }), CLOCK)).toBe(true);
  });

  test("every seeded pack chunk is retrievable at the frozen clock", () => {
    const retrievable = retrievableChunks(CLOCK);
    expect(retrievable.length).toBe(30);
  });

  test("draft → approve (four-eyes) → publish as a bilingual pair → retire", () => {
    const en = createPolicyDraft({ authorId: "OWNER-A", ownerId: "O-HR-1", chunk: chunk() });
    expect(en.status).toBe("draft");
    // Drafts are never citable.
    expect(retrievableChunks(CLOCK).some((c) => c.id === en.chunk.id)).toBe(false);

    submitPolicy(en.chunk.id, "OWNER-A");
    expect(() => approvePolicy(en.chunk.id, "OWNER-A")).toThrow(/four_eyes/);
    approvePolicy(en.chunk.id, "OWNER-B");

    // Publishing EN before its AR sibling exists is refused.
    expect(() => publishPolicy(en.chunk.id, "OWNER-B")).toThrow(/pair_incomplete/);

    const ar = createPolicyDraft({
      authorId: "OWNER-A",
      ownerId: "O-HR-1",
      chunk: chunk({ id: "test-policy-ar", lang: "ar" }),
    });
    submitPolicy(ar.chunk.id, "OWNER-A");
    approvePolicy(ar.chunk.id, "OWNER-B");

    publishPolicy(en.chunk.id, "OWNER-B");
    publishPolicy(ar.chunk.id, "OWNER-B");
    expect(retrievableChunks(CLOCK).some((c) => c.id === en.chunk.id)).toBe(true);

    const retired = retirePolicy(en.chunk.id, "OWNER-B", "Superseded by 2025 revision.");
    expect(retired.status).toBe("retired");
    expect(retrievableChunks(CLOCK).some((c) => c.id === en.chunk.id)).toBe(false);
  });

  test("rejection needs a reason; duplicate ids and ownerless drafts are refused", () => {
    const en = createPolicyDraft({ authorId: "OWNER-A", ownerId: "O-HR-1", chunk: chunk() });
    submitPolicy(en.chunk.id, "OWNER-A");
    expect(() => rejectPolicy(en.chunk.id, "OWNER-B", "")).toThrow(/reason/);
    expect(() =>
      createPolicyDraft({ authorId: "OWNER-A", ownerId: "O-HR-1", chunk: chunk() }),
    ).toThrow(/duplicate_id/);
    expect(() =>
      createPolicyDraft({
        authorId: "OWNER-A",
        ownerId: "",
        chunk: chunk({ id: "test-policy-x" }),
      }),
    ).toThrow(/owner_required/);
  });
});

describe("event ingestion", () => {
  beforeEach(() => clearEventStore());

  const ev = (id: string, occurredAt: string, extra: Record<string, unknown> = {}) => ({
    id,
    employeeId: "E-1042",
    stepKey: "ob_visa_application",
    type: "started",
    occurredAt,
    recordedAt: occurredAt,
    source: "test-connector",
    payloadHash: `hash-${id}`,
    ...extra,
  });

  test("admits valid events in replay order regardless of arrival order", () => {
    const report = ingestEvents([
      ev("EV-2", hoursAgo(2)),
      ev("EV-1", hoursAgo(5)),
      ev("EV-3", hoursAgo(1)),
    ]);
    expect(report.quarantined).toEqual([]);
    expect(report.accepted.map((e) => e.id)).toEqual(["EV-1", "EV-2", "EV-3"]);
    expect(admittedEvents().map((e) => e.id)).toEqual(["EV-1", "EV-2", "EV-3"]);
  });

  test("exact redelivery collapses to one admission", () => {
    ingestEvents([ev("EV-1", hoursAgo(1))]);
    const again = ingestEvents([ev("EV-1", hoursAgo(1))]);
    expect(again.accepted).toEqual([]);
    expect(again.duplicates).toBe(1);
    expect(again.totals.admitted).toBe(1);
  });

  test("same id with a different payload is dead-lettered as a conflict", () => {
    ingestEvents([ev("EV-1", hoursAgo(1))]);
    const conflict = ingestEvents([ev("EV-1", hoursAgo(1), { payloadHash: "different" })]);
    expect(conflict.accepted).toEqual([]);
    expect(conflict.quarantined[0]?.reason).toBe("id_conflict");
    expect(admittedEvents()).toHaveLength(1);
  });

  test("malformed deliveries are quarantined with reason codes, never admitted", () => {
    const report = ingestEvents([
      { id: "EV-BAD-1", employeeId: "E-1042", type: "started", occurredAt: hoursAgo(1) },
      {
        id: "EV-BAD-2",
        employeeId: "E-1042",
        stepKey: "x",
        type: "exploded",
        occurredAt: hoursAgo(1),
      },
      { employeeId: "E-1042", stepKey: "x", type: "started", occurredAt: hoursAgo(1) },
      {
        id: "EV-BAD-3",
        employeeId: "E-1042",
        stepKey: "x",
        type: "started",
        occurredAt: "not-a-date",
      },
      "not even an object",
    ]);
    expect(report.accepted).toEqual([]);
    expect(report.quarantined.map((q) => q.reason)).toEqual([
      "missing_step",
      "unknown_type",
      "missing_id",
      "invalid_occurred_at",
      "not_an_object",
    ]);
    expect(report.totals.quarantined).toBe(5);
    void world;
  });
});
