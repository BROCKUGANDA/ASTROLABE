/**
 * ASTROLABE — Internal mobility case orchestration (flagship directive §5).
 *
 * The mobility journey map says WHAT has to happen (transfer signed, handover,
 * access, payroll, training, dual reporting). This module is the case around
 * it: who is moving where, whether they are eligible, which documents exist,
 * which human owns each task, what was approved, and what changed after a
 * reassignment. It never scores the person and never decides who deserves a
 * move: eligibility checks are process facts (manager assigned, documents
 * present, target date valid), and every employment decision is an explicit
 * human approval recorded with its actor.
 *
 * Lifecycle:
 *   draft → submitted → eligibility_review → manager_release →
 *   manager_acceptance → hrbp_coordination → approved → in_progress → completed
 *   any active state → returned (with a reason) → submitted again
 *   draft/submitted/returned → cancelled
 *
 * Guarantees:
 *  - Incomplete submissions are refused with the exact missing items, not a
 *    generic error.
 *  - Tasks are owned by a named primary AND a named backup; a task cannot be
 *    reassigned to an unknown person or to the same person twice.
 *  - Approval requires a different human from the case creator (four-eyes).
 *  - Every transition appends to the case history; the API also writes the
 *    platform audit row.
 *  - Cases are persisted through the same durable journal as the other stores.
 */

import { addWorkingHours, calendarFor } from "@/lib/engine/calendar";
import { engineNow } from "@/lib/engine/clock";
import { employees, hrbps, managers, owners, type Employee, type Location } from "@/lib/data/pack";
import { GROUP_OWNERS, HRBP_ROTATION } from "@/lib/requests/directory";
import type { ActorRole } from "@/lib/privacy/audit";
import { persistRecord } from "@/lib/persistence/durable";
import {
  deliverNotification,
  type NotificationCategory,
  type NotificationPriority,
  type NotificationType,
} from "@/lib/notifications/store";

/* ────────────────────────────────────────────
   Types
   ──────────────────────────────────────────── */

export type MobilityCaseStatus =
  | "draft"
  | "submitted"
  | "eligibility_review"
  | "manager_release"
  | "manager_acceptance"
  | "hrbp_coordination"
  | "approved"
  | "in_progress"
  | "completed"
  | "returned"
  | "cancelled";

/** Happy-path order, used for progress and "may this task run yet". */
export const MOBILITY_FLOW: MobilityCaseStatus[] = [
  "draft",
  "submitted",
  "eligibility_review",
  "manager_release",
  "manager_acceptance",
  "hrbp_coordination",
  "approved",
  "in_progress",
  "completed",
];

export type CheckStatus = "pending" | "pass" | "fail" | "waived";

export interface EligibilityCheck {
  id: string;
  label: string;
  status: CheckStatus;
  detail: string;
  /** Where the fact comes from: the record, the map or a policy. */
  source: string;
  waivedBy?: string;
  waivedReason?: string;
}

export type DocumentStatus = "missing" | "uploaded" | "verified" | "rejected";

export interface CaseDocument {
  id: string;
  label: string;
  required: boolean;
  status: DocumentStatus;
  /** Metadata only: this build has no binary document store. */
  fileName: string | null;
  uploadedAt: string | null;
  verifiedBy: string | null;
  note: string | null;
}

export type TaskStatus = "pending" | "in_progress" | "done" | "blocked";

export interface CaseTask {
  id: string;
  label: string;
  stage: MobilityCaseStatus;
  ownerGroup: string;
  primaryOwnerId: string;
  backupOwnerId: string;
  slaHours: number;
  dueAt: string;
  status: TaskStatus;
  startedAt: string | null;
  completedAt: string | null;
  completedBy: string | null;
  reassignCount: number;
}

export interface CaseApproval {
  id: string;
  decision: "approved" | "rejected" | "returned";
  actor: string;
  at: string;
  note: string;
}

export interface CaseHistoryEntry {
  at: string;
  actor: string;
  action: string;
  detail: string;
}

export interface MobilityCase {
  id: string;
  ref: string;
  employeeId: string;
  employeeName: string;
  createdBy: string;
  fromRole: string;
  toRole: string;
  fromDepartment: string;
  toDepartment: string;
  fromLocation: Location;
  toLocation: Location;
  targetDate: string | null;
  reason: string;
  status: MobilityCaseStatus;
  eligibility: EligibilityCheck[];
  documents: CaseDocument[];
  tasks: CaseTask[];
  approvals: CaseApproval[];
  history: CaseHistoryEntry[];
  reassignCount: number;
  createdAt: string;
  updatedAt: string;
  submittedAt: string | null;
  approvedAt: string | null;
  completedAt: string | null;
}

