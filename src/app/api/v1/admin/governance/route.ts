/**
 * ASTROLABE API — /api/v1/admin/governance
 *
 * GET  the live audit chain (newest first page) plus its verification verdict
 *      and the runtime configuration the governance console reports.
 *
 * The chain is read from the one audit store the platform writes to, and
 * verified by the same `verifyChain` rule the Event Centre uses. Nothing here
 * is a sample: a tamper drill runs on a copy on the client, never on this data.
 *
 * Role-gated server-side (`admin.events`) and audited on every call.
 */
import { NextRequest } from "next/server";
import { success } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit, readAuditChain, verifyChain } from "@/lib/privacy/audit";
import { demoAdminEnabled, demoModeEnabled } from "@/lib/config";
import { judgeKeyExpected, adminTokenExpected } from "@/lib/privacy/access";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const MAX_ROWS = 250;
const GENESIS = "0".repeat(64);

export async function GET(req: NextRequest) {
  const auth = await guard(req, "admin.events");
  if (!auth.ok) return auth.response;

  appendAudit({
    actor: auth.session.sub,
    actorRole: auth.session.role,
    action: "admin.governance.read",
    subject: auth.session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "audit_integrity_review",
  });

  // Newest first, like every other operator log; the chain verifies oldest
  // first, so the displayed window is reversed before it is shown.
  const all = readAuditChain();
  const window = all
    .slice(-MAX_ROWS)
    .reverse()
    .map((row, index, arr) => {
      const older = arr[index + 1];
      return {
        seq: row.seq,
        id: row.id,
        actor: row.actor,
        actorRole: row.actorRole,
        action: row.action,
        subject: row.subject,
        purpose: row.purpose ?? null,
        lawfulBasis: row.lawfulBasis,
        at: row.timestamp,
        hash: row.hash,
        // The link this row claims to its predecessor. The last displayed row's
        // predecessor may sit outside the window, so it keeps its recorded link
        // rather than being relinked to a row that is not shown.
        prevHash: older ? older.hash : row.prevHash,
        genesis: row.prevHash === GENESIS,
      };
    });

  return success(
    {
      rows: window,
      total: all.length,
      verification: verifyChain(),
      runtime: {
        demoMode: demoModeEnabled(),
        demoAdmin: demoAdminEnabled(),
        adminTokenConfigured: Boolean(adminTokenExpected()),
        judgeKeyConfigured: Boolean(judgeKeyExpected()),
      },
    },
    { servedFrom: "deterministic", asOf: new Date().toISOString() },
  );
}
