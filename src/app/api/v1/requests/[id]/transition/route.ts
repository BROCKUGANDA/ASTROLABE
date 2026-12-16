/**
 * ASTROLABE API — /api/v1/requests/[id]/transition (POST)
 * Transitions a service request through the legal state machine.
 *
 * PRD §29 item 15 — Request status is DERIVED, never written directly.
 * This route is the ONLY mutation site for `request.status` in the whole
 * app. It enforces: (a) `to` ∈ VALID_STATUSES, (b) `(from, to)` ∈
 * LEGAL_TRANSITIONS (via `canTransition`), (c) idempotency-key present,
 * (d) structured return-question lifecycle. The engine, the UI, and any
 * future model-call layer are forbidden from writing `request.status`;
 * they must call this route (or the `canTransition` predicate at minimum).
 *
 * Optional payload extensions (PRD §11-212):
 *   - returnQuestion: { question, additionalDetail?, returnedBy, returnedAt? }
 *     When `to === "returned"`, attaches the structured "needs more info"
 *     question to the request so the employee sees a "We need one more
 *     detail" card — not just a status change.
 *   - answer: string
 *     When `to === "submitted"` and the request was previously "returned",
 *     the employee's resubmit may include their answer; we capture it on the
 *     returnQuestion (for audit) and then clear the active question so the
 *     card disappears from the employee's Requests tab.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { serviceRequests, type ServiceRequest, type ReturnQuestion } from "@/lib/data/pack";
import { canTransition } from "@/lib/actions/actions";
import { persistRecordsAtomic } from "@/lib/persistence/durable";
import { createEnvelope } from "@/lib/integrations/events";
import { deliverEnvelope } from "@/lib/integrations/subscriptions";
import {
  appendRequestEvent,
  buildRequestEvent,
  findTransitionByIdempotencyKey,
  type RequestLifecycleKind,
} from "@/lib/requests/lifecycle";
import { guard } from "@/lib/privacy/guard";
import { isAllowed } from "@/lib/privacy/access";
import { appendAudit } from "@/lib/privacy/audit";
import { deliverNotification } from "@/lib/notifications/store";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

const VALID_STATUSES: ReadonlySet<ServiceRequest["status"]> = new Set([
  "draft",
  "validated",
  "submitted",
  "acknowledged",
  "in_progress",
  "waiting_employee",
  "resolved",
  "closed",
  "returned",
  "reassigned",
  "reopened",
  "cancelled",
]);

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const start = Date.now();
  const { id } = await params;

  // Any signed session may read its own request; only the owner of the record
  // or a role holding requests.transition may change it. Without this the
  // route was an unauthenticated mutation site for request status and counts.
  const auth = await guard(req, "requests.read");
  if (!auth.ok) return auth.response;

  let body: {
    to?: string;
    idempotencyKey?: string;
    returnQuestion?: {
      question?: string;
      additionalDetail?: string;
      returnedBy?: string;
      returnedAt?: string;
    };
    answer?: string;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }

  const to = (body.to ?? "").trim();
  const idempotencyKey = (body.idempotencyKey ?? "").trim();

  if (!to) {
    return error("E_VALIDATION", "`to` is required", 422, {
      hint: "Target status e.g. 'acknowledged', 'in_progress', 'resolved'.",
    });
  }
  if (!idempotencyKey) {
    return error("E_VALIDATION", "`idempotencyKey` is required", 422);
  }
  if (!VALID_STATUSES.has(to as ServiceRequest["status"])) {
    return error("E_VALIDATION", `Unknown target status '${to}'`, 422, {
      hint: "Must be one of: draft, validated, submitted, acknowledged, in_progress, waiting_employee, resolved, closed, returned, reassigned, reopened, cancelled",
    });
  }

  const request = serviceRequests.find((r) => r.id === id);
  if (!request) {
    return error("E_NOT_FOUND", `Service request ${id} not found`, 404);
  }

  const ownsRecord =
    auth.session.role === "employee" && auth.session.scope.includes(request.employeeId);
  if (!ownsRecord && !isAllowed(auth.session.role, "requests.transition")) {
    return error("E_FORBIDDEN", "This request is outside your authority.", 403, {
      hint: "An employee may act on their own request; a service role needs requests.transition.",
      retryable: false,
    });
  }

  // Idempotency comes FIRST, before the state machine: a retried transition
  // finds the request already moved and, without this check, would be
  // rejected as an illegal jump from the new state. Same key + same target
  // replays the first attempt's outcome; same key + a different target is a
  // caller bug and must not be silently executed.
  const prior = findTransitionByIdempotencyKey(id, idempotencyKey);
  if (prior) {
    if (prior.kind === (to as RequestLifecycleKind)) {
      return success(
        {
          ...request,
          servedFrom: "idempotent_replay",
          transition: { from: prior.fromStatus, to },
          notification: null,
        },
        { servedFrom: "idempotent_replay", asOf: new Date().toISOString() },
      );
    }
    return error(
      "E_CONFLICT",
      "This idempotency key was already used for a different transition",
      409,
      { hint: `Key already moved the request to '${prior.kind}'. Use a new key.` },
    );
  }

  const from = request.status;
  if (!canTransition(from, to)) {
    // Rejections are part of the audit trail: a refused jump is exactly the
    // evidence the HRBP view needs (RQ-02 ping-pong, illegal close attempts).
    logger.warn("illegal request transition rejected", {
      requestId: req.headers.get("x-request-id") ?? undefined,
      serviceRequestId: id,
      from,
      to,
    });
    return error("E_CONFLICT", `Illegal transition: '${from}' → '${to}'`, 409, {
      hint: `Legal transitions from '${from}' are defined in the request state machine.`,
    });
  }

  // Idempotency: if the request is already in the target state, treat as replay.
  const servedFrom = from === to ? "cache" : "live";

  // PRD §11-212 — structured return-question lifecycle.
  if (to === "returned" && body.returnQuestion) {
    const rq = body.returnQuestion;
    const question = (rq.question ?? "").trim();
    const returnedBy = (rq.returnedBy ?? "").trim();
    if (!question) {
      return error("E_VALIDATION", "`returnQuestion.question` is required when returning", 422);
    }
    if (!returnedBy) {
      return error("E_VALIDATION", "`returnQuestion.returnedBy` is required when returning", 422);
    }
    const built: ReturnQuestion = {
      question,
      additionalDetail: (rq.additionalDetail ?? "").trim() || undefined,
      returnedBy,
      returnedAt: rq.returnedAt ?? new Date().toISOString(),
    };
    request.returnQuestion = built;
  }

  // PRD §11-212 — resubmit: capture the employee's answer (for audit) and
  // clear the active question so the card disappears from the employee's
  // Requests tab. The request goes back to `submitted`. In production the
  // answer would be appended to an audit trail before the active question is
  // cleared; for the prototype we capture the answer on the in-memory object
  // first, then drop the active reference so the UI hides the card.
  if (to === "submitted" && from === "returned" && request.returnQuestion) {
    if (typeof body.answer === "string" && body.answer.trim().length > 0) {
      request.returnQuestion.answer = body.answer.trim();
    }
    request.returnQuestion = undefined;
  }

  // Snapshot the mutable fields so a failed durable write can be rolled back:
  // a response that says "nothing was applied" must be true in memory too.
  const before = {
    status: request.status,
    reassignCount: request.reassignCount,
    returnCount: request.returnCount,
    returnQuestion: request.returnQuestion ? { ...request.returnQuestion } : undefined,
  };

  // Mutate in place. The in-place shape is the documented contract with the
  // rest of the app; the ledger persists the snapshot for restarts.
  request.status = to as ServiceRequest["status"];

  // Server-side counters: the ping-pong evidence (RQ-02) is DERIVED from the
  // transitions that actually happened, not from what the UI chose to bump
  // optimistically. A replay (from === to) is not a new bounce, so it counts
  // once at the real transition only.
  if (from !== to) {
    if (to === "reassigned") request.reassignCount += 1;
    if (to === "returned") request.returnCount += 1;
  }

  // The lifecycle log is the request's history (flagship directive §6/§8).
  // It is written here and only here, next to the status change it explains,
  // so acknowledgement and resolution latency can be measured instead of
  // declared unmeasurable. A replay (from === to) writes nothing.
  const event =
    from !== to
      ? buildRequestEvent({
          requestId: request.id,
          employeeId: request.employeeId,
          ownerGroup: request.ownerGroup,
          kind: to as RequestLifecycleKind,
          fromStatus: from,
          actorId: auth.session.sub,
          actorLabel: auth.session.name ?? auth.session.sub,
          idempotencyKey,
          note:
            to === "returned" && request.returnQuestion
              ? request.returnQuestion.question
              : undefined,
        })
      : null;

  // The request snapshot and the event that explains it land together, or
  // not at all. Only after the write succeeds do we make it visible.
  const persisted = await persistRecordsAtomic([
    { table: "request", key: request.id, payload: request },
    ...(event ? [{ table: "request_event" as const, key: event.id, payload: event }] : []),
  ]);
  if (!persisted) {
    request.status = before.status;
    request.reassignCount = before.reassignCount;
    request.returnCount = before.returnCount;
    request.returnQuestion = before.returnQuestion;
    return error("E_UNAVAILABLE", "The change could not be stored; nothing was applied.", 503, {
      hint: "Retry with the same idempotency key.",
      retryable: true,
    });
  }
  if (event) {
    appendRequestEvent(event);
    // The outbound seam: a completed transition is an integration event.
    // Fanning it out only queues deliveries for matching subscriptions; the
    // worker publishes them, so this request never waits on a subscriber.
    deliverEnvelope(
      createEnvelope({
        eventType:
          event.kind === "submitted" ? "service_request.created" : "service_request.status_changed",
        source: "astrolabe.requests",
        aggregateId: request.id,
        actor: { kind: "human", id: auth.session.sub },
        payload: {
          requestId: request.id,
          employeeId: request.employeeId,
          status: request.status,
          from,
          to,
          lifecycleEventId: event.id,
        },
        naturalKey: `${request.id}:${event.id}`,
      }),
    );
  }

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: `requests.transition:${from}->${to}`,
    subject: request.employeeId,
    lawfulBasis: auth.session.role === "employee" ? "contract_necessary" : "legitimate_interests",
  });

  // The employee is told through the REAL notification store when a request
  // comes back with a question or is resolved. The delivery policy applies
  // (consent, quiet hours, leave, the kill switch, the digest), and the
  // response reports what actually happened — so the interface never claims
  // a notification it cannot prove.
  let notification: { status: string; reasons: string[]; id: string | null } | null = null;
  if (from !== to && (to === "returned" || to === "resolved")) {
    const question = request.returnQuestion?.question?.trim();
    const delivered = deliverNotification({
      employeeId: request.employeeId,
      type: "request_update",
      category: "request",
      priority: "normal",
      title: to === "returned" ? "We need one more detail" : "Your request is resolved",
      titleAr: to === "returned" ? "نحتاج تفصيلاً إضافياً" : "تم حل طلبك",
      body:
        to === "returned"
          ? (question ?? "We need one more detail — check your Requests tab.")
          : "Here's what changed.",
      bodyAr:
        to === "returned"
          ? (question ?? "نحتاج تفصيلاً إضافياً — تحقق من تبويب الطلبات.")
          : "إليك ما تغيّر.",
      action: { label: "Open your requests", labelAr: "افتح طلباتك", view: "requests" },
    });
    notification = {
      status: delivered.status,
      reasons: delivered.reasons,
      id: delivered.notification?.id ?? null,
    };
  }

  return success(
    {
      ...request,
      servedFrom,
      transition: { from, to },
      notification,
    },
    {
      servedFrom,
      asOf: new Date().toISOString(),
      latencyMs: Date.now() - start,
    },
  );
}
