/**
 * ASTROLABE API — /api/v1/requests/[id]/history (GET)
 *
 * The status history of one request, from the append-only lifecycle log.
 *
 * The request object carries a status; this carries the story that got it
 * there — who submitted it, who acknowledged it, who returned it and why,
 * where it was re-routed and when it was resolved. The employee sees their
 * own ticket's history; a service role sees the tickets it can work. Nobody
 * sees another employee's ticket without the authority to act on it, which
 * is the same rule the transition route enforces.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { guard } from "@/lib/privacy/guard";
import { isAllowed } from "@/lib/privacy/access";
import { serviceRequests } from "@/lib/data/pack";
import {
  requestTimeline,
  acknowledgeLatency,
  resolveLatency,
} from "@/lib/requests/lifecycle";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const auth = await guard(req, "requests.read");
  if (!auth.ok) return auth.response;

  const request = serviceRequests.find((r) => r.id === id);
  if (!request) return error("E_NOT_FOUND", `Service request ${id} not found`, 404);

  const ownsRecord =
    auth.session.role === "employee" && auth.session.scope.includes(request.employeeId);
  if (!ownsRecord && !isAllowed(auth.session.role, "requests.read")) {
    return error("E_FORBIDDEN", "This request is outside your authority.", 403, {
      hint: "You can read the history of your own requests; a service role needs requests.read.",
      retryable: false,
    });
  }

  const timeline = requestTimeline(id);

  return success(
    {
      requestId: id,
      status: request.status,
      events: timeline,
      acknowledgement: acknowledgeLatency(id),
      resolution: resolveLatency(id),
    },
    {
      servedFrom: "live",
      asOf: new Date().toISOString(),
    },
  );
}
