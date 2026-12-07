/**
 * ASTROLABE API — /api/v1/admin/directory
 *
 * GET  the live routing directory, every version, and the people a slot may
 *      name. POST creates a versioned draft (never a live change).
 * Transitions live on [id]/route.ts and are four-eyes enforced.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { hrbps, managers, owners, employees } from "@/lib/data/pack";
import { INTAKE_SCHEMAS } from "@/lib/actions/actions";
import {
  activeDirectory,
  createDirectoryDraft,
  currentPublishedDirectory,
  listDirectoryVersions,
  validateDirectory,
  type OwnerDirectory,
} from "@/lib/requests/directory";

export const dynamic = "force-dynamic";

function isDirectory(value: unknown): value is OwnerDirectory {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const d = value as Record<string, unknown>;
  const isSlotMap = (m: unknown) => typeof m === "object" && m !== null && !Array.isArray(m);
  return (
    typeof d.version === "string" &&
    isSlotMap(d.groupOwners) &&
    isSlotMap(d.locationQueues) &&
    isSlotMap(d.stepOwners) &&
    isSlotMap(d.hrbpRotation)
  );
}

export async function GET(req: NextRequest) {
  const auth = await guard(req, "admin");
  if (!auth.ok) return auth.response;
  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.directory.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
  });
  const active = activeDirectory();
  const published = currentPublishedDirectory();
  return success({
    active,
    versions: listDirectoryVersions(),
    currentPublishedId: published?.id ?? null,
    validation: validateDirectory(active),
    people: [...owners, ...managers, ...hrbps].map((p) => ({
      id: p.id,
      name: p.name,
      role: p.role,
      group: p.group ?? null,
    })),
    requestTypes: Object.keys(INTAKE_SCHEMAS),
    locations: [...new Set(employees.map((e) => e.location))],
  });
}

export async function POST(req: NextRequest) {
  const auth = await guard(req, "admin");
  if (!auth.ok) return auth.response;

  let body: { note?: string; directory?: unknown };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }
  if (!isDirectory(body.directory)) {
    return error("E_VALIDATION", "`directory` must be a complete owner directory", 422, {
      hint: "Send the object returned by GET under `active`, with your edits applied.",
    });
  }
  try {
    const draft = createDirectoryDraft({
      authorId: auth.session.sub,
      note: body.note ?? "",
      directory: body.directory,
    });
    appendAudit({
      actor: auth.session.sub,
      actorRole: auth.session.role,
      action: "admin.directory.create",
      subject: draft.id,
      lawfulBasis: "legitimate_interests",
    });
    return success(draft);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return error("E_VALIDATION", message, 422);
  }
}
