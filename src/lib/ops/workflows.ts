/**
 * ASTROLABE — Workflow administration registry (flagship directive §8B).
 *
 * The journey map used to be code: editing it meant a deploy, and there was
 * no draft, no second pair of eyes, and no way back. This registry is the
 * administrative lifecycle around the SAME map shape the engine already
 * reads (`JourneyStep[]`):
 *
 *   draft → in_review → approved → published
 *                    ↘ rejected          ↘ (a later publish supersedes it;
 *   published → rolled_back               rollback re-publishes a prior one)
 *
 * Rules that make it an administration surface rather than a CRUD form:
 *  - a draft must pass the engine's own `lintMap` (cycles, unknown
 *    dependencies, missing targets/actors, unresolved policy refs) before it
 *    can be submitted — the same lint CI runs;
 *  - approval and publishing require a DIFFERENT human than the author
 *    (four-eyes): the person who wrote the change cannot approve it;
 *  - publishing supersedes the previously published version, which stays in
 *    the registry, immutable, so rollback is a re-publish of a known-good
 *    artefact rather than a reconstruction;
 *  - simulation runs the deterministic engine against a draft map over the
 *    synthetic pack WITHOUT publishing anything, so an administrator sees
 *    the band/signal consequences before asking for approval.
 *
 * Storage is the same in-memory prototype seam as the escalation/audit
 * stores. Publishing HOT-SWAPS the live map: `swapLiveSteps` replaces the
 * contents of the pack's `steps` array in place, so the next `assess()` /
 * `packData()` call in this process runs the published version, and
 * rollback swaps the prior version back. The swap is process-lifetime —
 * on restart both registry and live map revert to the pack map together,
 * until durable persistence (the documented Postgres swap point in
 * docs/enterprise) re-applies the published version on boot.
 */

import {
  employees as PACK_EMPLOYEES,
  policies as PACK_POLICIES,
  packStepsOriginal,
  restorePackSteps,
  swapLiveSteps,
  type Employee,
  type JourneyStep,
} from "@/lib/data/pack";
import { assess, packData, type EngineData } from "@/lib/engine/assess";
import { lintMap, snapshotMap, type MapLint } from "@/lib/engine/graph";
import { persistRecord } from "@/lib/persistence/durable";

export type WorkflowStatus =
  "draft" | "in_review" | "approved" | "published" | "rejected" | "superseded" | "rolled_back";

export interface WorkflowHistoryEntry {
  at: string;
  actor: string;
  action: string;
  detail: string;
}

export interface WorkflowVersion {
  id: string;
  label: string;
  status: WorkflowStatus;
  steps: JourneyStep[];
  /** Hash of the canonical map snapshot — the published artefact's identity. */
  snapshotHash: string;
  authorId: string;
  approverId: string | null;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
  supersedesId: string | null;
  history: WorkflowHistoryEntry[];
}

export interface WorkflowSimulation {
  ok: boolean;
  error?: string;
  lint: MapLint | null;
  employeesAssessed: number;
  bandDistribution: Record<string, number>;
  perEmployee: { employeeId: string; band: string; signalCodes: string[] }[];
}

const registry = new Map<string, WorkflowVersion>();
let sequence = 0;

export function listWorkflows(): WorkflowVersion[] {
  return [...registry.values()]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((w) => ({ ...w, steps: w.steps.map((s) => ({ ...s })), history: [...w.history] }));
}

export function workflowById(id: string): WorkflowVersion | null {
  const w = registry.get(id);
  return w ? { ...w, steps: w.steps.map((s) => ({ ...s })), history: [...w.history] } : null;
}

export function currentPublishedWorkflow(): WorkflowVersion | null {
  for (const w of registry.values()) if (w.status === "published") return workflowById(w.id);
  return null;
}

function requireWorkflow(id: string): WorkflowVersion {
  const w = registry.get(id);
  if (!w) throw new Error(`workflow_not_found: ${id}`);
  return w;
}

function stamp(w: WorkflowVersion, actor: string, action: string, detail: string, at: string) {
  w.updatedAt = at;
  w.history.push({ at, actor, action, detail });
  // Durable write-through (§9): every transition persists the whole version.
  persistRecord("workflow", w.id, w);
}

