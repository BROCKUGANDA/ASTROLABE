/**
 * ASTROLABE API — /api/v1/auth/sso/start (GET)
 *
 * Begins the OIDC authorization-code flow: mints state, nonce and a PKCE
 * verifier, stores them in the signed transaction cookie, and redirects to
 * the IdP. Not configured → 501 (the door is closed, never half-open).
 */
import { NextRequest, NextResponse } from "next/server";
import { randomBytes } from "node:crypto";
import { error } from "@/lib/api/envelope";
import { buildAuthorizationUrl, oidcConfig, pkcePair } from "@/lib/auth/oidc";
import { encodeOidcTx, OIDC_TX_COOKIE, OIDC_TX_TTL_MS, safeReturnTo } from "@/lib/auth/oidc-tx";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function GET(req: NextRequest) {
  const config = oidcConfig();
  if (!config) {
    return error(
      "E_SSO_NOT_CONFIGURED",
      "OIDC sign-in is not configured on this deployment.",
      501,
      {
        hint: "Set ASTROLABE_OIDC_AUTHORIZATION_URL/TOKEN_URL/JWKS_URL/CLIENT_ID/CLIENT_SECRET_REF/REDIRECT_URI.",
      },
    );
  }
  const { verifier, challenge } = pkcePair();
  const state = randomBytes(24).toString("base64url");
  const nonce = randomBytes(24).toString("base64url");
  const tx = encodeOidcTx({
    state,
    nonce,
    verifier,
    role: req.nextUrl.searchParams.get("role") ?? "employee",
    returnTo: safeReturnTo(req.nextUrl.searchParams.get("returnTo")),
  });

  const res = NextResponse.redirect(
    buildAuthorizationUrl(config, { state, nonce, codeChallenge: challenge }),
  );
  res.cookies.set(OIDC_TX_COOKIE, tx, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: OIDC_TX_TTL_MS / 1000,
  });
  return res;
}
