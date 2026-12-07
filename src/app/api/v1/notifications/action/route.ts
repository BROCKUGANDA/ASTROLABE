/**
 * ASTROLABE API — /api/v1/notifications/action (POST)
 * PRD §07 — Snooze or unsubscribe in every non-critical message. One tap
 * from notification to the exact step. One kill switch stops all outbound.
 *
 * Body: { id: string, action: "read"|"snooze"|"archive"|"kill_switch", hours?: number, enabled?: boolean }
 * Response data: { id: string, action: string, at: string }
 *
 * In-memory state — prototype only. Resets on server restart.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { NOW, employees } from "@/lib/data/pack";
import { guard, subjectGuard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import {
  getNotifications,
  markRead,
  snooze,
  archive,
  setKillSwitch,
  flushDigest,
  updatePreferences,
  type NotificationCategory,
} from "@/lib/notifications/store";
import type { NotificationPreferencesPatch } from "@/lib/notifications/policy";

export const dynamic = "force-dynamic";

const VALID_ACTIONS = new Set([
  "read",
  "snooze",
  "archive",
  "kill_switch",
  "flush_digest",
  "preferences",
]);

/** Which employee's inbox a notification id belongs to, or null. */
function ownerOfNotification(id: string): string | null {
  for (const employee of employees) {
    if (getNotifications(employee.id).some((n) => n.id === id)) return employee.id;
  }
  return null;
}

export async function POST(req: NextRequest) {
  const start = Date.now();
  const auth = await guard(req, "notifications.write");
  if (!auth.ok) return auth.response;

  let body: {
    id?: string;
    employeeId?: string;
    action?: string;
    hours?: number;
    enabled?: boolean;
    preferences?: {
      categories?: Partial<Record<NotificationCategory, boolean>>;
      quietHours?: boolean;
      digest?: boolean;
    };
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }

  const action = body.action;
  const id = body.id;

  if (!action || !VALID_ACTIONS.has(action)) {
    return error("E_VALIDATION", "`action` is required and must be known", 422, {
      hint: "One of: read, snooze, archive, kill_switch, flush_digest, preferences",
    });
  }

  // kill_switch is global — no id required. enabled defaults to true
  // (turning the switch ON stops all outbound notifications).
  if (action === "kill_switch") {
    const enabled = typeof body.enabled === "boolean" ? body.enabled : true;
    appendAudit({
      actor: auth.session.sub,
      actorRole: auth.session.role,
      action: enabled ? "notifications.kill_switch.on" : "notifications.kill_switch.off",
      subject: auth.session.sub,
      lawfulBasis: "legitimate_interests",
      purpose: "operational_control",
    });
    setKillSwitch(enabled);
    return success(
      { id: id ?? "global", action, at: NOW.toISOString(), enabled },
      {
        servedFrom: "live",
        asOf: NOW.toISOString(),
        latencyMs: Date.now() - start,
      },
    );
  }

  // Digest release and preference changes are per employee, not per message.
  if (action === "flush_digest" || action === "preferences") {
    const employeeId = body.employeeId;
    if (!employeeId) {
      return error("E_VALIDATION", "`employeeId` is required for this action", 422);
    }
    if (!employees.some((e) => e.id === employeeId)) {
      return error("E_NOT_FOUND", `Employee ${employeeId} not found`, 404);
    }
    const subject = subjectGuard(auth.session, employeeId, `notifications.${action}`);
    if (!subject.ok) return subject.response;
    if (action === "flush_digest") {
      const released = flushDigest(employeeId);
      return success(
        { employeeId, action, at: NOW.toISOString(), released },
        { servedFrom: "live", asOf: NOW.toISOString(), latencyMs: Date.now() - start },
      );
    }

    const patch = body.preferences ?? {};
    const next: NotificationPreferencesPatch = {};
    if (patch.categories && typeof patch.categories === "object") {
      const categories: Partial<Record<NotificationCategory, boolean>> = {};
      for (const [key, value] of Object.entries(patch.categories)) {
        if (
          typeof value === "boolean" &&
          ["journey", "request", "hrbp", "pulse", "system"].includes(key)
        ) {
          categories[key as NotificationCategory] = value;
        }
      }
      next.categories = categories;
    }
    if (typeof patch.quietHours === "boolean") next.quietHours = patch.quietHours;
    if (typeof patch.digest === "boolean") next.digest = patch.digest;
    const preferences = updatePreferences(employeeId, next);
    return success(
      { employeeId, action, at: NOW.toISOString(), preferences },
      { servedFrom: "live", asOf: NOW.toISOString(), latencyMs: Date.now() - start },
    );
  }

  if (!id) {
    return error("E_VALIDATION", "`id` is required for this action", 422);
  }

  const owner = ownerOfNotification(id);
  if (!owner) {
    return error("E_NOT_FOUND", `Notification ${id} not found`, 404);
  }
  const subject = subjectGuard(auth.session, owner, `notifications.${action}`);
  if (!subject.ok) return subject.response;

  let at: string;
  switch (action) {
    case "read":
      at = markRead(id);
      break;
    case "snooze": {
      const hours = typeof body.hours === "number" && body.hours > 0 ? body.hours : 1;
      at = snooze(id, hours);
      break;
    }
    case "archive":
      at = archive(id);
      break;
    default:
      return error("E_VALIDATION", `Unknown action '${action}'`, 422);
  }

  return success(
    { id, action, at },
    {
      servedFrom: "live",
      asOf: NOW.toISOString(),
      latencyMs: Date.now() - start,
    },
  );
}
