/**
 * ASTROLABE API — /api/v1/admin/connectors/events (GET)
 *
 * The event monitor: what has been admitted, what is waiting, what died.
 *
 * Three views, one place, because they answer three different questions a
 * deployment asks during an incident:
 *   - the outbox: what has been published and what is still retrying
 *   - the journey log: what the engine has actually seen
 *   - the dead letters: what was refused, and why
 */
import { NextRequest } from "next/server";
import { success } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { outboxSnapshot } from "@/lib/integrations/events";
import { eventStoreSnapshot } from "@/lib/events/store";
import { getDurableBackend } from "@/lib/persistence/durable";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;
  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.events.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "event monitor",
  });

  const outbox = outboxSnapshot();
  const store = eventStoreSnapshot();
  return success({
    outbox: {
      total: outbox.total,
      byState: outbox.byState,
      // The outbox is written through to the durable backend, so an entry
      // that has not been delivered yet survives a restart of the process.
      // The monitor says which backend that is, and whether it is actually
      // durable — the in-process backend loses everything on a restart, and
      // saying otherwise would be exactly the kind of promise this platform
      // refuses to make.
      durability: {
        writeThrough: true,
        backend: getDurableBackend().name,
        survivesRestart: getDurableBackend().name !== "memory",
      },
      entries: outbox.entries.map((e) => ({
        eventId: e.envelope.eventId,
        eventType: e.envelope.eventType,
        source: e.envelope.source,
        aggregateId: e.envelope.aggregateId,
        state: e.state,
        attempts: e.attempts,
        lastError: e.lastError,
        nextAttemptAt: e.nextAttemptAt,
        createdAt: e.createdAt,
        publishedAt: e.publishedAt,
      })),
    },
    admitted: {
      total: store.admitted.length,
      duplicateCollapsed: store.duplicateCount,
      events: store.admitted.map((e) => ({
        id: e.id,
        employeeId: e.employeeId,
        stepKey: e.stepKey,
        type: e.type,
        source: e.source,
        occurredAt: e.occurredAt,
        recordedAt: e.recordedAt,
      })),
    },
    deadLetters: store.deadLetter.map((d) => ({
      eventId: d.eventId,
      employeeId: d.employeeId,
      stepKey: d.stepKey,
      reason: d.reason,
      detail: d.detail,
      quarantinedAt: d.quarantinedAt,
    })),
  });
}
