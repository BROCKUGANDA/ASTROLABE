/**
 * ASTROLABE API — /api/v1/admin/integration/subscriptions
 *
 * GET   every webhook subscription with its state and secret PRESENCE (never
 *       the secret value).
 * POST  { action, ... } one of:
 *         register { connectorId, targetUrl, eventTypes?, secretRef? }
 *         suspend | resume | revoke { id }
 *
 * Outbound deliveries are signed with the referenced secret and published
 * through the platform outbox; see src/lib/integrations/subscriptions.ts.
 *
 * Role-gated server-side (`admin.events`, the integration console gate) and
 * audited on every call.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import {
  listSubscriptions,
  registerSubscription,
  resumeSubscription,
  revokeSubscription,
  subscriptionById,
  subscriptionSecretConfigured,
  suspendSubscription,
} from "@/lib/integrations/subscriptions";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function view() {
  return listSubscriptions().map((sub) => ({
    ...sub,
    // A boolean, computed server-side. The reference is a name; the value
    // never leaves the process.
    secretConfigured: subscriptionSecretConfigured(sub),
  }));
}

export async function GET(req: NextRequest) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.integration.subscriptions.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "integration_administration",
  });

  return success({ subscriptions: view() });
}

export async function POST(req: NextRequest) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;

  let body: {
    action?: string;
    id?: string;
    connectorId?: string;
    targetUrl?: string;
    eventTypes?: string[];
    secretRef?: string | null;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }

  try {
    switch (body.action) {
      case "register": {
        if (!body.connectorId || !body.targetUrl) {
          return error("E_VALIDATION", "`connectorId` and `targetUrl` are required", 422);
        }
        const sub = registerSubscription({
          connectorId: body.connectorId,
          targetUrl: body.targetUrl,
          eventTypes: body.eventTypes,
          secretRef: body.secretRef ?? null,
          actor: auth.session.sub,
        });
        appendAudit({
          actor: auth.session.sub,
          actorRole: auth.session.role,
          action: "admin.integration.subscription.register",
          subject: sub.id,
          lawfulBasis: "legitimate_interests",
          purpose: "integration_administration",
        });
        return success({ subscription: sub });
      }
      case "suspend":
      case "resume":
      case "revoke": {
        if (!body.id || !subscriptionById(body.id)) {
          return error("E_NOT_FOUND", "Unknown subscription", 404);
        }
        const sub =
          body.action === "suspend"
            ? suspendSubscription(body.id)
            : body.action === "resume"
              ? resumeSubscription(body.id)
              : revokeSubscription(body.id);
        appendAudit({
          actor: auth.session.sub,
          actorRole: auth.session.role,
          action: `admin.integration.subscription.${body.action}`,
          subject: sub.id,
          lawfulBasis: "legitimate_interests",
          purpose: "integration_administration",
        });
        return success({ subscription: sub });
      }
      default:
        return error("E_VALIDATION", "Unknown action", 422, {
          hint: "action must be one of: register, suspend, resume, revoke",
        });
    }
  } catch (err) {
    return error(
      "E_CONFLICT",
      err instanceof Error ? err.message : "Subscription action failed",
      409,
    );
  }
}
