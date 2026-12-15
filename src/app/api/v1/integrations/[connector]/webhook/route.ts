/**
 * ASTROLABE API — /api/v1/integrations/[connector]/webhook (POST)
 *
 * The machine front door for upstream systems. Not a browser surface: no
 * session cookie is accepted here. Authentication is HMAC-SHA256 over the
 * raw body (`x-astrolabe-signature: sha256=<hex>`, keyed by
 * `ASTROLABE_WEBHOOK_SECRET_<CONNECTOR>`) plus an `x-astrolabe-timestamp`
 * within ±5 minutes to blunt replay. Failures are 401/400 with no detail
 * about which check failed beyond the reason code, and are audited.
 *
 * The payload shape is a single journey event (see `JourneyEvent`) or an
 * array of them. Events are admitted through the same idempotent ingestion
 * as every other source, so a redelivered webhook is free.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { appendAudit } from "@/lib/privacy/audit";
import {
  connectorById,
  connectorManifest,
  verifyWebhookSignature,
  webhookEventId,
} from "@/lib/connectors/framework";
import { ingestEvents } from "@/lib/events/store";
import { resolveSecret } from "@/lib/integrations/secrets";
import { enforceRateLimit } from "@/lib/api/rate-limit";
import { RATE_LIMITS } from "@/lib/rate-limit";
import { logger } from "@/lib/logger";

export const dynamic = "force-dynamic";

export async function POST(req: NextRequest, ctx: { params: Promise<{ connector: string }> }) {
  const { connector } = await ctx.params;
  const found = connectorById(connector);
  if (!found) {
    // Do not reveal which ids exist.
    return error("E_NOT_FOUND", "Unknown connector.", 404);
  }

  // A suspended or revoked connector accepts nothing, however valid the
  // signature: an operator pausing a source expects the pause to hold.
  const manifest = connectorManifest(connector);
  if (manifest && manifest.state !== "active") {
    appendAudit({
      actor: `connector:${connector}`,
      actorRole: "system",
      action: "integration.webhook.rejected",
      subject: connector,
      lawfulBasis: "legitimate_interests",
      purpose: `connector_${manifest.state}`,
    });
    return error("E_FORBIDDEN", "This connector is not accepting events.", 403);
  }

  // Authenticate the caller before doing any work on the body.
  const gate = enforceRateLimit(req, "general", RATE_LIMITS.general, `webhook:${connector}`);
  if (!gate.ok) {
    return gate.response ?? error("E_RATE_LIMIT", "Too many requests. Please wait.", 429);
  }

  const secretRef = `ASTROLABE_WEBHOOK_SECRET_${connector.toUpperCase().replace(/[^A-Z0-9]/g, "_")}`;
  const secret = resolveSecret(secretRef) ?? resolveSecret("ASTROLABE_WEBHOOK_SECRET") ?? undefined;
  const rawBody = await req.text();
  const verification = verifyWebhookSignature({
    rawBody,
    signatureHeader: req.headers.get("x-astrolabe-signature"),
    timestampHeader: req.headers.get("x-astrolabe-timestamp"),
    secret,
  });
  if (!verification.ok) {
    appendAudit({
      actor: `connector:${connector}`,
      actorRole: "system",
      action: "integration.webhook.rejected",
      subject: connector,
      lawfulBasis: "legitimate_interests",
      purpose: verification.reason ?? "unknown",
    });
    logger.warn("webhook rejected", { connector, reason: verification.reason });
    // 401 for auth failures, 400 for a missing/stale timestamp, and never
    // echo which part failed beyond the coarse reason code.
    const status = verification.reason === "stale_timestamp" ? 400 : 401;
    return error("E_UNAUTHORIZED", "Webhook authentication failed.", status);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawBody) as unknown;
  } catch {
    return error("E_BAD_BODY", "Body must be JSON.", 400);
  }

  const rawEvents = Array.isArray(parsed) ? parsed : [parsed];
  const events = rawEvents.map((e) => {
    if (typeof e !== "object" || e === null) return e;
    const rec = e as Record<string, unknown>;
    // Connectors may omit `id`; derive a deterministic one from the
    // upstream natural key so redelivery collapses in ingestion.
    if (typeof rec.id !== "string" || rec.id.length === 0) {
      const natural =
        String(rec.upstreamId ?? rec.employeeId ?? "") +
        "|" +
        String(rec.stepKey ?? "") +
        "|" +
        String(rec.occurredAt ?? "");
      return { ...rec, id: webhookEventId(connector, natural) };
    }
    return rec;
  });

  const report = ingestEvents(events);
  appendAudit({
    actor: `connector:${connector}`,
    actorRole: "system",
    action: "integration.webhook.ingest",
    subject: connector,
    lawfulBasis: "legitimate_interests",
    purpose: `admitted=${report.accepted.length} duplicates=${report.duplicates} quarantined=${report.quarantined.length}`,
  });
  return success({
    accepted: report.accepted.length,
    duplicates: report.duplicates,
    quarantined: report.quarantined.length,
    totals: report.totals,
  });
}