export interface MobilityActor {
  id: string;
  role: ActorRole;
}

export class MobilityError extends Error {
  constructor(
    readonly code: "not_found" | "forbidden" | "conflict" | "validation" | "incomplete_submission",
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "MobilityError";
  }
}

/* ────────────────────────────────────────────
   Store
   ──────────────────────────────────────────── */

const cases = new Map<string, MobilityCase>();
let sequence = 0;

const ACTIVE_STATUSES: MobilityCaseStatus[] = [
  "draft",
  "submitted",
  "eligibility_review",
  "manager_release",
  "manager_acceptance",
  "hrbp_coordination",
  "approved",
  "in_progress",
  "returned",
];

function copyCase(c: MobilityCase): MobilityCase {
  return {
    ...c,
    eligibility: c.eligibility.map((x) => ({ ...x })),
    documents: c.documents.map((x) => ({ ...x })),
    tasks: c.tasks.map((x) => ({ ...x })),
    approvals: c.approvals.map((x) => ({ ...x })),
    history: c.history.map((x) => ({ ...x })),
  };
}

function requireCase(id: string): MobilityCase {
  const c = cases.get(id);
  if (!c) throw new MobilityError("not_found", `Mobility case ${id} does not exist.`);
  return c;
}

function stageIndex(status: MobilityCaseStatus): number {
  return MOBILITY_FLOW.indexOf(status);
}

function isActive(status: MobilityCaseStatus): boolean {
  return ACTIVE_STATUSES.includes(status);
}

function employeeById(id: string): Employee {
  const employee = employees.find((e) => e.id === id);
  if (!employee) throw new MobilityError("not_found", `Employee ${id} does not exist.`);
  return employee;
}

/** Named humans the case may route to: owners, HRBPs and managers. */
export function knownPerson(id: string): { id: string; name: string; role: string } | null {
  const owner = owners.find((o) => o.id === id);
  if (owner) return { id: owner.id, name: owner.name, role: owner.role };
  const hrbp = hrbps.find((h) => h.id === id);
  if (hrbp) return { id: hrbp.id, name: hrbp.name, role: "HR Business Partner" };
  const manager = managers.find((m) => m.id === id);
  if (manager) return { id: manager.id, name: manager.name, role: "Manager" };
  return null;
}

function requirePerson(id: string, field: string): string {
  if (!knownPerson(id)) {
    throw new MobilityError("validation", `${field} must name a known person, got "${id}".`);
  }
  return id;
}

export interface CasePerson {
  id: string;
  name: string;
  role: string;
}

/**
 * Named people referenced by a case (owners, backups, approvers, creator), so
 * a client can render "with Fatima" instead of an opaque id.
 */
export function casePeople(c: MobilityCase): Record<string, CasePerson> {
  const ids = new Set<string>([c.createdBy]);
  for (const t of c.tasks) {
    ids.add(t.primaryOwnerId);
    ids.add(t.backupOwnerId);
  }
  for (const a of c.approvals) ids.add(a.actor);
  const out: Record<string, CasePerson> = {};
  for (const id of ids) {
    const employee = employees.find((e) => e.id === id);
    const known = knownPerson(id);
    out[id] = employee
      ? { id, name: employee.displayName, role: "Employee" }
      : known
        ? { id, name: known.name, role: known.role }
        : { id, name: id, role: "case participant" };
  }
  return out;
}

/* ────────────────────────────────────────────
   Case construction
   ──────────────────────────────────────────── */

function eligibilityFor(
  employee: Employee,
  toLocation: Location,
  targetDate: string | null,
  now: Date,
): EligibilityCheck[] {
  const targetValid =
    targetDate !== null &&
    !Number.isNaN(new Date(targetDate).getTime()) &&
    new Date(targetDate) > now;
  return [
    {
      id: "manager_assigned",
      label: "Manager of record assigned",
      status: employee.managerId ? "pass" : "fail",
      detail: employee.managerId
        ? `Originating manager ${knownPerson(employee.managerId)?.name ?? employee.managerId}.`
        : "No manager on the employee record; a release cannot be requested.",
      source: "employee record",
    },
    {
      id: "hrbp_assigned",
      label: "HR business partner assigned",
      status: employee.hrbpId ? "pass" : "fail",
      detail: employee.hrbpId
        ? `HRBP ${knownPerson(employee.hrbpId)?.name ?? employee.hrbpId} coordinates the case.`
        : "No HRBP on the employee record; coordination has no named owner.",
      source: "employee record",
    },
    {
      id: "target_date",
      label: "Target date is set and in the future",
      status: targetDate === null ? "pending" : targetValid ? "pass" : "fail",
      detail:
        targetDate === null
          ? "A target date is required before eligibility can be confirmed."
          : targetValid
            ? `Target ${targetDate}.`
            : `Target ${targetDate} is not in the future.`,
      source: "mobility policy",
    },
    {
      id: "location_change_documents",
      label: "Location change needs relocation documents",
      status: toLocation === employee.location ? "pass" : "pending",
      detail:
        toLocation === employee.location
          ? `No location change (${employee.location}).`
          : `Moving ${employee.location} → ${toLocation}: relocation approval and visa check are required.`,
      source: "mobility policy",
    },
  ];
}

