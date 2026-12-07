/**
 * ASTROLABE API — /api/v1/admin/connectors/[id] (POST)
 *
 * One guarded entry point for every lifecycle operation on a connector:
 * sync, dry run, suspend, resume, revoke, configuration validation,
 * configuration update, connection test and cursor reset.
 *
 * Every action is audited with the actor and the connector, because the
 * operations console is where the questions "who changed this connection,
 * and when" are answered from.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import {
  connectorManifest,
  listConnectors,
  previewMapping,
  resetConnectorHealth,
  resumeConnector,
  revokeConnector,
  runConnectorSync,
  setConnectorCursor,
  setConnectorMapping,
  suspendConnector,
  updateConnectorConfig,
  validateConnectorConfig,
  validateMapping,
} from "@/lib/connectors/framework";
import type { ConnectorMapping } from "@/lib/integrations/mapping";

export const dynamic = "force-dynamic";

type Action =
  | "sync"
  | "dry_run"
  | "suspend"
  | "resume"
  | "revoke"
  | "validate_config"
  | "update_config"
  | "validate_mapping"
  | "set_mapping"
  | "preview_mapping"
  | "test"
  | "reset_cursor";

export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;

  const { id } = await ctx.params;
  const manifest = connectorManifest(id);
  if (!manifest) {
    return error("E_NOT_FOUND", "Unknown connector.", 404, { retryable: false });
  }

  let body: {
    action?: Action;
    config?: Record<string, unknown>;
    cursor?: string;
    mapping?: ConnectorMapping;
    payload?: unknown;
  };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }

  const action = body.action;
  const audit = (purpose: string) =>
    appendAudit({
      actor: auth.session.sub,
      actorRole: auth.session.role,
      action: `admin.connectors.${action}`,
      subject: id,
      lawfulBasis: "legitimate_interests",
      purpose,
    });

  switch (action) {
    case "sync":
    case "dry_run": {
      const result = await runConnectorSync(id, { dryRun: action === "dry_run" });
      audit(
        result.skippedReason ??
          `admitted=${result.report?.accepted.length ?? 0} pulled=${result.pulled}`,
      );
      if (result.skippedReason?.startsWith("sync_failed")) {
        return error("E_UPSTREAM", result.skippedReason, 502, {
          retryable: true,
          hint: result.errorClass ? `classified as ${result.errorClass}` : undefined,
        });
      }
      if (result.skippedReason?.startsWith("revoked")) {
        return error("E_FORBIDDEN", result.skippedReason, 403, { retryable: false });
      }
      return success(result);
    }

    case "suspend": {
      const outcome = suspendConnector(id);
      if (!outcome.ok) return error("E_FORBIDDEN", outcome.reason, 409);
      audit("suspended");
      return success(outcome.manifest);
    }

    case "resume": {
      const outcome = resumeConnector(id);
      if (!outcome.ok) return error("E_FORBIDDEN", outcome.reason, 409);
      audit("resumed");
      return success(outcome.manifest);
    }

    case "revoke": {
      const outcome = revokeConnector(id);
      if (!outcome.ok) return error("E_FORBIDDEN", outcome.reason, 409);
      audit("revoked");
      return success(outcome.manifest);
    }

    case "validate_mapping": {
      const mapping = body.mapping;
      if (!mapping || typeof mapping !== "object") {
        return error("E_VALIDATION", "A mapping is required.", 422, { retryable: false });
      }
      const validation = validateMapping(mapping);
      audit(`mapping_valid=${validation.ok} issues=${validation.issues.length}`);
      return success(validation);
    }

    case "set_mapping": {
      const mapping = body.mapping;
      if (!mapping || typeof mapping !== "object") {
        return error("E_VALIDATION", "A mapping is required.", 422, { retryable: false });
      }
      const outcome = setConnectorMapping(id, mapping);
      if (!outcome.ok) {
        audit(`mapping_rejected issues=${outcome.issues.length}`);
        return error("E_VALIDATION", "The mapping does not satisfy the contract.", 422, {
          hint: outcome.issues.map((i) => `${i.field}: ${i.detail}`).join("; "),
          retryable: false,
        });
      }
      audit(`mapping_set kind=${mapping.kind} fields=${mapping.rules.length}`);
      return success(outcome.manifest);
    }

    case "preview_mapping": {
      const mapping = body.mapping ?? manifest.mapping;
      if (!mapping) {
        return error("E_VALIDATION", "This connector has no mapping to preview.", 422, {
          retryable: false,
        });
      }
      const preview = previewMapping(mapping, body.payload);
      audit(`mapping_preview ok=${preview.ok}`);
      return success(preview);
    }

    case "validate_config": {
      const validation = validateConnectorConfig(id, body.config ?? {});
      audit(`valid=${validation.ok} issues=${validation.issues.length}`);
      return success(validation);
    }

    case "update_config": {
      const outcome = updateConnectorConfig(
        id,
        (body.config ?? {}) as Record<string, string | number | boolean>,
      );
      if (!outcome.ok) {
        audit(`rejected issues=${outcome.issues.length}`);
        return error("E_VALIDATION", "The configuration is not valid.", 422, {
          hint: outcome.issues.map((i) => `${i.field}: ${i.detail}`).join("; "),
          retryable: false,
        });
      }
      audit(`updated keys=${Object.keys(body.config ?? {}).join(",")}`);
      return success(outcome.manifest);
    }

    case "test": {
      // A connection test is a dry run: it pulls and validates without
      // admitting anything into the log.
      const result = await runConnectorSync(id, { dryRun: true });
      audit(`test pulled=${result.pulled} skipped=${result.skippedReason ?? "none"}`);
      return success({
        reachable: !result.skippedReason?.startsWith("sync_failed"),
        pulled: result.pulled,
        skippedReason: result.skippedReason ?? null,
        errorClass: result.errorClass ?? null,
      });
    }

    case "reset_cursor": {
      const ok = setConnectorCursor(id, body.cursor ?? "");
      audit(`cursor_reset=${ok}`);
      return success({ reset: ok });
    }

    default:
      return error("E_VALIDATION", "Unknown action.", 400, {
        hint: "sync | dry_run | suspend | resume | revoke | validate_config | update_config | test | reset_cursor",
        retryable: false,
      });
  }
}

/** The current state of one connector, for the control centre's detail view. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;
  const { id } = await ctx.params;
  const found = listConnectors().find((c) => c.id === id);
  if (!found) return error("E_NOT_FOUND", "Unknown connector.", 404, { retryable: false });
  return success(found);
}
