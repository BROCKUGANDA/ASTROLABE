/**
 * The request lifecycle log (flagship directive §6/§8).
 *
 * The log exists so acknowledgement and resolution latency can be MEASURED
 * rather than declared unmeasurable. These tests hold three properties:
 *
 *  1. It never invents a transition — the seeded history is a legal path
 *     through the request state machine, and it ends in the request's own
 *     status.
 *  2. It is append-only — a runtime transition adds to the history and never
 *     rewrites it.
 *  3. Its durations are working hours on the employee's own calendar, so a
 *     request that sat over a weekend is not reported as three days.
 */
import { describe, expect, test } from "bun:test";
import {
  acknowledgeLatency,
  acknowledgementSamples,
  allRequestEvents,
  clearRequestEventsForTesting,
  recordRequestEvent,
  requestTimeline,
  resolutionSamples,
  resolveLatency,
  statusAgreesWithLedger,
  unacknowledgedRequestIds,
} from "../../src/lib/requests/lifecycle";
import { serviceRequests } from "../../src/lib/data/pack";
import { canTransition } from "../../src/lib/actions/actions";

describe("request lifecycle log", () => {
  test("every seeded request has a history that ends in its own status", () => {
    for (const request of serviceRequests) {
      const timeline = requestTimeline(request.id);
      expect(timeline.length).toBeGreaterThan(0);
      const last = timeline[timeline.length - 1];
      expect(String(last?.kind)).toBe(request.status);
    }
  });

  test("the seeded history is a legal path through the request state machine", () => {
    for (const request of serviceRequests) {
      const timeline = requestTimeline(request.id);
      expect(timeline[0]?.kind).toBe("submitted");
      for (let i = 1; i < timeline.length; i += 1) {
        const from = timeline[i - 1]?.kind ?? "";
        const to = timeline[i]?.kind ?? "";
        expect(canTransition(from, to)).toBe(true);
      }
    }
  });

  test("the history agrees with the ledger for every request in the pack", () => {
    for (const request of serviceRequests) {
      expect(statusAgreesWithLedger(request.id)).toBe(true);
    }
  });

  test("events are ordered oldest first and carry an actor and a timestamp", () => {
    const events = allRequestEvents();
    for (let i = 1; i < events.length; i += 1) {
      expect(events[i].occurredAt >= events[i - 1].occurredAt).toBe(true);
    }
    for (const event of events) {
      expect(event.actorId.length).toBeGreaterThan(0);
      expect(event.actorLabel.length).toBeGreaterThan(0);
      expect(Number.isFinite(new Date(event.occurredAt).getTime())).toBe(true);
    }
  });

  test("acknowledgement latency is measured only where an acknowledgement happened", () => {
    const samples = acknowledgementSamples();
    expect(samples.length).toBeGreaterThan(0);
    for (const sample of samples) {
      expect(sample.workingHours).toBeGreaterThanOrEqual(0);
      expect(sample.workingHours).toBeLessThanOrEqual(sample.wallHours + 0.001);
    }
    // A request that was never acknowledged has no latency — it is unmeasured,
    // not zero.
    const unacknowledged = unacknowledgedRequestIds();
    for (const id of unacknowledged) {
      expect(acknowledgeLatency(id)).toBeNull();
    }
  });

  test("resolution latency ignores a request that was reopened afterwards", () => {
    const reopened = serviceRequests.find((r) => r.status === "reopened");
    expect(reopened).toBeDefined();
    if (reopened) {
      expect(resolveLatency(reopened.id)).toBeNull();
    }
    const closed = serviceRequests.find((r) => r.status === "closed");
    expect(closed).toBeDefined();
    if (closed) {
      const sample = resolveLatency(closed.id);
      expect(sample).not.toBeNull();
      expect(sample?.workingHours).toBeGreaterThan(0);
    }
  });

  test("a runtime transition appends to the history and never rewrites it", () => {
    clearRequestEventsForTesting();
    const before = allRequestEvents().length;
    const request = serviceRequests[0];
    expect(request).toBeDefined();
    if (!request) return;

    recordRequestEvent({
      requestId: request.id,
      employeeId: request.employeeId,
      ownerGroup: request.ownerGroup,
      kind: "acknowledged",
      fromStatus: "submitted",
      actorId: "O-TEST-1",
      actorLabel: "Test Owner",
      note: "acknowledged in the test",
    });

    const after = allRequestEvents();
    expect(after.length).toBe(before + 1);
    const appended = after[after.length - 1];
    expect(appended?.requestId).toBe(request.id);
    expect(appended?.actorLabel).toBe("Test Owner");
    expect(appended?.source).toBe("runtime");
    // The seeded history is still there — appending did not replace it.
    expect(requestTimeline(request.id).length).toBeGreaterThan(1);
  });
});
