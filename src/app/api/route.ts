/**
 * GET /api — the public surface of the API.
 *
 * This used to answer `{"message": "Hello, world!"}`, which is the one thing a
 * published platform should never do at its front door: it looks like a
 * placeholder, it invites the reader to assume the rest is a placeholder too,
 * and it says nothing about how the thing is actually used.
 *
 * What it answers now: the public endpoints, the ones that need a session,
 * and the two rules a caller has to know — the session cookie is httpOnly and
 * the API refuses cross-origin writes.
 */

import { NextResponse } from "next/server";
import { success } from "@/lib/api/envelope";
import { SITE_DESCRIPTION, SITE_NAME } from "@/lib/site";

export const dynamic = "force-dynamic";

export async function GET() {
  const response = success({
    name: SITE_NAME,
    description: SITE_DESCRIPTION,
    envelope: "Every response is { ok, data, meta, error }.",
    public: [
      {
        method: "GET",
        path: "/api/healthz",
        purpose: "Liveness. No session, no data.",
      },
      {
        method: "GET",
        path: "/api/readyz",
        purpose: "Readiness — dependency checks for a deployment.",
      },
      {
        method: "GET",
        path: "/api/v1/auth/entry",
        purpose: "What this deployment offers at the sign-in screen.",
      },
    ],
    requiresSession: [
      { method: "GET", path: "/api/v1/journey/me", purpose: "The signed-in person's journey." },
      { method: "POST", path: "/api/v1/ask", purpose: "A cited policy answer, or an abstention." },
      { method: "GET", path: "/api/v1/requests", purpose: "Service requests in scope." },
      { method: "GET", path: "/api/v1/admin/*", purpose: "Operations surfaces (admin role)." },
    ],
    rules: [
      "The session cookie is httpOnly and same-site; the browser never reads it.",
      "Cross-origin writes are refused at the edge.",
      "Every response carries a request id you can quote when reporting a problem.",
    ],
  });
  response.headers.set("cache-control", "public, max-age=300");
  return response;
}
