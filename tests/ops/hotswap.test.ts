import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  employees,
  packStepsOriginal,
  steps as liveSteps,
  type JourneyStep,
} from "../../src/lib/data/pack";
import { assess, packData } from "../../src/lib/engine/engine";
import { buildOpsDashboard } from "../../src/lib/ops/dashboard";
import {
  approveWorkflow,
  clearWorkflows,
  createWorkflowDraft,
  publishWorkflow,
  rollbackWorkflow,
  simulateWorkflow,
  submitWorkflow,
} from "../../src/lib/ops/workflows";
import { CLOCK } from "../engine/world";

/** The pack-original map, captured before any publish in this process. */
const ORIGINAL = packStepsOriginal();
const MARKER_KEY = ORIGINAL[0].key;

function markedSteps(targetHours: number, label: string): JourneyStep[] {
  return ORIGINAL.map((s) =>
    s.key === MARKER_KEY
      ? { ...s, targetHours, label, dependsOn: [...s.dependsOn], policyRefs: [...s.policyRefs] }
      : { ...s, dependsOn: [...s.dependsOn], policyRefs: [...s.policyRefs] },
  );
}

function publishMarked(targetHours: number, label: string): string {
  const wf = createWorkflowDraft({
    authorId: "ADMIN-A",
    label,
    steps: markedSteps(targetHours, label),
  });
  submitWorkflow(wf.id, "ADMIN-A");
  approveWorkflow(wf.id, "ADMIN-B");
  publishWorkflow(wf.id, "ADMIN-B");
  return wf.id;
}

beforeEach(() => clearWorkflows());
afterEach(() => clearWorkflows());

describe("hot-swap publishing", () => {
  test("publishing swaps the live map every consumer reads", () => {
    const originalTarget = ORIGINAL.find((s) => s.key === MARKER_KEY)?.targetHours;
    expect(packData().steps.find((s) => s.key === MARKER_KEY)?.targetHours).toBe(originalTarget);

    publishMarked(9999, "HOTSWAP MARKER");

    // packData() — the assess() default — and the pack's own `steps`
    // reference both see the published version immediately.
    expect(packData().steps.find((s) => s.key === MARKER_KEY)?.targetHours).toBe(9999);
    expect(liveSteps.find((s) => s.key === MARKER_KEY)?.label).toBe("HOTSWAP MARKER");

    // The assessor runs against the swapped map without throwing.
    const maria = employees.find((e) => e.id === "E-1042");
    if (!maria) throw new Error("pack employee missing");
    expect(assess(maria, CLOCK).employeeId).toBe("E-1042");
  });

  test("the operations dashboard reports the live published version", () => {
    expect(buildOpsDashboard({ asOf: CLOCK }).generatedFrom.publishedWorkflowId).toBeNull();
    const id = publishMarked(8888, "DASHBOARD MARKER");
    expect(buildOpsDashboard({ asOf: CLOCK }).generatedFrom.publishedWorkflowId).toBe(id);
  });

  test("rollback hot-swaps the prior version back", () => {
    const v1 = publishMarked(7777, "V1 MARKER");
    publishMarked(6666, "V2 MARKER");
    expect(liveSteps.find((s) => s.key === MARKER_KEY)?.targetHours).toBe(6666);

    rollbackWorkflow(v1, "ADMIN-B");
    expect(liveSteps.find((s) => s.key === MARKER_KEY)?.targetHours).toBe(7777);
    expect(liveSteps.find((s) => s.key === MARKER_KEY)?.label).toBe("V1 MARKER");
  });

  test("simulation never swaps the live map", () => {
    const sim = simulateWorkflow(markedSteps(5555, "SIM ONLY"));
    expect(sim.ok).toBe(true);
    expect(liveSteps.find((s) => s.key === MARKER_KEY)?.targetHours).not.toBe(5555);
  });

  test("clearWorkflows restores the pack-original map exactly", () => {
    publishMarked(4444, "TEMP MARKER");
    clearWorkflows();
    const restored = packData()
      .steps.map((s) => `${s.key}:${s.targetHours}`)
      .sort();
    const original = ORIGINAL.map((s) => `${s.key}:${s.targetHours}`).sort();
    expect(restored).toEqual(original);
  });
});
