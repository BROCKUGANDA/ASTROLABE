import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  MobilityError,
  applyMobilityAction,
  clearMobilityCasesForTesting,
  createMobilityCase,
  knownPerson,
  listMobilityCases,
  mobilityCaseById,
  type MobilityActor,
  type MobilityCase,
} from "../../src/lib/mobility/cases";
import {
  clearNotificationsForTesting,
  emittedNotifications,
} from "../../src/lib/notifications/store";

const T0 = new Date("2024-10-19T10:00:00Z");
const EMPLOYEE_ID = "E-1046";
const employeeActor: MobilityActor = { id: EMPLOYEE_ID, role: "employee" };
const hrbpActor: MobilityActor = { id: "HRBP-1", role: "hrbp" };
const adminActor: MobilityActor = { id: "ADMIN-A", role: "admin" };

function newCase(overrides: Partial<Parameters<typeof createMobilityCase>[0]> = {}): MobilityCase {
  return createMobilityCase({
    employeeId: EMPLOYEE_ID,
    toRole: "Senior Analyst",
    toDepartment: "Strategy",
    toLocation: "DXB",
    targetDate: "2024-12-01",
    reason: "Internal move requested by the employee.",
    actor: employeeActor,
    now: T0,
    ...overrides,
  });
}

function act(
  id: string,
  action: Parameters<typeof applyMobilityAction>[1],
  actor: MobilityActor,
  options: Parameters<typeof applyMobilityAction>[3] = {},
) {
  return applyMobilityAction(id, action, actor, { now: T0, ...options });
}

/** The actor who may attach documents: the creator, with their real role. */
function creatorActor(c: MobilityCase): MobilityActor {
  return c.createdBy === EMPLOYEE_ID ? employeeActor : { id: c.createdBy, role: "hrbp" };
}

/** Attach and verify every required document, then submit. */
function submit(c: MobilityCase): MobilityCase {
  for (const doc of c.documents.filter((d) => d.required)) {
    act(c.id, "attach_document", creatorActor(c), {
      documentId: doc.id,
      fileName: `${doc.id}.pdf`,
    });
  }
  return act(c.id, "submit", creatorActor(c));
}

function completeTask(id: string, taskId: string, actor: MobilityActor): MobilityCase {
  const c = mobilityCaseById(id)!;
  const task = c.tasks.find((t) => t.id === taskId)!;
  const owner: MobilityActor = knownPerson(task.primaryOwnerId)
    ? { id: task.primaryOwnerId, role: actor.role }
    : actor;
  act(id, "start_task", owner, { taskId });
  return act(id, "complete_task", owner, { taskId });
}

/** Drive a case to `hrbp_coordination` with the gating tasks done. */
function driveToApproval(c: MobilityCase): MobilityCase {
  submit(c);
  act(c.id, "start_eligibility_review", hrbpActor);
  act(c.id, "complete_eligibility", hrbpActor);
  completeTask(c.id, "originating_manager_release", hrbpActor);
  completeTask(c.id, "receiving_manager_acceptance", hrbpActor);
  completeTask(c.id, "hrbp_coordination", hrbpActor);
  completeTask(c.id, "learning_qualification", hrbpActor);
  return mobilityCaseById(c.id)!;
}

beforeEach(() => {
  clearMobilityCasesForTesting();
  clearNotificationsForTesting();
});
afterEach(() => clearNotificationsForTesting());

describe("mobility case construction", () => {
  test("a draft is derived from the record with named owners and a due date per task", () => {
    const c = newCase();
    expect(c.status).toBe("draft");
    expect(c.ref).toBe("MOB-0001");
    expect(c.fromLocation).toBe("DXB");
    expect(c.tasks.length).toBe(7);
    for (const task of c.tasks) {
      expect(knownPerson(task.primaryOwnerId)).not.toBeNull();
      expect(knownPerson(task.backupOwnerId)).not.toBeNull();
      expect(task.primaryOwnerId).not.toBe(task.backupOwnerId);
      expect(new Date(task.dueAt).getTime()).toBeGreaterThanOrEqual(T0.getTime());
    }
    // Eligibility is process facts only: no performance or suitability check.
    expect(c.eligibility.map((e) => e.id)).toEqual([
      "manager_assigned",
      "hrbp_assigned",
      "target_date",
      "location_change_documents",
    ]);
  });

  test("a missing target date leaves eligibility pending, not passed", () => {
    const c = newCase({ targetDate: null });
    expect(c.eligibility.find((e) => e.id === "target_date")?.status).toBe("pending");
  });

  test("a location change requires relocation documents", () => {
    const c = newCase({ toLocation: "AUH" });
    expect(c.documents.map((d) => d.id)).toContain("relocation_approval");
    expect(c.eligibility.find((e) => e.id === "location_change_documents")?.status).toBe("pending");
  });
});

