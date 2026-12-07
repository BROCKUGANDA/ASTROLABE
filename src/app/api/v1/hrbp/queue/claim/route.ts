/**
 * ASTROLABE API — /api/v1/hrbp/queue/claim (POST)
 *
 * "Claim this case."
 *
 * The HRBP queue used to toast "Case claimed — employee notified" and
 * change nothing: no claim was recorded, no notification was delivered, and
 * the card looked exactly as it had a second earlier. A toast that claims a
 * world-state change nobody can observe is the kind of promise this
 * platform refuses to make.
 *
 * So the claim is real now, in the two places it can honestly live:
 *
 *   - the AUDIT CHAIN: who claimed which case, when, under which purpose.
 *     This is the platform's system of record for actions, and it is
 *     hash-chained, so a claim cannot be quietly forgotten.
 *   - the EMPLOYEE'S INBOX: a real notification, put through the delivery
 *     policy — consent, quiet hours, leave, the kill switch and the digest
 *     all apply. If the policy suppresses it, this route says so and the
 *     interface says so too.
 *
 * The card state itself is still per-session (the queue is rebuilt from the
 * pack on every load), so the response says plainly what is durable (the
 * audit row) and what is not (the badge on this browser).
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { employees } from "@/lib/data/pack";
import { guard, purposeHeader } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { isPulsePurpose } from "@/lib/privacy/access";
import { deliverNotification } from "@/lib/notifications/store";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  const started = Date.now();
  const auth = await guard(req, "hrbp.queue");
  if (!auth.ok) return auth.response;
  const session = auth.session;

  const purpose = purposeHeader(req);
  if (!isPulsePurpose(purpose)) {
    return error("E_FORBIDDEN", "Claiming a case requires a declared purpose.", 403, {
      hint: "Send X-Purpose: early_warning.",
      retryable: false,
    });
  }

  let body: { employeeId?: string };
  try {
    body = (await req.json()) as { employeeId?: string };
  } catch {
    return error("E_VALIDATION", "Body must be JSON naming the case.", 400);
  }

  const employeeId = body.employeeId?.trim();
  if (!employeeId) {
    return error("E_VALIDATION", "employeeId is required.", 400);
  }
  const employee = employees.find((e) => e.id === employeeId);
  if (!employee) {
    return error("E_NOT_FOUND", "That case is not in the queue.", 404);
  }
  // Row-level scope: an HRBP may only claim a case inside their portfolio.
  if (session.role === "hrbp" && session.scope.length > 0 && !session.scope.includes(employeeId)) {
    return error("E_FORBIDDEN", "That case is outside your portfolio.", 403, {
      hint: "Ask an administrator if you need the scope.",
      retryable: false,
    });
  }

  const claimedAt = new Date().toISOString();
  appendAudit({
    actor: session.sub,
    actorRole: session.role,
    action: "hrbp.queue.claim",
    subject: employeeId,
    lawfulBasis: "legitimate_interests",
    purpose,
  });

  const delivery = deliverNotification({
    employeeId,
    type: "escalation",
    category: "hrbp",
    priority: "urgent",
    title: "Your HR business partner has picked this up",
    titleAr: "شريك الموارد البشرية قد أخذ هذه الحالة",
    body: `${session.name ?? "Your HRBP"} is looking into your case now.`,
    bodyAr: `${session.name ?? "شريك الموارد البشرية"} يتابع حالتك الآن.`,
  });

  return success(
    {
      employeeId,
      claimedBy: session.sub,
      claimedByName: session.name ?? session.sub,
      claimedAt,
      // What is durable: the audit row above. What is not: the badge on this
      // card, which is rebuilt from the pack on the next load.
      durable: ["audit_chain"],
      sessionOnly: ["queue_badge"],
      notification: {
        status: delivery.status,
        reasons: delivery.reasons,
        heldForDigest: delivery.heldForDigest,
        id: delivery.notification?.id ?? null,
      },
    },
    { servedFrom: "live", asOf: claimedAt, latencyMs: Date.now() - started },
  );
}
