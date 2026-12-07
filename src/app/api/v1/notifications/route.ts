/**
 * ASTROLABE API — /api/v1/notifications (GET)
 * PRD §07 — In-app inbox mirrors every message sent. Defaults to the
 * fewest notifications that keep a journey moving. Quiet hours respected
 * in the employee's timezone. One kill switch stops all outbound.
 *
 * Returns the full inbox for an employee plus the quiet-hours window,
 * digest schedule, and kill-switch state.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { NOW, employees } from "@/lib/data/pack";
import { guard, subjectGuard } from "@/lib/privacy/guard";
import {
  deliveryLog,
  getNotifications,
  getPreferences,
  isKillSwitchOn,
  pendingDigestItems,
  type NotificationsEnvelope,
} from "@/lib/notifications/store";
import { QUIET_HOURS, isOnLeave, isWithinQuietHours } from "@/lib/notifications/policy";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const start = Date.now();
  const auth = await guard(req, "notifications.read");
  if (!auth.ok) return auth.response;
  const employeeId = req.nextUrl.searchParams.get("employeeId");

  if (!employeeId) {
    return error("E_VALIDATION", "`employeeId` is required", 422, {
      hint: "Pass ?employeeId=E-1042 to fetch the inbox.",
    });
  }

  const employee = employees.find((e) => e.id === employeeId);
  if (!employee) {
    return error("E_NOT_FOUND", `Employee ${employeeId} not found`, 404);
  }
  const subject = subjectGuard(auth.session, employeeId, "notifications.read");
  if (!subject.ok) return subject.response;
  const quiet = { ...QUIET_HOURS, tz: employee?.timezone ?? QUIET_HOURS.tz };
  const preferences = getPreferences(employeeId);
  const items = getNotifications(employeeId);

  const payload: NotificationsEnvelope = {
    items,
    quietHours: quiet,
    killSwitch: isKillSwitchOn(),
    digest: { enabled: preferences.digest, scheduledAt: "08:00" },
    preferences,
    pendingDigest: pendingDigestItems(employeeId).length,
    quietHoursActive: isWithinQuietHours(NOW, quiet),
    onLeave: isOnLeave(NOW, employee?.leaveWindows),
    deliveryLog: deliveryLog(employeeId).slice(0, 20),
  };

  return success(payload, {
    servedFrom: "live",
    asOf: NOW.toISOString(),
    latencyMs: Date.now() - start,
  });
}
