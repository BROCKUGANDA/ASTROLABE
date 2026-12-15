/**
 * ASTROLABE API — /api/v1/me/erasure
 *
 * GET   the employee's own erasure requests, newest first.
 * POST  record one. Every record class is answered with an outcome:
 *       `erased`, `retained` (with the reason and until-when) or `pending`
 *       (an open process still needs it). A request needs a fresh sign-in,
 *       like the export it sits beside.
 *
 * The audit chain and the consent ledger are never erased: the erasure is
 * written INTO them, so it stays provable.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { appendAudit } from "@/lib/privacy/audit";
import { serviceRequests } from "@/lib/data/pack";
import { createErasureRequest, executeErasure, listErasureRequests } from "@/lib/privacy/retention";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const REAUTH_WINDOW_SECONDS = 300;

export async function GET(req: NextRequest) {
  const auth = await guard(req, "me.data");
  if (!auth.ok) return auth.response;
  return success({ requests: listErasureRequests(auth.session.sub) });
}

export async function POST(req: NextRequest) {
  const auth = await guard(req, "me.data");
  if (!auth.ok) return auth.response;
  const session = auth.session;

  // Erasure is irreversible for what it erases, so it needs a fresh sign-in.
  if (Date.now() / 1000 - session.reauthAt > REAUTH_WINDOW_SECONDS) {
    return error("E_AUTH", "This action needs a fresh sign-in.", 401, {
      hint: "Re-authenticate before requesting erasure.",
      retryable: true,
    });
  }

  // An open request still needs its records; erasing them would break work
  // the employee themselves asked for.
  const hasOpenWork = serviceRequests.some(
    (r) => r.employeeId === session.sub && !["closed", "cancelled"].includes(r.status),
  );

  const request = createErasureRequest({
    employeeId: session.sub,
    requestedBy: session.sub,
    hasOpenWork,
  });

  appendAudit({
    actor: session.sub,
    actorRole: session.role,
    action: "privacy.erasure_requested",
    subject: session.sub,
    lawfulBasis: "legal_obligation",
    purpose: `erasure: ${request.status}`,
    requestId: request.id,
  });

  // Recorded is not erased: carry out the erasable part now and report it.
  const execution = executeErasure(request.id);

  return success({ ...request, execution });
}
