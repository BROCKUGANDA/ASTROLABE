/**
 * ASTROLABE — the OIDC transaction cookie.
 *
 * The state, nonce and PKCE verifier travel to the IdP and back in a cookie
 * the browser holds but cannot read or forge: httpOnly, and HMAC-signed with
 * the session secret. Ten-minute lifetime. The callback refuses anything it
 * did not itself write.
 */

import { createHmac, timingSafeEqual } from "node:crypto";

export const OIDC_TX_COOKIE = "astrolabe_oidc_tx";
export const OIDC_TX_TTL_MS = 10 * 60 * 1000;

export interface OidcTx {
  state: string;
  nonce: string;
  verifier: string;
  /** Role hint carried from the sign-in screen. Still only a request. */
  role: string;
  returnTo: string;
  exp: number;
}

function secret(): string {
  const value = process.env.SESSION_SECRET;
  if (value && value.length >= 16) return value;
  // Development only, matching access.ts: a fresh clone still runs.
  return "astrolabe-development-session-key-not-for-production";
}

function mac(payload: string): Buffer {
  return createHmac("sha256", secret()).update(payload).digest();
}

export function encodeOidcTx(tx: Omit<OidcTx, "exp">, now: number = Date.now()): string {
  const full: OidcTx = { ...tx, exp: now + OIDC_TX_TTL_MS };
  const payload = Buffer.from(JSON.stringify(full)).toString("base64url");
  return `${payload}.${mac(payload).toString("base64url")}`;
}

export function decodeOidcTx(value: string | undefined, now: number = Date.now()): OidcTx | null {
  if (!value) return null;
  const [payload, signature] = value.split(".");
  if (!payload || !signature) return null;
  const expected = mac(payload);
  const provided = Buffer.from(signature, "base64url");
  if (expected.length !== provided.length || !timingSafeEqual(expected, provided)) return null;
  try {
    const tx = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as OidcTx;
    if (typeof tx.exp !== "number" || tx.exp < now) return null;
    if (typeof tx.state !== "string" || typeof tx.nonce !== "string") return null;
    return tx;
  } catch {
    return null;
  }
}

/** Only a same-origin path is a legal post-login destination. */
export function safeReturnTo(value: string | null | undefined): string {
  if (!value || !value.startsWith("/") || value.startsWith("//")) return "/";
  return value;
}
