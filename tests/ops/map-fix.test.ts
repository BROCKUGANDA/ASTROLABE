import { afterEach, describe, expect, test } from "bun:test";
import {
  clearProposalsForTesting,
  createProposal,
  decideProposal,
  listProposals,
  proposalById,
  proposalHistory,
  restoreProposals,
} from "../../src/lib/ops/map-fix";

afterEach(() => clearProposalsForTesting());

describe("journey-map fix proposals", () => {
  test("a proposal needs a reason and a known change type", () => {
    expect(() =>
      createProposal({
        requestRef: "SR-1",
        stepKey: "ob_kit_issued",
        changeType: "adjust_target",
        reason: "no",
        actor: "SO-1",
      }),
    ).toThrow(/reason/);
    expect(
      createProposal({
        requestRef: "SR-1",
        stepKey: "ob_kit_issued",
        changeType: "change_owner",
        reason: "IT never picks this up; Facilities owns the physical kit.",
        actor: "SO-1",
      }).id,
    ).toBe("MFP-0001");
  });

  test("accepting creates a draft and links it; the proposal is never published", () => {
    const p = createProposal({
      requestRef: "SR-2",
      stepKey: "ob_visa_application",
      changeType: "adjust_target",
      reason: "Visa takes 10 working days in practice, not 3.",
      actor: "SO-1",
    });
    const decided = decideProposal({
      id: p.id,
      decision: "accept",
      actor: "ADMIN-1",
      createDraft: () => "WF-0007",
    });
    expect(decided.status).toBe("accepted");
    expect(decided.workflowId).toBe("WF-0007");
    // Acceptance is not publication: the draft id is all that exists.
    expect(decided.decidedBy).toBe("ADMIN-1");
    expect(proposalHistory(p.id).map((h) => h.action)).toEqual([
      "proposed adjust_target",
      "accepted → draft WF-0007",
    ]);
  });

  test("a decided proposal cannot be decided twice", () => {
    const p = createProposal({
      requestRef: "SR-3",
      stepKey: "ob_badge_issued",
      changeType: "remove_step",
      reason: "The badge step is done by Facilities during the office visit.",
      actor: "SO-1",
    });
    decideProposal({ id: p.id, decision: "reject", note: "Not this quarter.", actor: "ADMIN-1" });
    expect(() =>
      decideProposal({
        id: p.id,
        decision: "accept",
        actor: "ADMIN-2",
        createDraft: () => "WF-0008",
      }),
    ).toThrow(/rejected/);
    expect(proposalById(p.id)?.status).toBe("rejected");
    expect(listProposals("rejected")).toHaveLength(1);
  });

  test("accepting without a draft factory is refused, not silently accepted", () => {
    const p = createProposal({
      requestRef: "SR-4",
      stepKey: "ob_training_booked",
      changeType: "add_step",
      reason: "A safety induction is missing before the training booking.",
      actor: "SO-1",
    });
    expect(() => decideProposal({ id: p.id, decision: "accept", actor: "ADMIN-1" })).toThrow(
      /draft/,
    );
    expect(proposalById(p.id)?.status).toBe("proposed");
  });

  test("the queue survives a restore from the durable backend", () => {
    const p = createProposal({
      requestRef: "SR-5",
      stepKey: "mb_release_handover",
      changeType: "reorder_dependency",
      reason: "Handover depends on access revocation, which is not modelled yet.",
      actor: "SO-1",
    });
    const snapshot = listProposals();
    clearProposalsForTesting();
    expect(listProposals()).toHaveLength(0);
    expect(restoreProposals(snapshot)).toBe(1);
    expect(proposalById(p.id)?.stepKey).toBe("mb_release_handover");
  });
});
