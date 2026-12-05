import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { steps as PACK_STEPS, type JourneyStep } from "../../src/lib/data/pack";
import {
  approveWorkflow,
  clearWorkflows,
  createWorkflowDraft,
  currentPublishedWorkflow,
  publishWorkflow,
  rejectWorkflow,
  rollbackWorkflow,
  simulateWorkflow,
  submitWorkflow,
} from "../../src/lib/ops/workflows";

function cloneSteps(): JourneyStep[] {
  return PACK_STEPS.map((s) => ({
    ...s,
    dependsOn: [...s.dependsOn],
    policyRefs: [...s.policyRefs],
  }));
}

function cyclicSteps(): JourneyStep[] {
  const steps = cloneSteps();
  const first = steps[0];
  const second = steps.find((s) => s.key !== first.key && s.journeyType === first.journeyType);
  if (!second) throw new Error("test setup: need two steps in one journey");
  first.dependsOn = [second.key];
  second.dependsOn = [first.key];
  return steps;
}

beforeEach(() => clearWorkflows());
afterEach(() => clearWorkflows());

describe("workflow registry lifecycle", () => {
  test("draft → review → approve → publish, with four-eyes enforced", () => {
    const wf = createWorkflowDraft({
      authorId: "ADMIN-A",
      label: "Map tweak",
      steps: cloneSteps(),
    });
    expect(wf.status).toBe("draft");
    expect(currentPublishedWorkflow()).toBeNull();

    submitWorkflow(wf.id, "ADMIN-A");
    expect(() => approveWorkflow(wf.id, "ADMIN-A")).toThrow(/four_eyes/);

    approveWorkflow(wf.id, "ADMIN-B");
    expect(() => publishWorkflow(wf.id, "ADMIN-A")).toThrow(/four_eyes/);

    const published = publishWorkflow(wf.id, "ADMIN-B");
    expect(published.status).toBe("published");
    expect(published.publishedAt).not.toBeNull();
    expect(currentPublishedWorkflow()?.id).toBe(wf.id);
  });

  test("publishing a second version supersedes the first; rollback restores it", () => {
    const v1 = createWorkflowDraft({ authorId: "ADMIN-A", label: "v1", steps: cloneSteps() });
    submitWorkflow(v1.id, "ADMIN-A");
    approveWorkflow(v1.id, "ADMIN-B");
    publishWorkflow(v1.id, "ADMIN-B");

    const v2 = createWorkflowDraft({ authorId: "ADMIN-A", label: "v2", steps: cloneSteps() });
    submitWorkflow(v2.id, "ADMIN-A");
    approveWorkflow(v2.id, "ADMIN-B");
    publishWorkflow(v2.id, "ADMIN-B");

    expect(currentPublishedWorkflow()?.id).toBe(v2.id);

    const rolled = rollbackWorkflow(v1.id, "ADMIN-B");
    expect(rolled.status).toBe("published");
    expect(currentPublishedWorkflow()?.id).toBe(v1.id);
  });

  test("rejection needs a reason and a second human", () => {
    const wf = createWorkflowDraft({ authorId: "ADMIN-A", label: "bad idea", steps: cloneSteps() });
    submitWorkflow(wf.id, "ADMIN-A");
    expect(() => rejectWorkflow(wf.id, "ADMIN-B", "")).toThrow(/reason/);
    expect(() => rejectWorkflow(wf.id, "ADMIN-A", "no")).toThrow(/four_eyes/);
    const rejected = rejectWorkflow(wf.id, "ADMIN-B", "Breaks visa ownership.");
    expect(rejected.status).toBe("rejected");
  });

  test("a cyclic map fails lint at submit time, loudly", () => {
    const wf = createWorkflowDraft({ authorId: "ADMIN-A", label: "cycle", steps: cyclicSteps() });
    expect(() => submitWorkflow(wf.id, "ADMIN-A")).toThrow(/workflow_lint_failed/);
  });

  test("unknown transitions are refused, not silently applied", () => {
    const wf = createWorkflowDraft({ authorId: "ADMIN-A", label: "order", steps: cloneSteps() });
    expect(() => approveWorkflow(wf.id, "ADMIN-B")).toThrow(/not_in_review/);
    expect(() => publishWorkflow(wf.id, "ADMIN-B")).toThrow(/not_approved/);
  });
});

describe("workflow simulation", () => {
  test("the pack map simulates cleanly over the whole synthetic pack", () => {
    const sim = simulateWorkflow(cloneSteps());
    expect(sim.ok).toBe(true);
    expect(sim.lint?.cycles).toEqual([]);
    expect(sim.employeesAssessed).toBe(14);
    const bandSum = Object.values(sim.bandDistribution).reduce((a, b) => a + b, 0);
    expect(bandSum).toBe(14);
    expect(sim.perEmployee.every((r) => r.employeeId.length > 0)).toBe(true);
  });

  test("a cyclic candidate reports failure instead of throwing", () => {
    const sim = simulateWorkflow(cyclicSteps());
    expect(sim.ok).toBe(false);
    expect(sim.perEmployee).toEqual([]);
    expect(sim.error ?? "").toMatch(/cycle/i);
  });

  test("simulation does not publish or mutate the registry", () => {
    simulateWorkflow(cloneSteps());
    expect(currentPublishedWorkflow()).toBeNull();
  });
});
