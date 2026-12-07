/**
 * ASTROLABE — Notification delivery policy (directive §3/§4/§11).
 *
 * Pure functions, no store and no clock reads: the caller supplies the instant,
 * the employee's context and their preferences, and gets a decision back. The
 * notification store applies it; tests exercise it directly.
 *
 * The policy, in order:
 *  1. System messages always deliver. They are operational/security notices,
 *     not nudges, and are the one category an employee cannot opt out of.
 *  2. A category the employee switched off is held for the digest.
 *  3. Approved leave suppresses non-urgent messages (the employee is away;
 *     the journey waits). Urgent ones still deliver and say why.
 *  4. Quiet hours (default 22:00–07:00 in the employee's timezone) suppress
 *     non-urgent messages. Urgent ones still deliver and say why.
 *  5. The hourly cap holds the rest for the digest, so one busy afternoon
 *     cannot become twenty pings.
 *
 * "Held" never means "dropped": the store keeps held messages in a pending
 * digest, and the employee can release that digest on demand.
 */

import type { NotificationCategory, NotificationPriority, NotificationType } from "./store";

export interface QuietHoursConfig {
  start: string;
  end: string;
  tz: string;
}

export interface NotificationPreferences {
  /** Per-category delivery. `system` is honoured but system messages bypass it. */
  categories: Record<NotificationCategory, boolean>;
  /** Apply quiet hours at all (urgent messages ignore them either way). */
  quietHours: boolean;
  /** Collapse held messages into a digest instead of discarding them. */
  digest: boolean;
}

/** Partial update: any category, quiet-hours or digest switch. */
export interface NotificationPreferencesPatch {
  categories?: Partial<Record<NotificationCategory, boolean>>;
  quietHours?: boolean;
  digest?: boolean;
}

export const QUIET_HOURS: QuietHoursConfig = { start: "22:00", end: "07:00", tz: "Asia/Dubai" };
export const DEFAULT_HOURLY_CAP = 4;

export function defaultPreferences(): NotificationPreferences {
  return {
    categories: { journey: true, request: true, hrbp: true, pulse: true, system: true },
    quietHours: true,
    digest: true,
  };
}

/** "HH:MM" → minutes since midnight, or null when malformed. */
export function minutesOfDay(hhmm: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(hhmm);
  if (!match) return null;
  return Number(match[1]) * 60 + Number(match[2]);
}

/** Minutes since local midnight in `timeZone` at `now` (0–1439). */
export function localTimeMinutes(now: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value ?? "0");
  const minute = Number(parts.find((p) => p.type === "minute")?.value ?? "0");
  return (hour % 24) * 60 + minute;
}

/**
 * Half-open window test: `[start, end)` with start inclusive and end
 * exclusive, crossing midnight when start > end. start === end means no
 * window at all (not "all day").
 */
export function inWindow(current: number, start: number, end: number): boolean {
  if (start === end) return false;
  if (start < end) return current >= start && current < end;
  return current >= start || current < end;
}

export function isWithinQuietHours(now: Date, quiet: QuietHoursConfig): boolean {
  const start = minutesOfDay(quiet.start);
  const end = minutesOfDay(quiet.end);
  if (start === null || end === null) return false;
  return inWindow(localTimeMinutes(now, quiet.tz), start, end);
}

/** Is `at` inside one of the employee's approved absence windows? */
export function isOnLeave(
  at: Date | string,
  windows: { from: string; to: string }[] | undefined,
): boolean {
  const t = typeof at === "string" ? new Date(at).getTime() : at.getTime();
  if (Number.isNaN(t)) return false;
  return (windows ?? []).some((w) => {
    const from = new Date(w.from).getTime();
    const to = new Date(w.to).getTime();
    return Number.isFinite(from) && Number.isFinite(to) && t >= from && t <= to;
  });
}

export interface DeliveryInput {
  now: Date;
  type: NotificationType;
  category: NotificationCategory;
  priority: NotificationPriority;
  onLeave: boolean;
  quiet: QuietHoursConfig;
  preferences: NotificationPreferences;
  /** Messages actually delivered to this employee in the preceding hour. */
  deliveredLastHour: number;
  hourlyCap?: number;
}

export interface DeliveryDecision {
  deliver: boolean;
  /** Suppressed messages are held for the digest rather than dropped. */
  digest: boolean;
  reasons: string[];
}

export function decideDelivery(input: DeliveryInput): DeliveryDecision {
  const { type, category, priority, preferences } = input;
  const urgent = priority === "urgent";

  if (type === "system") return { deliver: true, digest: false, reasons: ["system_message"] };

  if (!preferences.categories[category]) {
    return { deliver: false, digest: true, reasons: ["category_opted_out"] };
  }

  const reasons: string[] = [];
  if (input.onLeave) {
    if (!urgent) return { deliver: false, digest: true, reasons: ["employee_on_leave"] };
    reasons.push("urgent_during_leave");
  }

  if (preferences.quietHours && isWithinQuietHours(input.now, input.quiet)) {
    if (!urgent) return { deliver: false, digest: true, reasons: ["quiet_hours"] };
    reasons.push("urgent_bypasses_quiet_hours");
  }

  const cap = input.hourlyCap ?? DEFAULT_HOURLY_CAP;
  if (input.deliveredLastHour >= cap) {
    return { deliver: false, digest: true, reasons: ["rate_capped"] };
  }

  return { deliver: true, digest: false, reasons };
}
