/**
 * ASTROLABE API — /api/v1/admin/execution (GET snapshot, POST operator actions)
 *
 * The asynchronous execution layer's control surface (§9): queue depth and
 * dead-letter list, circuit-breaker state, and the four actions an operator
 * needs — enqueue a connector sync, run a worker tick, retry a dead-lettered
 * job, or discard one with a reason. Every action is role-gated and audited;
 * a job id from the body is only ever a reference, never an identity.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { enqueueConnectorSync } from "@/lib/connectors/framework";
import { publishSubscriptions } from "@/lib/integrations/subscriptions";
import {
  discardDeadLetterJob,
  executionSnapshot,
  processDueJobs,
  retryDeadLetterJob,
} from "@/lib/execution/queue";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const start = Date.now();
  const auth = await guard(req, "admin.execution");
  if (!auth.ok) return auth.response;
  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.execution.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
  });
  const snapshot = executionSnapshot();
  return success(snapshot, {
    servedFrom: "deterministic",
    asOf: snapshot.worker.lastTickAt ?? new Date().toISOString(),
    latencyMs: Date.now() - start,
  });
}

interface ExecutionAction {
  action?: string;
  connectorId?: string;
  idempotencyKey?: string;
  dryRun?: boolean;
  jobId?: string;
  reason?: string;
}

export async function POST(req: NextRequest) {
  const auth = await guard(req, "admin.execution");
  if (!auth.ok) return auth.response;

  let body: ExecutionAction;
  try {
    body = (await req.json()) as ExecutionAction;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }

  const audit = (action: string, subject: string, purpose?: string) =>
    appendAudit({
      actor: auth.session.sub,
      actorRole: auth.session.role,
      action,
      subject,
      lawfulBasis: "legitimate_interests",
      purpose,
    });

  switch (body.action) {
    case "enqueue_sync": {
      if (!body.connectorId || typeof body.connectorId !== "string") {
        return error("E_VALIDATION", "`connectorId` is required for enqueue_sync", 422);
      }
      let result;
      try {
        result = enqueueConnectorSync(body.connectorId, {
          dryRun: body.dryRun === true,
          idempotencyKey: body.idempotencyKey,
        });
      } catch (err) {
        return error("E_NOT_FOUND", err instanceof Error ? err.message : String(err), 404, {
          retryable: false,
        });
      }
      audit("admin.execution.enqueue", body.connectorId, result.job.id);
      return success(result);
    }

    case "run_due": {
      const summary = await processDueJobs();
      // The worker's tick does both halves; an operator-triggered tick must
      // not leave queued webhook deliveries behind.
      const published = await publishSubscriptions();
      audit(
        "admin.execution.run_due",
        "execution-queue",
        JSON.stringify({ ...summary, published }),
      );
      return success({ ...summary, published });
    }

    case "retry": {
      if (!body.jobId) return error("E_VALIDATION", "`jobId` is required for retry", 422);
      const job = retryDeadLetterJob(body.jobId, auth.session.sub);
      if (!job) {
        return error("E_CONFLICT", `Job ${body.jobId} is not in the dead-letter list.`, 409, {
          retryable: false,
        });
      }
      audit("admin.execution.retry", job.id, job.target);
      return success(job);
    }

    case "discard": {
      if (!body.jobId) return error("E_VALIDATION", "`jobId` is required for discard", 422);
      if (!body.reason || typeof body.reason !== "string") {
        return error("E_VALIDATION", "`reason` is required to discard a job", 422);
      }
      const job = discardDeadLetterJob(body.jobId, auth.session.sub, body.reason);
      if (!job) {
        return error("E_CONFLICT", `Job ${body.jobId} is not in the dead-letter list.`, 409, {
          retryable: false,
        });
      }
      audit("admin.execution.discard", job.id, body.reason);
      return success(job);
    }

    default:
      return error(
        "E_VALIDATION",
        "`action` must be one of enqueue_sync, run_due, retry, discard",
        422,
      );
  }
}