/** Re-evaluate the target-date check after the employee revises it. */
function applyTargetDate(c: MobilityCase, targetDate: string | null, now: Date): void {
  c.targetDate = targetDate;
  const check = c.eligibility.find((e) => e.id === "target_date");
  if (!check) return;
  if (targetDate === null) {
    check.status = "pending";
    check.detail = "A target date is required before eligibility can be confirmed.";
    return;
  }
  const valid = !Number.isNaN(new Date(targetDate).getTime()) && new Date(targetDate) > now;
  check.status = valid ? "pass" : "fail";
  check.detail = valid ? `Target ${targetDate}.` : `Target ${targetDate} is not in the future.`;
}

function documentsFor(employee: Employee, toLocation: Location): CaseDocument[] {
  const docs: { id: string; label: string; required: boolean }[] = [
    { id: "transfer_form", label: "Transfer request form", required: true },
    { id: "manager_endorsement", label: "Originating manager endorsement", required: true },
  ];
  if (toLocation !== employee.location) {
    docs.push({ id: "relocation_approval", label: "Relocation approval", required: true });
    docs.push({ id: "visa_check", label: "Visa / work-permit check", required: false });
  }
  return docs.map((d) => ({
    ...d,
    status: "missing",
    fileName: null,
    uploadedAt: null,
    verifiedBy: null,
    note: null,
  }));
}

interface TaskSeed {
  id: string;
  label: string;
  stage: MobilityCaseStatus;
  ownerGroup: string;
  primary: string;
  backup: string;
  slaHours: number;
}

function taskSeedsFor(employee: Employee): TaskSeed[] {
  const hrbpId = employee.hrbpId || GROUP_OWNERS.HR.primary;
  const hrbpBackup = HRBP_ROTATION[hrbpId] ?? GROUP_OWNERS.HR.backup;
  return [
    {
      id: "originating_manager_release",
      label: "Originating manager release",
      stage: "manager_release",
      ownerGroup: "HR",
      primary: employee.managerId || GROUP_OWNERS.HR.primary,
      backup: GROUP_OWNERS.HR.primary,
      slaHours: 120,
    },
    {
      id: "receiving_manager_acceptance",
      label: "Receiving manager acceptance (coordinated by HRBP)",
      stage: "manager_acceptance",
      ownerGroup: "HR",
      primary: hrbpId,
      backup: GROUP_OWNERS.Mobility.primary,
      slaHours: 72,
    },
    {
      id: "hrbp_coordination",
      label: "HRBP coordination and approval packet",
      stage: "hrbp_coordination",
      ownerGroup: "HR",
      primary: hrbpId,
      backup: hrbpBackup,
      slaHours: 48,
    },
    {
      id: "learning_qualification",
      label: "New-role learning qualification",
      stage: "hrbp_coordination",
      ownerGroup: "Learning",
      primary: GROUP_OWNERS.Learning.primary,
      backup: GROUP_OWNERS.Learning.backup,
      slaHours: 120,
    },
    {
      id: "it_access_profile",
      label: "New role IT access profile",
      stage: "approved",
      ownerGroup: "IT",
      primary: GROUP_OWNERS.IT.primary,
      backup: GROUP_OWNERS.IT.backup,
      slaHours: 72,
    },
    {
      id: "payroll_transfer",
      label: "Payroll transfer confirmation",
      stage: "approved",
      ownerGroup: "Payroll",
      primary: GROUP_OWNERS.Payroll.primary,
      backup: GROUP_OWNERS.Payroll.backup,
      slaHours: 48,
    },
    {
      id: "asset_return",
      label: "Previous team asset return",
      stage: "approved",
      ownerGroup: "Facilities",
      primary: GROUP_OWNERS.Facilities.primary,
      backup: GROUP_OWNERS.Facilities.backup,
      slaHours: 240,
    },
  ];
}

function dueAt(nowIso: string, hours: number, location: Location): string {
  return addWorkingHours(nowIso, hours, calendarFor(location), [], new Date(nowIso));
}

export interface CreateMobilityCaseInput {
  employeeId: string;
  toRole: string;
  toDepartment: string;
  toLocation: Location;
  targetDate?: string | null;
  reason: string;
  actor: MobilityActor;
  now?: Date;
}

