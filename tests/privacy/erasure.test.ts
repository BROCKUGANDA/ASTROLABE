import { afterEach, describe, expect, test } from "bun:test";
import {
  RETENTION,
  classifyErasure,
  clearErasureForTesting,
  createErasureRequest,
  erasureRequestById,
  executeErasure,
  listErasureRequests,
  purgeExpired,
  restoreErasureRequests,
} from "../../src/lib/privacy/retention";
import { auditCount } from "../../src/lib/privacy/audit";
import { pulseResponses } from "../../src/lib/data/pack";

afterEach(() => clearErasureForTesting());

describe("erasure requests", () => {
  test("a retained class says why and until when; the audit chain is never erased", () => {
    const classes = classifyErasure(false);
    const audit = classes.find((c) => c.recordClass === "auditChain");
    expect(audit?.outcome).toBe("retained");
    expect(audit?.reason).toContain("legal obligation");
    expect(audit?.retainedUntil).toBe(RETENTION.auditChain);
    // The erasure must remain provable.
    expect(classes.some((c) => c.recordClass === "auditChain" && c.outcome === "erased")).toBe(
      false,
    );
  });

  test("open work makes the erasable class pending, not erased", () => {
    const withWork = classifyErasure(true).find((c) => c.recordClass === "pulseComments");
    const without = classifyErasure(false).find((c) => c.recordClass === "pulseComments");
    expect(withWork?.outcome).toBe("pending");
    expect(without?.outcome).toBe("erased");
  });

  test("a request records its outcome and is listed for that employee only", () => {
    const req = createErasureRequest({
      employeeId: "E-1042",
      requestedBy: "E-1042",
      hasOpenWork: false,
      now: new Date("2026-01-05T09:00:00Z"),
    });
    expect(req.id).toBe("ER-0001");
    expect(req.status).toBe("partly_fulfilled");
    expect(req.classes.some((c) => c.outcome === "retained")).toBe(true);
    expect(listErasureRequests("E-1042")).toHaveLength(1);
    expect(listErasureRequests("E-1043")).toHaveLength(0);
  });

  test("executing a request erases the free-text copies and proves it", () => {
    const withComment = pulseResponses.find((p) => p.commentText);
    expect(withComment).toBeDefined();
    const original = withComment!.commentText;
    try {
      const before = auditCount();
      const req = createErasureRequest({
        employeeId: withComment!.employeeId,
        requestedBy: withComment!.employeeId,
        hasOpenWork: false,
      });
      const exec = executeErasure(req.id);
      expect(exec?.erasedCopies.pulseComments).toBeGreaterThan(0);
      expect(pulseResponses.find((p) => p.id === withComment!.id)?.commentText).toBeUndefined();
      expect(auditCount()).toBeGreaterThan(before);
      // Idempotent: a second run finds nothing left to erase.
      expect(executeErasure(req.id)?.erasedCopies.pulseComments).toBe(0);
    } finally {
      withComment!.commentText = original;
    }
  });

  test("the retention purge clears comments past the published window", () => {
    const saved = pulseResponses.map((p) => p.commentText);
    try {
      purgeExpired(new Date("2030-01-01T00:00:00Z"));
      expect(pulseResponses.filter((p) => p.commentText).length).toBe(0);
    } finally {
      pulseResponses.forEach((p, i) => {
        p.commentText = saved[i];
      });
    }
  });

  test("the record survives a restore from the durable backend", () => {
    const req = createErasureRequest({
      employeeId: "E-1044",
      requestedBy: "E-1044",
      hasOpenWork: true,
    });
    const snapshot = listErasureRequests();
    clearErasureForTesting();
    expect(erasureRequestById(req.id)).toBeNull();
    expect(restoreErasureRequests(snapshot)).toBe(1);
    expect(erasureRequestById(req.id)?.employeeId).toBe("E-1044");
  });
});