export function createWorkflowDraft(input: {
  authorId: string;
  label: string;
  steps?: JourneyStep[];
  nowIso?: string;
}): WorkflowVersion {
  if (!input.authorId) throw new Error("workflow_author_required: a named author is required");
  if (!input.label?.trim()) throw new Error("workflow_label_required: a label is required");
  const at = input.nowIso ?? new Date().toISOString();
  const steps = (input.steps ?? packStepsOriginal()).map((s) => ({
    ...s,
    dependsOn: [...s.dependsOn],
    policyRefs: [...s.policyRefs],
  }));
  sequence += 1;
  const w: WorkflowVersion = {
    id: `WF-${String(sequence).padStart(4, "0")}`,
    label: input.label,
    status: "draft",
    steps,
    snapshotHash: snapshotMap(steps),
    authorId: input.authorId,
    approverId: null,
    createdAt: at,
    updatedAt: at,
    publishedAt: null,
    supersedesId: null,
    history: [
      {
        at,
        actor: input.authorId,
        action: "created",
        detail: `Draft created from ${steps.length} steps.`,
      },
    ],
  };
  registry.set(w.id, w);
  persistRecord("workflow", w.id, w);
  return workflowById(w.id) as WorkflowVersion;
}

export function lintWorkflowSteps(steps: JourneyStep[]): MapLint {
  return lintMap(steps, PACK_POLICIES);
}

export function workflowLintOk(lint: MapLint): boolean {
  return (
    lint.duplicateStepKeys.length === 0 &&
    lint.unknownDependencies.length === 0 &&
    lint.missingTarget.length === 0 &&
    lint.missingActor.length === 0 &&
    lint.unresolvedPolicyRefs.length === 0 &&
    lint.cycles.length === 0
  );
}

export function submitWorkflow(id: string, actorId: string, nowIso?: string): WorkflowVersion {
  const w = requireWorkflow(id);
  if (w.status !== "draft") throw new Error(`workflow_not_draft: cannot submit from ${w.status}`);
  const lint = lintWorkflowSteps(w.steps);
  if (!workflowLintOk(lint)) {
    throw new Error(
      `workflow_lint_failed: ${JSON.stringify({
        duplicateStepKeys: lint.duplicateStepKeys,
        unknownDependencies: lint.unknownDependencies,
        cycles: lint.cycles,
      })}`,
    );
  }
  const at = nowIso ?? new Date().toISOString();
  w.status = "in_review";
  stamp(w, actorId, "submitted", "Submitted for review; map lint passed.", at);
  return workflowById(w.id) as WorkflowVersion;
}

function requireFourEyes(w: WorkflowVersion, approverId: string, action: string) {
  if (!approverId) throw new Error(`workflow_approver_required: ${action} needs a named approver`);
  if (approverId === w.authorId) {
    throw new Error("workflow_four_eyes: the author cannot approve their own workflow change");
  }
}

export function approveWorkflow(id: string, approverId: string, nowIso?: string): WorkflowVersion {
  const w = requireWorkflow(id);
  if (w.status !== "in_review")
    throw new Error(`workflow_not_in_review: cannot approve from ${w.status}`);
  requireFourEyes(w, approverId, "approval");
  const at = nowIso ?? new Date().toISOString();
  w.status = "approved";
  w.approverId = approverId;
  stamp(w, approverId, "approved", "Approved by a second human; ready to publish.", at);
  return workflowById(w.id) as WorkflowVersion;
}

export function rejectWorkflow(
  id: string,
  approverId: string,
  reason: string,
  nowIso?: string,
): WorkflowVersion {
  const w = requireWorkflow(id);
  if (w.status !== "in_review")
    throw new Error(`workflow_not_in_review: cannot reject from ${w.status}`);
  requireFourEyes(w, approverId, "rejection");
  if (!reason?.trim()) throw new Error("workflow_reject_reason_required: rejection needs a reason");
  const at = nowIso ?? new Date().toISOString();
  w.status = "rejected";
  w.approverId = approverId;
  stamp(w, approverId, "rejected", reason, at);
  return workflowById(w.id) as WorkflowVersion;
}