describe("submission and eligibility", () => {
  test("an incomplete submission is refused with the exact missing documents", () => {
    const c = newCase();
    try {
      act(c.id, "submit", employeeActor);
      throw new Error("expected refusal");
    } catch (err) {
      expect(err).toBeInstanceOf(MobilityError);
      const e = err as MobilityError;
      expect(e.code).toBe("incomplete_submission");
      expect((e.details as { missing: { id: string }[] }).missing.map((m) => m.id)).toEqual([
        "transfer_form",
        "manager_endorsement",
      ]);
    }
    expect(mobilityCaseById(c.id)!.status).toBe("draft");
  });

  test("eligibility cannot be confirmed while a check is pending", () => {
    const c = newCase({ targetDate: null });
    for (const doc of c.documents.filter((d) => d.required)) {
      act(c.id, "attach_document", employeeActor, { documentId: doc.id, fileName: "f.pdf" });
    }
    act(c.id, "submit", employeeActor);
    act(c.id, "start_eligibility_review", hrbpActor);
    expect(() => act(c.id, "complete_eligibility", hrbpActor)).toThrow(/target date/i);
  });

  test("only HR reviews eligibility, and the employee cannot approve", () => {
    const c = newCase();
    for (const doc of c.documents.filter((d) => d.required)) {
      act(c.id, "attach_document", employeeActor, { documentId: doc.id, fileName: "f.pdf" });
    }
    act(c.id, "submit", employeeActor);
    expect(() => act(c.id, "start_eligibility_review", employeeActor)).toThrow(/Only HR/);
    act(c.id, "start_eligibility_review", hrbpActor);
    expect(() => act(c.id, "approve", employeeActor)).toThrow(/Only HR/);
  });

  test("verifying the relocation approval clears the location check", () => {
    const c = newCase({ toLocation: "AUH" });
    act(c.id, "attach_document", employeeActor, {
      documentId: "relocation_approval",
      fileName: "relocation.pdf",
    });
    act(c.id, "verify_document", hrbpActor, { documentId: "relocation_approval" });
    expect(
      mobilityCaseById(c.id)!.eligibility.find((e) => e.id === "location_change_documents")?.status,
    ).toBe("pass");
  });
});

describe("orchestration", () => {
  test("a full move runs from draft to completed, with every task owned", () => {
    const c = newCase();
    const approved = driveToApproval(c);
    expect(approved.status).toBe("hrbp_coordination");

    // The case creator may not approve their own move.
    const approvedCase = act(c.id, "approve", hrbpActor, { note: "Approved after checks." });
    expect(approvedCase.status).toBe("approved");
    expect(approvedCase.approvals[0].actor).toBe("HRBP-1");
    expect(approvedCase.approvedAt).toBe(T0.toISOString());

    act(c.id, "start_move", hrbpActor);
    expect(() => act(c.id, "complete", hrbpActor)).toThrow(/Every task/);

    for (const taskId of ["it_access_profile", "payroll_transfer", "asset_return"]) {
      completeTask(c.id, taskId, hrbpActor);
    }
    const completed = act(c.id, "complete", hrbpActor);
    expect(completed.status).toBe("completed");
    expect(completed.tasks.every((t) => t.status === "done")).toBe(true);
    expect(completed.completedAt).toBe(T0.toISOString());
    expect(completed.history.length).toBeGreaterThan(15);
  });

  test("four-eyes: the human who opened the case cannot approve it", () => {
    const c = newCase({ actor: hrbpActor });
    driveToApproval(c);
    expect(() => act(c.id, "approve", { id: "HRBP-1", role: "hrbp" }, { note: "self" })).toThrow(
      /four_eyes/,
    );
    const approved = act(c.id, "approve", adminActor, { note: "Second pair of eyes." });
    expect(approved.status).toBe("approved");
  });

  test("a task cannot run before its stage, and only its owners may close it", () => {
    const c = newCase();
    expect(() => act(c.id, "start_task", hrbpActor, { taskId: "it_access_profile" })).toThrow(
      /cannot run while the case is draft/,
    );

    const submitted = submit(c);
    const task = submitted.tasks.find((t) => t.id === "originating_manager_release")!;
    expect(() =>
      act(c.id, "start_task", { id: "O-IT-2", role: "service_owner" }, { taskId: task.id }),
    ).toThrow(/owned by/);
  });

  test("reassignment names two different known humans and keeps history", () => {
    const c = newCase();
    const changed = act(c.id, "reassign_task", hrbpActor, {
      taskId: "it_access_profile",
      primaryOwnerId: "O-IT-2",
      backupOwnerId: "O-IT-1",
      note: "Primary on leave.",
    });
    const task = changed.tasks.find((t) => t.id === "it_access_profile")!;
    expect(task.primaryOwnerId).toBe("O-IT-2");
    expect(task.backupOwnerId).toBe("O-IT-1");
    expect(task.reassignCount).toBe(1);
    expect(changed.reassignCount).toBe(1);
    expect(changed.history.at(-1)?.action).toBe("task_reassigned");

    expect(() =>
      act(c.id, "reassign_task", hrbpActor, {
        taskId: "it_access_profile",
        primaryOwnerId: "O-IT-2",
        backupOwnerId: "O-IT-2",
        note: "same",
      }),
    ).toThrow(/different people/);
    expect(() =>
      act(c.id, "reassign_task", hrbpActor, {
        taskId: "it_access_profile",
        primaryOwnerId: "NOBODY",
        backupOwnerId: "O-IT-1",
        note: "unknown",
      }),
    ).toThrow(/known person/);
  });

  test("an employee response revises the target date and closes the loop", () => {
    // Draft with missing documents: the response is kept, the case stays open.
    const c = newCase();
    const partial = act(c.id, "respond", employeeActor, {
      note: "My target date moved.",
      targetDate: "2024-12-15",
    });
    expect(partial.status).toBe("draft");
    expect(partial.targetDate).toBe("2024-12-15");
    expect(partial.history.at(-1)?.detail).toContain("still open");

    // Once the documents exist, the same response hands the case back to review.
    for (const doc of partial.documents.filter((d) => d.required)) {
      act(c.id, "attach_document", employeeActor, { documentId: doc.id, fileName: "f.pdf" });
    }
    const resubmitted = act(c.id, "respond", employeeActor, { note: "Documents attached." });
    expect(resubmitted.status).toBe("submitted");
    expect(resubmitted.history.at(-1)?.detail).toContain("resubmitted");
  });

  test("a response refuses a past target date and someone else's case", () => {
    const c = newCase();
    expect(() =>
      act(c.id, "respond", employeeActor, { note: "x", targetDate: "2024-01-01" }),
    ).toThrow(/future/);
    expect(() => act(c.id, "respond", { id: "E-1052", role: "employee" }, { note: "x" })).toThrow(
      /Only the employee/,
    );
  });

  test("return carries a reason and can be resubmitted", () => {
    const c = newCase();
    submit(c);
    act(c.id, "start_eligibility_review", hrbpActor);
    expect(() => act(c.id, "return", hrbpActor, { note: "" })).toThrow(/reason/);
    const returned = act(c.id, "return", hrbpActor, {
      note: "Target date clashes with payroll cutoff.",
    });
    expect(returned.status).toBe("returned");
    expect(returned.approvals.at(-1)?.decision).toBe("returned");
    const resubmitted = act(c.id, "submit", employeeActor);
    expect(resubmitted.status).toBe("submitted");
  });

  test("a cancelled case is out of scope for further work", () => {
    const c = newCase();
    const cancelled = act(c.id, "cancel", employeeActor, { note: "Employee withdrew." });
    expect(cancelled.status).toBe("cancelled");
    expect(() => act(c.id, "start_eligibility_review", hrbpActor)).toThrow(/cancelled/);
  });
});

