/**
 * GET /api/v1/auth/entry — what a visitor can sign in with.
 *
 * The sign-in screen cannot guess. It has to know, before it renders, whether
 * this deployment federates to an identity provider, whether it still offers
 * the synthetic demo, and which demo personas exist. Asking the server keeps
 * that truth in one place: a deployment that turns the demo off gets a
 * sign-in screen with no personas on it, and a deployment that has federated
 * gets a real SSO button instead of a demo shortcut.
 *
 * What is deliberately NOT in the response: secrets, tokens, issuer URLs,
 * certificate material, directory contents, or anything about the people in
 * the synthetic pack beyond the fictional personas the demo offers by name.
 */

import { NextRequest } from "next/server";
import { success } from "@/lib/api/envelope";
import { DEMO_CONSOLES, DEMO_PERSONAS } from "@/lib/data/personas";
import { config } from "@/lib/config";
import { ssoConfig } from "@/lib/auth/federation";
import { readSession } from "@/lib/privacy/guard";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const sso = ssoConfig();
  // In-app OIDC dance wins when it is configured (it sets the transaction
  // cookie this origin owns); otherwise the deployment's own start URL.
  const { oidcConfig } = await import("@/lib/auth/oidc");
  const startUrl = oidcConfig()
    ? "/api/v1/auth/sso/start"
    : (process.env.ASTROLABE_SSO_START_URL ?? null);

  // The probe answers "is this browser already signed in?" in the same call.
  // Asking a second endpoint would have meant a 401 in the browser console on
  // every first visit, which reads as an error on a public page.
  const session = await readSession(req);

  // Which consoles this deployment offers. The synthetic people come with the
  // demo; the privileged ones need the demo AND an explicit opt-in.
  const roles = config.demoMode
    ? [
        "employee",
        "hrbp",
        "manager",
        "service_owner",
        ...(config.demoAdmin ? ["admin", "judge"] : []),
      ]
    : [];

  const response = success({
    demoMode: config.demoMode,
    demoAdmin: config.demoAdmin,
    signedIn: Boolean(session),
    session: session
      ? {
          id: session.sub,
          role: session.role,
          name: session.name,
          scope: session.scope,
          expiresAt: new Date(session.expiresAt * 1000).toISOString(),
          reauthAt: new Date(session.reauthAt * 1000).toISOString(),
        }
      : null,
    sso: {
      enabled: Boolean(sso),
      provider: sso?.provider ?? null,
      // Where the browser is sent to start the IdP dance. Without it the
      // deployment terminates the dance at its own proxy, and the button
      // says so instead of pretending to work.
      startUrl,
    },
    roles,
    personas: config.demoMode ? DEMO_PERSONAS : [],
    consoles: config.demoMode && config.demoAdmin ? DEMO_CONSOLES : [],
  });

  // Configuration, not a person: safe to cache briefly so the sign-in screen
  // paints without waiting on a round trip.
  response.headers.set("cache-control", "public, max-age=30, stale-while-revalidate=60");
  return response;
}