export function publishWorkflow(id: string, publisherId: string, nowIso?: string): WorkflowVersion {
  const w = requireWorkflow(id);
  if (w.status !== "approved")
    throw new Error(`workflow_not_approved: cannot publish from ${w.status}`);
  requireFourEyes(w, publisherId, "publishing");
  const at = nowIso ?? new Date().toISOString();
  for (const other of registry.values()) {
    if (other.status === "published" && other.id !== w.id) {
      w.supersedesId = other.id;
      other.status = "superseded";
      stamp(other, publisherId, "superseded", `Superseded by ${w.id}.`, at);
    }
  }
  w.status = "published";
  w.publishedAt = at;
  // Hot-swap: the live map every consumer reads now holds this version.
  swapLiveSteps(w.steps);
  stamp(
    w,
    publisherId,
    "published",
    "Published and swapped into the live map in this process.",
    at,
  );
  return workflowById(w.id) as WorkflowVersion;
}

/**
 * Rollback = re-publish a prior approved/published artefact. The version
 * that was live moves to `rolled_back` so the registry shows both the
 * decision and its reversal.
 */
export function rollbackWorkflow(id: string, actorId: string, nowIso?: string): WorkflowVersion {
  const target = requireWorkflow(id);
  if (!["published", "superseded", "approved"].includes(target.status)) {
    throw new Error(`workflow_not_rollbackable: ${id} is ${target.status}`);
  }
  requireFourEyes(target, actorId, "rollback");
  const at = nowIso ?? new Date().toISOString();
  for (const other of registry.values()) {
    if (other.status === "published" && other.id !== target.id) {
      other.status = "rolled_back";
      stamp(other, actorId, "rolled_back", `Rolled back in favour of ${target.id}.`, at);
    }
  }
  target.status = "published";
  target.publishedAt = at;
  // Rollback hot-swaps the prior version back into the live map.
  swapLiveSteps(target.steps);
  stamp(target, actorId, "rollback_published", "Re-published via rollback and swapped live.", at);
  return workflowById(target.id) as WorkflowVersion;
}

/**
 * Simulate a candidate map against the whole synthetic pack. A cyclic map
 * makes `assess` throw by design; simulation reports that as a failed
 * simulation rather than crashing the administration surface.
 */
export function simulateWorkflow(
  steps: JourneyStep[],
  opts?: { employeeList?: Employee[]; data?: EngineData; asOf?: Date | string },
): WorkflowSimulation {
  const lint = lintWorkflowSteps(steps);
  const employeeList = opts?.employeeList ?? PACK_EMPLOYEES;
  const base = opts?.data ?? packData();
  const asOf = opts?.asOf ? new Date(opts.asOf) : new Date("2024-10-19T10:00:00Z");
  const data: EngineData = { ...base, steps: steps.map((s) => ({ ...s })) };
  try {
    const perEmployee = employeeList.map((emp) => {
      const a = assess(emp, asOf, data);
      return {
        employeeId: emp.id,
        band: a.band,
        signalCodes: [...new Set(a.signals.map((s) => s.code))].sort(),
      };
    });
    const bandDistribution: Record<string, number> = {};
    for (const r of perEmployee) bandDistribution[r.band] = (bandDistribution[r.band] ?? 0) + 1;
    return {
      ok: workflowLintOk(lint),
      lint,
      employeesAssessed: perEmployee.length,
      bandDistribution,
      perEmployee,
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      lint,
      employeesAssessed: 0,
      bandDistribution: {},
      perEmployee: [],
    };
  }
}

/**
 * Boot restore: replace the registry with the durable versions and re-apply
 * the published one to the live map. Returns the published id, or null when
 * the pack map is the live one. Sequence resumes past the restored ids so a
 * post-restart draft can never collide with a restored version.
 */
export function restoreWorkflows(restored: WorkflowVersion[]): string | null {
  registry.clear();
  let maxSeq = 0;
  let published: WorkflowVersion | null = null;
  for (const w of restored) {
    registry.set(w.id, { ...w, steps: w.steps.map((s) => ({ ...s })), history: [...w.history] });
    const n = Number(w.id.replace(/^WF-/, ""));
    if (Number.isFinite(n) && n > maxSeq) maxSeq = n;
    if (w.status === "published") published = w;
  }
  sequence = maxSeq;
  if (published) {
    swapLiveSteps(published.steps);
    return published.id;
  }
  restorePackSteps();
  return null;
}

/**
 * Test/seed reset: clears the registry AND restores the pack-original live
 * map, so a hot-swapped map can never leak into another test or seed run.
 */
export function clearWorkflows(): void {
  registry.clear();
  sequence = 0;
  restorePackSteps();
}
