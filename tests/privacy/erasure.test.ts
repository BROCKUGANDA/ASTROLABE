import { afterEach, describe, expect, test } from "bun:test";
import {
  classifyErasure,
  clearErasureForTesting,
  createErasureRequest,
  erasureRequestById,
  listErasureRequests,
  restoreErasureRequests,
} from "../../src/lib/privacy/retention";

afterEach(() => clearErasureForTesting());

describe("erasure requests", () => {
  test("a retained class says why and until when; the audit chain is never erased", () => {
    const classes = classifyErasure(false);
    const audit = classes.find((c) => c.recordClass === "auditChain");
    expect(audit?.outcome).toBe("retained");
    expect(audit?.reason).toContain("legal obligation");
    expect(audit?.retainedUntil).toBe("7 years");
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
