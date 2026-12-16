/**
 * ASTROLABE API — /api/v1/auth/sso/callback (GET)
 *
 * The OIDC redirect target: checks state against the signed transaction
 * cookie, exchanges the code (PKCE + client secret resolved server-side),
 * verifies the id_token against the JWKS, checks the nonce, then maps the
 * IdP's groups to an ASTROLABE role through the SAME federation rules as
 * every other sign-in path (including the MFA gate for privileged roles).
 *
 * Any failure clears the transaction cookie and answers 401: a half-done
 * login is not a login.
 */
import { NextRequest, NextResponse } from "next/server";
import { error } from "@/lib/api/envelope";
import { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS, signSession } from "@/lib/privacy/access";
import { appendAudit } from "@/lib/privacy/audit";
import { logger } from "@/lib/logger";
import { exchangeCode, oidcConfig, verifyIdToken } from "@/lib/auth/oidc";
import { OIDC_TX_COOKIE, decodeOidcTx, safeReturnTo } from "@/lib/auth/oidc-tx";
import { resolveSecret } from "@/lib/integrations/secrets";
import {
  assertionFingerprint,
  sessionFromAssertion,
  ssoConfig,
  type VerifiedAssertion,
} from "@/lib/auth/federation";
import { employees, hrbps, managers } from "@/lib/data/pack";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function refuse(message: string, status = 401): NextResponse {
  const res = error("E_UNAUTHORIZED", message, status);
  res.cookies.delete(OIDC_TX_COOKIE);
  return res;
}

export async function GET(req: NextRequest) {
  const config = oidcConfig();
  if (!config) return refuse("OIDC sign-in is not configured.", 501);
  const federation = ssoConfig();
  if (!federation) {
    return refuse(
      "OIDC is configured but group mapping is not: set ASTROLABE_SSO_ISSUER/AUDIENCE/GROUP_MAP.",
      501,
    );
  }

  const tx = decodeOidcTx(req.cookies.get(OIDC_TX_COOKIE)?.value);
  const code = req.nextUrl.searchParams.get("code");
  const state = req.nextUrl.searchParams.get("state");
  if (!tx || !code || !state || state !== tx.state) {
    return refuse("The sign-in transaction is missing, expired or does not match.");
  }

  const clientSecret = resolveSecret(config.clientSecretRef);
  if (!clientSecret) return refuse("The OIDC client secret is not configured.", 501);

  let idToken: string;
  try {
    const token = await exchangeCode(config, {
      code,
      codeVerifier: tx.verifier,
      clientSecret,
    });
    idToken = token.id_token;
  } catch (err) {
    logger.warn("oidc code exchange failed", {
      error: err instanceof Error ? err.message : String(err),
    });
    return refuse("The authorization code could not be redeemed.");
  }

  let claims;
  try {
    claims = await verifyIdToken(idToken, config);
  } catch (err) {
    logger.warn("oidc id_token rejected", {
      error: err instanceof Error ? err.message : String(err),
    });
    return refuse("The identity token could not be verified.");
  }
  if (claims.nonce !== tx.nonce) return refuse("The identity token does not match this request.");

  const groupsClaim = claims[federation.roleClaim];
  const assertion: VerifiedAssertion = {
    subject: claims.sub,
    displayName:
      typeof claims.name === "string"
        ? claims.name
        : typeof claims.preferred_username === "string"
          ? claims.preferred_username
          : null,
    groups: Array.isArray(groupsClaim) ? groupsClaim.map(String) : [],
    issuedAt: claims.iat,
    assertionId: typeof claims.jti === "string" ? claims.jti : null,
    amr: Array.isArray(claims.amr) ? claims.amr.map(String) : [],
    acr: typeof claims.acr === "string" ? claims.acr : null,
  };

  const result = sessionFromAssertion(assertion, federation, (role, sub) => {
    if (role === "manager") {
      const mgr = managers.find((m) => m.id === sub);
      return mgr ? employees.filter((e) => e.managerId === mgr.id).map((e) => e.id) : [];
    }
    if (role === "hrbp") {
      const hrbp = hrbps.find((h) => h.id === sub);
      return hrbp ? employees.filter((e) => e.hrbpId === hrbp.id).map((e) => e.id) : [];
    }
    if (role === "employee") return [sub];
    return [];
  });
  if (!result.ok) {
    appendAudit({
      actor: claims.sub,
      actorRole: "system",
      action: "auth.sso.rejected",
      subject: claims.sub,
      lawfulBasis: "legitimate_interests",
      purpose: result.reason,
    });
    return refuse(`Sign-in refused: ${result.reason}.`, result.reason === "replay" ? 409 : 403);
  }

  const { session, role } = result;
  const res = NextResponse.redirect(new URL(safeReturnTo(tx.returnTo), req.nextUrl.origin), 303);
  res.cookies.set(SESSION_COOKIE, await signSession(session), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
  res.cookies.delete(OIDC_TX_COOKIE);
  appendAudit({
    actor: session.sub,
    actorRole: role,
    action: "auth.sso.sign_in",
    subject: session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: "federated:oidc",
  });
  logger.info("oidc sign-in", {
    role,
    assertion: assertionFingerprint(assertion.assertionId, assertion.subject),
  });
  return res;
}