export function createMobilityCase(input: CreateMobilityCaseInput): MobilityCase {
  const employee = employeeById(input.employeeId);
  if (!input.toRole.trim() || !input.toDepartment.trim()) {
    throw new MobilityError("validation", "toRole and toDepartment are required.");
  }
  const now = input.now ?? engineNow();
  const at = now.toISOString();
  const targetDate = input.targetDate ?? null;
  if (targetDate !== null && Number.isNaN(new Date(targetDate).getTime())) {
    throw new MobilityError("validation", "targetDate must be a valid ISO date.");
  }

  sequence += 1;
  const id = `MBC-${String(sequence).padStart(6, "0")}`;
  const mobilityCase: MobilityCase = {
    id,
    ref: `MOB-${String(sequence).padStart(4, "0")}`,
    employeeId: employee.id,
    employeeName: employee.displayName,
    createdBy: input.actor.id,
    fromRole: employee.role,
    toRole: input.toRole.trim(),
    fromDepartment: employee.team,
    toDepartment: input.toDepartment.trim(),
    fromLocation: employee.location,
    toLocation: input.toLocation,
    targetDate,
    reason: input.reason.trim(),
    status: "draft",
    eligibility: eligibilityFor(employee, input.toLocation, targetDate, now),
    documents: documentsFor(employee, input.toLocation),
    tasks: taskSeedsFor(employee).map(({ primary, backup, ...t }) => ({
      ...t,
      primaryOwnerId: primary,
      backupOwnerId: backup,
      dueAt: dueAt(at, t.slaHours, employee.location),
      status: "pending",
      startedAt: null,
      completedAt: null,
      completedBy: null,
      reassignCount: 0,
    })),
    approvals: [],
    history: [{ at, actor: input.actor.id, action: "created", detail: `Draft ${id} opened.` }],
    reassignCount: 0,
    createdAt: at,
    updatedAt: at,
    submittedAt: null,
    approvedAt: null,
    completedAt: null,
  };
  cases.set(id, mobilityCase);
  persistRecord("mobility_case", id, mobilityCase);
  return copyCase(mobilityCase);
}

/* ────────────────────────────────────────────
   Actions
   ──────────────────────────────────────────── */

export type MobilityAction =
  | "submit"
  | "respond"
  | "start_eligibility_review"
  | "complete_eligibility"
  | "start_task"
  | "complete_task"
  | "approve"
  | "reject"
  | "return"
  | "start_move"
  | "complete"
  | "cancel"
  | "attach_document"
  | "verify_document"
  | "reassign_task"
  | "waive_check";

export interface ActionOptions {
  taskId?: string;
  documentId?: string;
  fileName?: string;
  primaryOwnerId?: string;
  backupOwnerId?: string;
  checkId?: string;
  note?: string;
  /** Employee response: a revised target date (null clears it). */
  targetDate?: string | null;
  now?: Date;
}

function allTasksDone(c: MobilityCase): boolean {
  return c.tasks.every((t) => t.status === "done");
}

function touch(c: MobilityCase, actor: MobilityActor, at: string, action: string, detail: string) {
  c.updatedAt = at;
  c.history.push({ at, actor: actor.id, action, detail });
  persistRecord("mobility_case", c.id, c);
}

/* ────────────────────────────────────────────
   Notifications (governed, never bypassed)
   ──────────────────────────────────────────── */

function notify(input: {
  recipientId: string;
  type: NotificationType;
  category: NotificationCategory;
  priority?: NotificationPriority;
  title: string;
  titleAr: string;
  body: string;
  bodyAr: string;
}): void {
  deliverNotification({
    employeeId: input.recipientId,
    type: input.type,
    category: input.category,
    priority: input.priority,
    title: input.title,
    titleAr: input.titleAr,
    body: input.body,
    bodyAr: input.bodyAr,
  });
}

function notifyEmployee(
  c: MobilityCase,
  title: string,
  titleAr: string,
  body: string,
  bodyAr: string,
): void {
  notify({
    recipientId: c.employeeId,
    type: "request_update",
    category: "journey",
    title,
    titleAr,
    body,
    bodyAr,
  });
}

/**
 * Tell the people a transition concerns. Everything goes through
 * `deliverNotification`, so quiet hours, leave, category preferences, the
 * hourly cap, the digest and the kill switch all apply; a suppressed message
 * is held, never lost.
 */
