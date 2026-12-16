/**
 * ASTROLABE — Connector sync scheduler (§9, integration directive §9).
 *
 * The connector framework can run a sync (`runConnectorSync`) and can queue one
 * durably (`enqueueConnectorSync`), but nothing decided WHEN: a manifest's
 * `sync.intervalMinutes` was configuration nobody read. This module is that
 * decision, and nothing else:
 *
 *   - `dueConnectors(now)` returns the active connectors whose last attempt is
 *     older than their interval (or which never ran);
 *   - `runSchedulerTick(now)` enqueues each one through the existing idempotent
 *     queue call, keyed by the interval WINDOW, so a tick that fires twice (or
 *     two ticks in the same window) enqueues one job, not two;
 *   - the outcome per connector is recorded (enqueued / not due / skipped) so
 *     the Integration Control Centre can show what the scheduler did and why.
 *
 * It deliberately does not fetch, map or ingest anything itself, and it never
 * bypasses the queue's retry, dead-letter or circuit breaker. Webhook-first
 * connectors still prefer their webhook; the schedule is the reconciliation
 * fallback the directive asks for.
 */

import { listConnectors, enqueueConnectorSync } from "@/lib/connectors/framework";

export interface SchedulerDecision {
  connectorId: string;
  name: string;
  /** Why this connector was or was not enqueued. */
  outcome: "enqueued" | "not_due" | "skipped" | "duplicate";
  reason: string;
  intervalMinutes: number | null;
  lastAttemptAt: string | null;
  nextDueAt: string | null;
  jobId: string | null;
}

export interface SchedulerTick {
  at: string;
  decisions: SchedulerDecision[];
  enqueued: number;
}

/** The interval window a run belongs to, so two ticks in one window collapse. */
function windowKey(connectorId: string, intervalMinutes: number, now: Date): string {
  const bucket = Math.floor(now.getTime() / (intervalMinutes * 60_000));
  // Tenant-qualified for the same reason as the queue keys: one tenant today,
  // a key shape that cannot collide if that ever changes.
  return `default:connector_sync:${connectorId}:${intervalMinutes}:${bucket}`;
}

function nextDue(lastAttemptAt: string | null, intervalMinutes: number): string | null {
  if (!lastAttemptAt) return null;
  return new Date(Date.parse(lastAttemptAt) + intervalMinutes * 60_000).toISOString();
}

/**
 * Decide, for every connector, whether a sync is due. Pure over the registry's
 * current state and the supplied clock.
 */
export function dueConnectors(now: Date = new Date()): SchedulerDecision[] {
  const decisions: SchedulerDecision[] = [];
  for (const connector of listConnectors()) {
    const interval = connector.sync.intervalMinutes ?? null;
    const base = {
      connectorId: connector.id,
      name: connector.name,
      intervalMinutes: interval,
      lastAttemptAt: connector.lastAttemptAt,
    };

    if (connector.state === "revoked" || connector.state === "suspended") {
      decisions.push({
        ...base,
        outcome: "skipped",
        reason: `${connector.state}: no sync is scheduled`,
        nextDueAt: null,
        jobId: null,
      });
      continue;
    }
    if (connector.sync.mode === "manual" || interval === null) {
      decisions.push({
        ...base,
        outcome: "not_due",
        reason: "manual sync only",
        nextDueAt: null,
        jobId: null,
      });
      continue;
    }
    if (!connector.secretConfigured) {
      decisions.push({
        ...base,
        outcome: "skipped",
        reason: "authentication secret is not configured",
        nextDueAt: null,
        jobId: null,
      });
      continue;
    }

    const due = nextDue(connector.lastAttemptAt, interval);
    const isDue = due === null || Date.parse(due) <= now.getTime();
    decisions.push({
      ...base,
      outcome: isDue ? "enqueued" : "not_due",
      reason: isDue ? "interval elapsed" : "interval not elapsed",
      nextDueAt: due,
      jobId: null,
    });
  }
  return decisions;
}

/**
 * One scheduler tick: enqueue every connector that is due. The queue's
 * idempotency key makes the tick safe to run as often as you like.
 */
export function runSchedulerTick(now: Date = new Date()): SchedulerTick {
  const decisions = dueConnectors(now).map((decision) => {
    if (decision.outcome !== "enqueued" || decision.intervalMinutes === null) return decision;
    try {
      const result = enqueueConnectorSync(decision.connectorId, {
        idempotencyKey: windowKey(decision.connectorId, decision.intervalMinutes, now),
        now,
      });
      // The queue reports whether this call created the job or found one.
      const created = !result.deduped;
      return {
        ...decision,
        outcome: created ? ("enqueued" as const) : ("duplicate" as const),
        reason: created ? "interval elapsed" : "already enqueued for this window",
        jobId: result.job.id,
      };
    } catch (err) {
      return {
        ...decision,
        outcome: "skipped" as const,
        reason: err instanceof Error ? err.message : String(err),
      };
    }
  });
  return {
    at: now.toISOString(),
    decisions,
    enqueued: decisions.filter((d) => d.outcome === "enqueued").length,
  };
}
