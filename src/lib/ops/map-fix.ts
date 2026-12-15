/**
 * ASTROLABE — Journey-map fix proposal queue (PRD §11-217).
 *
 * A service owner works a ticket, sees that the journey map itself is wrong
 * (a target that is too tight, an owner group that never picks up, a missing
 * prerequisite) and proposes a fix. They cannot edit the map: publishing is
 * an admin action that needs four eyes in the workflow registry. So the
 * proposal lands here, in a review queue, and an administrator decides.
 *
 *   proposed → accepted (turned into a workflow draft) | rejected
 *
 * The queue is deliberately small and strict:
 *  - a proposal names the step and the kind of change, with a reason;
 *  - only an admin can accept or reject;
 *  - accepting produces a DRAFT workflow version (never a publish): the
 *    draft still has to be submitted, approved by a second human and
 *    published through the registry's own lifecycle.
 *
 * Write-through via the durable seam, like every other store.
 */

import { persistRecord } from "@/lib/persistence/durable";

export const CHANGE_TYPES = [
  "adjust_target",
  "change_owner",
  "add_step",
  "remove_step",
  "reorder_dependency",
] as const;
export type ChangeType = (typeof CHANGE_TYPES)[number];

export type ProposalStatus = "proposed" | "accepted" | "rejected";

export interface MapFixProposal {
  id: string;
  requestRef: string;
  stepKey: string;
  changeType: ChangeType;
  reason: string;
  /** Who proposed it, and who decided. */
  proposedBy: string;
  decidedBy: string | null;
  decisionNote: string | null;
  status: ProposalStatus;
  /** The workflow draft created when accepted. */
  workflowId: string | null;
  createdAt: string;
  decidedAt: string | null;
}

export interface ProposalHistoryEntry {
  at: string;
  actor: string;
  action: string;
}

const proposals = new Map<string, MapFixProposal>();
const history = new Map<string, ProposalHistoryEntry[]>();
let sequence = 0;

function record(entry: ProposalHistoryEntry & { id: string }): void {
  const list = history.get(entry.id) ?? [];
  list.push({ at: entry.at, actor: entry.actor, action: entry.action });
  history.set(entry.id, list);
}

export function listProposals(status?: ProposalStatus): MapFixProposal[] {
  const all = [...proposals.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (status ? all.filter((p) => p.status === status) : all).map((p) => ({ ...p }));
}

export function proposalById(id: string): MapFixProposal | null {
  const p = proposals.get(id);
  return p ? { ...p } : null;
}

export function proposalHistory(id: string): ProposalHistoryEntry[] {
  return [...(history.get(id) ?? [])];
}

export interface CreateProposalInput {
  requestRef: string;
  stepKey: string;
  changeType: ChangeType;
  reason: string;
  actor: string;
}

export function createProposal(input: CreateProposalInput, nowIso?: string): MapFixProposal {
  if (!input.requestRef.trim()) throw new Error("requestRef is required");
  if (!input.stepKey.trim()) throw new Error("stepKey is required");
  if (!CHANGE_TYPES.includes(input.changeType)) throw new Error("unknown change type");
  if (input.reason.trim().length < 5)
    throw new Error("a reason of at least 5 characters is required");

  sequence += 1;
  const at = nowIso ?? new Date().toISOString();
  const proposal: MapFixProposal = {
    id: `MFP-${String(sequence).padStart(4, "0")}`,
    requestRef: input.requestRef,
    stepKey: input.stepKey,
    changeType: input.changeType,
    reason: input.reason.trim(),
    proposedBy: input.actor,
    decidedBy: null,
    decisionNote: null,
    status: "proposed",
    workflowId: null,
    createdAt: at,
    decidedAt: null,
  };
  proposals.set(proposal.id, proposal);
  record({ id: proposal.id, at, actor: input.actor, action: `proposed ${input.changeType}` });
  persistRecord("map_fix", proposal.id, proposal);
  return { ...proposal };
}

export interface DecisionInput {
  id: string;
  decision: "accept" | "reject";
  note?: string;
  actor: string;
  /** Called on accept to create the draft; returns its id. */
  createDraft?: (proposal: MapFixProposal) => string;
  nowIso?: string;
}

export function decideProposal(input: DecisionInput): MapFixProposal {
  const proposal = proposals.get(input.id);
  if (!proposal) throw new Error(`proposal_not_found: ${input.id}`);
  if (proposal.status !== "proposed") {
    throw new Error(`proposal_already_${proposal.status}`);
  }
  const at = input.nowIso ?? new Date().toISOString();

  if (input.decision === "accept") {
    if (!input.createDraft) throw new Error("accept requires a draft factory");
    const workflowId = input.createDraft(proposal);
    proposal.status = "accepted";
    proposal.workflowId = workflowId;
    record({ id: proposal.id, at, actor: input.actor, action: `accepted → draft ${workflowId}` });
  } else {
    proposal.status = "rejected";
    record({ id: proposal.id, at, actor: input.actor, action: "rejected" });
  }
  proposal.decidedBy = input.actor;
  proposal.decisionNote = input.note?.trim() || null;
  proposal.decidedAt = at;
  persistRecord("map_fix", proposal.id, proposal);
  return { ...proposal };
}

export function restoreProposals(restored: MapFixProposal[]): number {
  proposals.clear();
  for (const p of restored) proposals.set(p.id, { ...p });
  sequence = Math.max(sequence, restored.length);
  return proposals.size;
}

export function clearProposalsForTesting(): void {
  proposals.clear();
  history.clear();
  sequence = 0;
}