function notifyForAction(
  c: MobilityCase,
  action: MobilityAction,
  actor: MobilityActor,
  options: ActionOptions,
): void {
  switch (action) {
    case "submit": {
      const hrbp = employeeById(c.employeeId).hrbpId;
      if (hrbp) {
        notify({
          recipientId: hrbp,
          type: "request_update",
          category: "hrbp",
          title: `Mobility ${c.ref} submitted`,
          titleAr: `تم تقديم ملف الانتقال ${c.ref}`,
          body: `${c.employeeName} submitted a move to ${c.toRole} (${c.toDepartment}). Eligibility review is the next step.`,
          bodyAr: `${c.employeeName} قدّم طلب انتقال إلى ${c.toRole} (${c.toDepartment}). الخطوة التالية مراجعة الأهلية.`,
        });
      }
      break;
    }
    case "respond": {
      if (c.status !== "submitted") break;
      const hrbp = employeeById(c.employeeId).hrbpId;
      if (hrbp) {
        notify({
          recipientId: hrbp,
          type: "request_update",
          category: "hrbp",
          title: `Mobility ${c.ref} resubmitted by the employee`,
          titleAr: `أعاد الموظف تقديم ملف الانتقال ${c.ref}`,
          body: `${c.employeeName} responded and the case is back in review. Target date: ${c.targetDate ?? "not set"}.`,
          bodyAr: `${c.employeeName} ردّ على الملاحظات والملف عاد للمراجعة. التاريخ المستهدف: ${c.targetDate ?? "غير محدد"}.`,
        });
      }
      break;
    }
    case "approve":
      notifyEmployee(
        c,
        `Your move to ${c.toRole} was approved`,
        `تمت الموافقة على انتقالك إلى ${c.toRole}`,
        `${actor.id} approved ${c.ref}. The IT, payroll and asset tasks now run before the case can complete.`,
        `${actor.id} اعتمد ${c.ref}. تُنفَّذ الآن مهام تقنية المعلومات والرواتب والأصول قبل إكمال الملف.`,
      );
      break;
    case "reject":
      notifyEmployee(
        c,
        `Your move request ${c.ref} was not approved`,
        `لم يُعتمد طلب انتقالك ${c.ref}`,
        options.note || "HR recorded a rejection. Open the case to see the decision.",
        options.note || "سجّلت الموارد البشرية رفضاً. افتح الملف لرؤية القرار.",
      );
      break;
    case "return":
      notifyEmployee(
        c,
        `Your move request ${c.ref} needs attention`,
        `طلب انتقالك ${c.ref} يحتاج انتباهك`,
        options.note || "HR returned the case for more information.",
        options.note || "أعادت الموارد البشرية الملف لمزيد من المعلومات.",
      );
      break;
    case "start_move":
      notifyEmployee(
        c,
        `Your move to ${c.toRole} has started`,
        `بدأ انتقالك إلى ${c.toRole}`,
        `${c.ref} is in progress. Remaining tasks: ${c.tasks.filter((t) => t.status !== "done").length}.`,
        `${c.ref} قيد التنفيذ. المهام المتبقية: ${c.tasks.filter((t) => t.status !== "done").length}.`,
      );
      break;
    case "complete":
      notifyEmployee(
        c,
        `Your move to ${c.toRole} is complete`,
        `اكتمل انتقالك إلى ${c.toRole}`,
        `${c.ref} is closed. Every task is done and the history is on the case.`,
        `أُغلق ${c.ref}. اكتملت كل المهام والسجل محفوظ في الملف.`,
      );
      break;
    case "cancel":
      notifyEmployee(
        c,
        `Your move request ${c.ref} was withdrawn`,
        `تم سحب طلب الانتقال ${c.ref}`,
        options.note || "The case was cancelled.",
        options.note || "أُلغي الملف.",
      );
      break;
    case "reassign_task": {
      const task = c.tasks.find((t) => t.id === options.taskId);
      if (task) {
        notify({
          recipientId: task.primaryOwnerId,
          type: "request_update",
          category: "hrbp",
          title: `Mobility task assigned to you: ${task.label}`,
          titleAr: `أُسندت إليك مهمة انتقال: ${task.label}`,
          body: `${c.ref} (${c.employeeName}) · backup ${task.backupOwnerId}. ${options.note ?? ""}`,
          bodyAr: `${c.ref} (${c.employeeName}) · بديل ${task.backupOwnerId}. ${options.note ?? ""}`,
        });
      }
      break;
    }
    case "complete_task": {
      // When closing a task advances the case, tell the owner of the stage
      // that just became current.
      const next = c.tasks.find((t) => t.status !== "done" && t.stage === c.status);
      if (next) {
        notify({
          recipientId: next.primaryOwnerId,
          type: "request_update",
          category: "hrbp",
          title: `Mobility task waiting on you: ${next.label}`,
          titleAr: `مهمة انتقال بانتظارك: ${next.label}`,
          body: `${c.ref} for ${c.employeeName} reached ${c.status}. Backup: ${next.backupOwnerId}.`,
          bodyAr: `${c.ref} للموظف ${c.employeeName} وصل إلى ${c.status}. البديل: ${next.backupOwnerId}.`,
        });
      }
      break;
    }
    case "verify_document": {
      const doc = c.documents.find((d) => d.id === options.documentId);
      if (doc) {
        notifyEmployee(
          c,
          `Document verified: ${doc.label}`,
          `تم التحقق من المستند: ${doc.label}`,
          `${actor.id} verified it on ${c.ref}.`,
          `${actor.id} تحقّق منه في ${c.ref}.`,
        );
      }
      break;
    }
    default:
      break;
  }
}

