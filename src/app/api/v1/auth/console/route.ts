/**
 * POST /api/v1/auth/console — open the privileged demo consoles.
 *
 * The admin and judge consoles used to be reachable because the browser held
 * the admin token. That is fine on a developer's laptop and wrong on a public
 * host: a secret that ships in the bundle is not a secret, and a public
 * deployment should not carry one at all.
 *
 * So the token stays where it was — an operator's environment variable, used
 * by an operator's own tooling — and the *demo* consoles get their own route,
 * which refuses itself the moment the deployment says the demo is off:
 *
 *   - ASTROLABE_DEMO_MODE=off  → 403, always, with no side effect.
 *   - production without ASTROLABE_DEMO_ADMIN=on → 403. The operations
 *     console can edit the service directory and publish workflow versions;
 *     opening it to any visitor of a public host is not a decision a default
 *     should make. In production the real way in is federation (an IdP group
 *     mapped to the administrator role).
 *   - otherwise → a synthetic admin/judge session, audited as a demo
 *     session, scope limited to the synthetic pack.
 *
 * It can only ever reach the synthetic data pack. It is not a route to real
 * records, because the pack is the only thing this build contains.
 */

import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { employees } from "@/lib/data/pack";
import { config } from "@/lib/config";
import {
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  newSession,
  signSession,
} from "@/lib/privacy/access";
import { appendAudit } from "@/lib/privacy/audit";
import { logger } from "@/lib/logger";
import { rateLimit, getClientIp } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

type ConsoleId = "admin" | "judge";

export async function POST(req: NextRequest) {
  const started = Date.now();
  const ip = getClientIp(req);
  const limited = rateLimit(`console-sign-in:${ip}`, 10, 60_000);
  if (!limited.success) {
    logger.warn("auth failure", { reason: "rate_limited", ip });
    return error("E_RATE_LIMIT", "Too many sign-in attempts.", 429, {
      hint: "Try again shortly.",
      retryable: true,
    });
  }

  if (!config.demoMode) {
    // Fail closed: the demo is off, so the demo consoles do not exist.
    return error("E_FORBIDDEN", "The demo environment is disabled on this deployment.", 403, {
      hint: "Sign in with your organisation's identity provider.",
      retryable: false,
    });
  }

  if (!config.demoAdmin) {
    // The demo is on, but this deployment has not opened the privileged
    // consoles to the public. Sign in as an administrator instead.
    return error(
      "E_FORBIDDEN",
      "The privileged demo consoles are not open on this deployment.",
      403,
      {
        hint: "Set ASTROLABE_DEMO_ADMIN=on to open them, or sign in as an administrator.",
        retryable: false,
      },
    );
  }

  let body: { console?: string };
  try {
    body = (await req.json()) as { console?: string };
  } catch {
    return error("E_VALIDATION", "Body must be JSON naming one console.", 400);
  }

  const wanted = body.console;
  if (wanted !== "admin" && wanted !== "judge") {
    return error("E_VALIDATION", "Unknown console.", 400, {
      hint: "{ console: 'admin' | 'judge' }",
    });
  }

  const session = newSession({
    sub: wanted === "judge" ? "judge-mode" : "admin-console",
    role: wanted,
    name: wanted === "judge" ? "Judge mode" : "Administrator",
    scope: employees.map((e) => e.id),
  });

  const response = success(
    {
      signedInAs: {
        id: session.sub,
        role: session.role,
        name: session.name,
        scope: "all (synthetic pack)",
      },
      expiresAt: new Date(session.expiresAt * 1000).toISOString(),
    },
    { latencyMs: Date.now() - started },
  );
  response.cookies.set(SESSION_COOKIE, await signSession(session), {
    httpOnly: true,
    sameSite: "lax" as const,
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
  appendAudit({
    actor: session.sub,
    actorRole: "system",
    action: `auth.sign_in.demo_${session.role}`,
    subject: session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "demo_console",
  });
  logger.info("demo console sign-in", { role: wanted, ip });
  return response;
}