describe("governed notifications", () => {
  test("an approval reaches the employee, and a reassignment reaches the new owner", () => {
    const c = newCase();
    driveToApproval(c);
    act(c.id, "approve", hrbpActor, { note: "Approved after checks." });
    expect(emittedNotifications(EMPLOYEE_ID).some((n) => /approved/i.test(n.title))).toBe(true);

    act(c.id, "reassign_task", hrbpActor, {
      taskId: "payroll_transfer",
      primaryOwnerId: "O-PAY-1",
      backupOwnerId: "O-HR-1",
      note: "Payroll lead changed.",
    });
    const owner = emittedNotifications("O-PAY-1");
    expect(owner.some((n) => /assigned to you/i.test(n.title))).toBe(true);
    expect(owner.find((n) => /assigned to you/i.test(n.title))?.body).toContain(
      "Payroll lead changed.",
    );
  });

  test("a return tells the employee the reason instead of waiting for them to reopen the case", () => {
    const c = newCase();
    submit(c);
    act(c.id, "start_eligibility_review", hrbpActor);
    act(c.id, "return", hrbpActor, { note: "Please confirm your target date." });
    const held = emittedNotifications(EMPLOYEE_ID).find((n) => /needs attention/i.test(n.title));
    expect(held?.body).toContain("Please confirm your target date.");
  });

  test("the delivery policy still governs: an employee who opted out is not pinged", async () => {
    const { updatePreferences, pendingDigestItems } =
      await import("../../src/lib/notifications/store");
    updatePreferences(EMPLOYEE_ID, { categories: { journey: false } });
    const c = newCase();
    driveToApproval(c);
    act(c.id, "approve", hrbpActor);
    expect(emittedNotifications(EMPLOYEE_ID).some((n) => /approved/i.test(n.title))).toBe(false);
    // Held, not dropped.
    expect(pendingDigestItems(EMPLOYEE_ID).length).toBe(1);
  });
});

describe("store", () => {
  test("lists by employee and status and survives copies", () => {
    const a = newCase();
    newCase({ employeeId: "E-1052", actor: hrbpActor });
    expect(listMobilityCases({ employeeId: EMPLOYEE_ID }).length).toBe(1);
    expect(listMobilityCases().length).toBe(2);
    const copy = mobilityCaseById(a.id)!;
    copy.tasks[0].status = "done";
    expect(mobilityCaseById(a.id)!.tasks[0].status).toBe("pending");
  });
});
