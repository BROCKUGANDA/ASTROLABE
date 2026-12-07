/**
 * Client-safe mobility presentation helpers.
 *
 * Kept separate from `cases.ts` (which imports the pack, the calendar and the
 * durable store) so a client component can format a status without pulling
 * server modules into the browser bundle. Type-only import: erased at build.
 */

import type { MobilityCaseStatus } from "./cases";

/** Happy-path order, mirroring the engine's MOBILITY_FLOW. */
export const MOBILITY_STAGE_ORDER: MobilityCaseStatus[] = [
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

export function mobilityStageIndex(status: MobilityCaseStatus): number {
  return MOBILITY_STAGE_ORDER.indexOf(status);
}

export function mobilityStatusLabel(status: MobilityCaseStatus, ar: boolean): string {
  const labels: Record<MobilityCaseStatus, [string, string]> = {
    draft: ["Draft", "مسودة"],
    submitted: ["Submitted", "مُقدّم"],
    eligibility_review: ["Eligibility review", "مراجعة الأهلية"],
    manager_release: ["Manager release", "تسليم المدير"],
    manager_acceptance: ["Manager acceptance", "قبول المدير"],
    hrbp_coordination: ["HRBP coordination", "تنسيق الموارد"],
    approved: ["Approved", "معتمد"],
    in_progress: ["In progress", "قيد التنفيذ"],
    completed: ["Completed", "مكتمل"],
    returned: ["Returned", "مُعاد"],
    cancelled: ["Cancelled", "ملغى"],
  };
  return ar ? labels[status][1] : labels[status][0];
}

export function mobilityStatusTone(status: MobilityCaseStatus): string {
  if (status === "completed") return "var(--status-steady)";
  if (status === "returned" || status === "cancelled") return "var(--status-blocked)";
  if (status === "approved" || status === "in_progress") return "var(--brand-400)";
  return "var(--status-watch)";
}

export function mobilityShortDate(iso: string | null, ar: boolean): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString(ar ? "ar-AE" : "en-AE", { day: "numeric", month: "short" });
}

export interface DueChip {
  label: string;
  tone: string;
  late: boolean;
}

/**
 * Countdown to a task's working-calendar deadline, relative to the server's
 * authoritative `asOf` (never the browser clock: the demo runs on a frozen
 * clock). Late is `due <= asOf`, matching the Operations Centre's breach rule.
 */
export function mobilityDueChip(
  dueAt: string | null,
  asOf: string,
  done: boolean,
  ar: boolean,
): DueChip {
  if (done) return { label: ar ? "مكتملة" : "done", tone: "var(--status-steady)", late: false };
  if (!dueAt) return { label: "—", tone: "var(--text-lo)", late: false };
  const due = new Date(dueAt).getTime();
  const now = new Date(asOf).getTime();
  if (Number.isNaN(due) || Number.isNaN(now)) {
    return { label: "—", tone: "var(--text-lo)", late: false };
  }
  const diff = due - now;
  const late = diff <= 0;
  const abs = Math.abs(diff);
  const days = Math.floor(abs / 86_400_000);
  const hours = Math.floor((abs % 86_400_000) / 3_600_000);
  const minutes = Math.floor((abs % 3_600_000) / 60_000);
  const span =
    abs < 60_000
      ? ar
        ? "الآن"
        : "now"
      : days > 0
        ? `${days}d ${hours}h`
        : hours > 0
          ? `${hours}h ${minutes}m`
          : `${minutes}m`;
  if (late) {
    return { label: `${ar ? "متأخرة" : "late"} ${span}`, tone: "var(--status-friction)", late };
  }
  const soon = diff <= 86_400_000;
  return {
    label: `${ar ? "متبقٍ" : "due in"} ${span}`,
    tone: soon ? "var(--status-watch)" : "var(--text-lo)",
    late,
  };
}
