/**
 * ASTROLABE API — /api/v1/admin/connectors/contracts (GET)
 *
 * The canonical data model, as data. The field registry is what makes
 * "who owns this field" a lookup instead of an argument, so it belongs in
 * the control centre where the mapping editor lives.
 */
import { NextRequest } from "next/server";
import { success } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { FIELD_OWNERSHIP, type CanonicalKind } from "@/lib/integrations/contracts";
import { EVENT_ENVELOPE_VERSION, EVENT_TYPES } from "@/lib/integrations/events";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;
  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.contracts.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "canonical field ownership registry",
  });

  const kinds = Object.keys(FIELD_OWNERSHIP) as CanonicalKind[];
  return success({
    envelopeVersion: EVENT_ENVELOPE_VERSION,
    eventTypes: EVENT_TYPES,
    kinds: kinds.map((kind) => ({
      kind,
      fields: FIELD_OWNERSHIP[kind].map((f) => ({
        field: f.field,
        owner: f.owner,
        precedence: f.precedence,
        classification: f.classification,
        syncDirection: f.syncDirection,
        purposes: f.purposes,
        freshness: f.freshness,
        required: f.required,
      })),
    })),
  });
}