export function applyMobilityAction(
  caseId: string,
  action: MobilityAction,
  actor: MobilityActor,
  options: ActionOptions = {},
): MobilityCase {
  const c = requireCase(caseId);
  const now = options.now ?? engineNow();
  const at = now.toISOString();
  const isHr = actor.role === "hrbp" || actor.role === "admin" || actor.role === "judge";

  switch (action) {
    case "submit": {
      if (c.createdBy !== actor.id && !isHr) {
        throw new MobilityError("forbidden", "Only the case creator (or HR) may submit it.");
      }
      if (c.status !== "draft" && c.status !== "returned") {
        throw new MobilityError("conflict", `Cannot submit a case in status ${c.status}.`);
      }
      const missing = c.documents.filter((d) => d.required && d.status === "missing");
      if (missing.length > 0) {
        throw new MobilityError(
          "incomplete_submission",
          `Submission is incomplete: ${missing.map((d) => d.label).join(", ")}.`,
          { missing: missing.map((d) => ({ id: d.id, label: d.label })) },
        );
      }
      const failed = c.eligibility.filter((e) => e.status === "fail");
      if (failed.length > 0) {
        throw new MobilityError(
          "incomplete_submission",
          `Eligibility cannot pass: ${failed.map((e) => e.label).join(", ")}.`,
          { failed: failed.map((e) => e.id) },
        );
      }
      c.status = "submitted";
      c.submittedAt = at;
      touch(c, actor, at, "submitted", "Submitted for eligibility review.");
      break;
    }

    case "respond": {
      if (c.createdBy !== actor.id && !isHr) {
        throw new MobilityError(
          "forbidden",
          "Only the employee (or HR) may respond to a returned case.",
        );
      }
      if (c.status !== "returned" && c.status !== "draft") {
        throw new MobilityError("conflict", `Cannot respond to a case in status ${c.status}.`);
      }
      if (!options.note?.trim()) {
        throw new MobilityError("validation", "A response needs a note.");
      }
      if (options.targetDate !== undefined) {
        if (options.targetDate !== null) {
          const target = new Date(options.targetDate);
          if (Number.isNaN(target.getTime())) {
            throw new MobilityError("validation", "targetDate must be a valid ISO date.");
          }
          if (target <= now) {
            throw new MobilityError("validation", "targetDate must be in the future.");
          }
        }
        applyTargetDate(c, options.targetDate, now);
      }
      const missing = c.documents.filter((d) => d.required && d.status === "missing");
      const failed = c.eligibility.filter((e) => e.status === "fail");
      if (missing.length === 0 && failed.length === 0) {
        // The response closed the loop: hand it back to the reviewer without
        // an HRBP having to re-open and re-submit the case.
        c.status = "submitted";
        c.submittedAt = at;
        touch(c, actor, at, "employee_response", `${options.note} · resubmitted for review`);
      } else {
        const open = [...missing.map((d) => d.label), ...failed.map((e) => e.label)];
        touch(
          c,
          actor,
          at,
          "employee_response",
          `${options.note} · still open: ${open.join(", ")}`,
        );
      }
      break;
    }

    case "start_eligibility_review": {
      if (!isHr) throw new MobilityError("forbidden", "Only HR may review eligibility.");
      if (c.status !== "submitted") {
        throw new MobilityError("conflict", `Cannot review a case in status ${c.status}.`);
      }
      c.status = "eligibility_review";
      touch(c, actor, at, "eligibility_review", "Eligibility review started.");
      break;
    }

    case "complete_eligibility": {
      if (!isHr) throw new MobilityError("forbidden", "Only HR may decide eligibility.");
      if (c.status !== "eligibility_review") {
        throw new MobilityError("conflict", `Cannot decide eligibility in status ${c.status}.`);
      }
      const open = c.eligibility.filter((e) => e.status !== "pass" && e.status !== "waived");
      if (open.length > 0) {
        throw new MobilityError(
          "incomplete_submission",
          `Eligibility checks still open: ${open.map((e) => e.label).join(", ")}.`,
          { open: open.map((e) => e.id) },
        );
      }
      c.status = "manager_release";
      touch(c, actor, at, "eligibility_confirmed", "All eligibility checks passed or were waived.");
      break;
    }

    case "start_task":
    case "complete_task": {
      const task = c.tasks.find((t) => t.id === options.taskId);
      if (!task)
        throw new MobilityError("not_found", `Task ${options.taskId ?? "(none)"} not found.`);
      if (task.primaryOwnerId !== actor.id && task.backupOwnerId !== actor.id && !isHr) {
        throw new MobilityError(
          "forbidden",
          `Task ${task.id} is owned by ${task.primaryOwnerId} (backup ${task.backupOwnerId}).`,
        );
      }
      if (stageIndex(c.status) < stageIndex(task.stage) || !isActive(c.status)) {
        throw new MobilityError(
          "conflict",
          `Task ${task.id} cannot run while the case is ${c.status}.`,
        );
      }
      if (action === "start_task") {
        if (task.status === "done") throw new MobilityError("conflict", "Task is already done.");
        task.status = "in_progress";
        task.startedAt = task.startedAt ?? at;
        touch(c, actor, at, "task_started", `${task.label} started.`);
      } else {
        if (task.status === "done") throw new MobilityError("conflict", "Task is already done.");
        task.status = "done";
        task.startedAt = task.startedAt ?? at;
        task.completedAt = at;
        task.completedBy = actor.id;
        touch(c, actor, at, "task_completed", `${task.label} completed.`);
        // Stage progression is driven by the tasks that gate it.
        if (task.id === "originating_manager_release" && c.status === "manager_release") {
          c.status = "manager_acceptance";
        } else if (
          task.id === "receiving_manager_acceptance" &&
          c.status === "manager_acceptance"
        ) {
          c.status = "hrbp_coordination";
        }
      }
      break;
    }

    case "approve":
    case "reject": {
      if (!isHr) throw new MobilityError("forbidden", "Only HR may approve or reject a move.");
      if (c.status !== "hrbp_coordination") {
        throw new MobilityError("conflict", `Cannot decide a case in status ${c.status}.`);
      }
      if (actor.id === c.createdBy) {
        throw new MobilityError(
          "forbidden",
          "four_eyes: the person who opened the case cannot approve it.",
        );
      }
      if (action === "approve") {
        const preApproval = c.tasks.filter(
          (t) => stageIndex(t.stage) <= stageIndex("hrbp_coordination"),
        );
        const open = preApproval.filter((t) => t.status !== "done").map((t) => t.label);
        if (open.length > 0) {
          throw new MobilityError(
            "incomplete_submission",
            `Tasks still open: ${open.join(", ")}.`,
            {
              open,
            },
          );
        }
      }
      c.approvals.push({
        id: `APR-${c.approvals.length + 1}`,
        decision: action === "approve" ? "approved" : "rejected",
        actor: actor.id,
        at,
        note: options.note ?? "",
      });
      if (action === "approve") {
        c.status = "approved";
        c.approvedAt = at;
      } else {
        c.status = "returned";
      }
      touch(c, actor, at, action === "approve" ? "approved" : "rejected", options.note ?? "");
      break;
    }

    case "return": {
      if (!isHr) throw new MobilityError("forbidden", "Only HR may return a case.");
      if (!isActive(c.status) || c.status === "returned") {
        throw new MobilityError("conflict", `Cannot return a case in status ${c.status}.`);
      }
      if (!options.note?.trim()) {
        throw new MobilityError("validation", "A return needs a reason (note).");
      }
      c.status = "returned";
      c.approvals.push({
        id: `APR-${c.approvals.length + 1}`,
        decision: "returned",
        actor: actor.id,
        at,
        note: options.note,
      });
      touch(c, actor, at, "returned", options.note);
      break;
    }

    case "start_move": {
      if (!isHr) throw new MobilityError("forbidden", "Only HR may start the move.");
      if (c.status !== "approved") {
        throw new MobilityError("conflict", `Cannot start a move in status ${c.status}.`);
      }
      c.status = "in_progress";
      touch(c, actor, at, "move_started", "Approved move is now in progress.");
      break;
    }

    case "complete": {
      if (!isHr) throw new MobilityError("forbidden", "Only HR may complete the case.");
      if (c.status !== "in_progress") {
        throw new MobilityError("conflict", `Cannot complete a case in status ${c.status}.`);
      }
      if (!allTasksDone(c)) {
        throw new MobilityError("incomplete_submission", "Every task must be done first.");
      }
      c.status = "completed";
      c.completedAt = at;
      touch(c, actor, at, "completed", "Mobility case completed.");
      break;
    }

    case "cancel": {
      if (c.createdBy !== actor.id && !isHr) {
        throw new MobilityError("forbidden", "Only the creator or HR may cancel.");
      }
      if (!["draft", "submitted", "returned"].includes(c.status)) {
        throw new MobilityError("conflict", `Cannot cancel a case in status ${c.status}.`);
      }
      c.status = "cancelled";
      touch(c, actor, at, "cancelled", options.note ?? "Cancelled.");
      break;
    }

    case "attach_document": {
      if (c.createdBy !== actor.id && !isHr) {
        throw new MobilityError("forbidden", "Only the employee or HR may attach a document.");
      }
      const doc = c.documents.find((d) => d.id === options.documentId);
      if (!doc) throw new MobilityError("not_found", `Document ${options.documentId} not found.`);
      if (!options.fileName?.trim()) {
        throw new MobilityError("validation", "fileName is required (metadata only).");
      }
      doc.status = "uploaded";
      doc.fileName = options.fileName;
      doc.uploadedAt = at;
      doc.verifiedBy = null;
      doc.note = options.note ?? null;
      touch(c, actor, at, "document_attached", `${doc.label}: ${doc.fileName}`);
      break;
    }

    case "verify_document": {
      if (!isHr) throw new MobilityError("forbidden", "Only HR may verify a document.");
      const doc = c.documents.find((d) => d.id === options.documentId);
      if (!doc) throw new MobilityError("not_found", `Document ${options.documentId} not found.`);
      if (doc.status !== "uploaded") {
        throw new MobilityError("conflict", `${doc.label} is not awaiting verification.`);
      }
      doc.status = "verified";
      doc.verifiedBy = actor.id;
      if (doc.id === "relocation_approval") {
        const check = c.eligibility.find((e) => e.id === "location_change_documents");
        if (check) {
          check.status = "pass";
          check.detail = "Relocation approval verified.";
        }
      }
      touch(c, actor, at, "document_verified", doc.label);
      break;
    }

    case "reassign_task": {
      if (!isHr) throw new MobilityError("forbidden", "Only HR may reassign a task.");
      const task = c.tasks.find((t) => t.id === options.taskId);
      if (!task) throw new MobilityError("not_found", `Task ${options.taskId} not found.`);
      if (task.status === "done")
        throw new MobilityError("conflict", "A completed task cannot move.");
      const primary = requirePerson(options.primaryOwnerId ?? "", "primaryOwnerId");
      const backup = requirePerson(options.backupOwnerId ?? "", "backupOwnerId");
      if (primary === backup) {
        throw new MobilityError("validation", "Primary and backup must be different people.");
      }
      if (!options.note?.trim()) {
        throw new MobilityError("validation", "A reassignment needs a reason (note).");
      }
      task.primaryOwnerId = primary;
      task.backupOwnerId = backup;
      task.reassignCount += 1;
      c.reassignCount += 1;
      touch(
        c,
        actor,
        at,
        "task_reassigned",
        `${task.label}: ${primary} (backup ${backup}) — ${options.note}`,
      );
      break;
    }

    case "waive_check": {
      if (!isHr) throw new MobilityError("forbidden", "Only HR may waive an eligibility check.");
      const check = c.eligibility.find((e) => e.id === options.checkId);
      if (!check) throw new MobilityError("not_found", `Check ${options.checkId} not found.`);
      if (!options.note?.trim()) {
        throw new MobilityError("validation", "A waiver needs a reason (note).");
      }
      check.status = "waived";
      check.waivedBy = actor.id;
      check.waivedReason = options.note;
      touch(c, actor, at, "check_waived", `${check.label}: ${options.note}`);
      break;
    }
  }

  notifyForAction(c, action, actor, options);
  return copyCase(c);
}

/* ────────────────────────────────────────────
   Reads, durability, test hooks
   ──────────────────────────────────────────── */

export function listMobilityCases(filter?: {
  employeeId?: string;
  status?: MobilityCaseStatus;
}): MobilityCase[] {
  return [...cases.values()]
    .filter((c) => (filter?.employeeId ? c.employeeId === filter.employeeId : true))
    .filter((c) => (filter?.status ? c.status === filter.status : true))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .map(copyCase);
}

export function mobilityCaseById(id: string): MobilityCase | null {
  const c = cases.get(id);
  return c ? copyCase(c) : null;
}

/** Boot restore from the durable journal. */
export function restoreMobilityCases(rows: MobilityCase[]): number {
  cases.clear();
  sequence = 0;
  for (const row of rows) {
    cases.set(row.id, copyCase(row));
    const n = Number(row.id.replace(/^MBC-/, ""));
    if (Number.isFinite(n) && n > sequence) sequence = n;
  }
  return cases.size;
}

/** Test hook. */
export function clearMobilityCasesForTesting(): void {
  cases.clear();
  sequence = 0;
}
