/**
 * ASTROLABE — OpenID Connect authorization-code flow with PKCE.
 *
 * The signature/claims core lives in federation.ts and is reused here; this
 * module owns the three moving parts the core does not: the redirect URL,
 * the code exchange, and the JWKS set with rotation. No new dependency:
 * node:crypto can verify an RS256 JWT given the JWKS.
 *
 * Configuration is all-or-nothing. Any missing variable makes
 * `oidcConfig()` return null and the routes answer 501, which is the same
 * fail-closed posture as federation: an unconfigured door is closed, not
 * half-open.
 */

import {
  createHash,
  createPublicKey,
  randomBytes,
  verify as cryptoVerify,
  webcrypto,
} from "node:crypto";

/** The JWK type lives in the webcrypto namespace of node:crypto. */
type JsonWebKey = webcrypto.JsonWebKey;

export interface OidcConfig {
  authorizationUrl: string;
  tokenUrl: string;
  jwksUrl: string;
  clientId: string;
  /** The NAME of the secret holding the client secret, never its value. */
  clientSecretRef: string;
  redirectUri: string;
  issuer: string | null;
}

export function oidcConfig(env: NodeJS.ProcessEnv = process.env): OidcConfig | null {
  const authorizationUrl = env.ASTROLABE_OIDC_AUTHORIZATION_URL;
  const tokenUrl = env.ASTROLABE_OIDC_TOKEN_URL;
  const jwksUrl = env.ASTROLABE_OIDC_JWKS_URL;
  const clientId = env.ASTROLABE_OIDC_CLIENT_ID;
  const clientSecretRef = env.ASTROLABE_OIDC_CLIENT_SECRET_REF;
  const redirectUri = env.ASTROLABE_OIDC_REDIRECT_URI;
  if (!authorizationUrl || !tokenUrl || !jwksUrl || !clientId || !clientSecretRef || !redirectUri) {
    return null;
  }
  return {
    authorizationUrl,
    tokenUrl,
    jwksUrl,
    clientId,
    clientSecretRef,
    redirectUri,
    issuer: env.ASTROLABE_OIDC_ISSUER ?? null,
  };
}

export interface PkcePair {
  verifier: string;
  challenge: string;
}

/** A fresh PKCE verifier and its S256 challenge (RFC 7636). */
export function pkcePair(): PkcePair {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  return { verifier, challenge };
}

/** The URL the browser is sent to; state and nonce come from the caller's cookie. */
export function buildAuthorizationUrl(
  config: OidcConfig,
  input: { state: string; nonce: string; codeChallenge: string; scope?: string },
): string {
  const url = new URL(config.authorizationUrl);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", config.clientId);
  url.searchParams.set("redirect_uri", config.redirectUri);
  url.searchParams.set("scope", input.scope ?? "openid profile email");
  url.searchParams.set("state", input.state);
  url.searchParams.set("nonce", input.nonce);
  url.searchParams.set("code_challenge", input.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

export interface TokenResponse {
  id_token: string;
  access_token?: string;
  token_type?: string;
}

/**
 * Redeem the authorization code. The client secret is resolved by the
 * caller (server-side) and only ever travels in this server-to-server POST.
 */
export async function exchangeCode(
  config: OidcConfig,
  input: { code: string; codeVerifier: string; clientSecret: string; fetchImpl?: typeof fetch },
): Promise<TokenResponse> {
  const doFetch = input.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: input.code,
    redirect_uri: config.redirectUri,
    client_id: config.clientId,
    client_secret: input.clientSecret,
    code_verifier: input.codeVerifier,
  });
  const res = await doFetch(config.tokenUrl, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });
  if (!res.ok) throw new Error(`token endpoint returned HTTP ${res.status}`);
  const json = (await res.json()) as Partial<TokenResponse>;
  if (typeof json.id_token !== "string" || json.id_token.length === 0) {
    throw new Error("token endpoint returned no id_token");
  }
  return json as TokenResponse;
}

/* ────────────────────────────── JWKS ────────────────────────────── */

interface Jwk extends JsonWebKey {
  kid?: string;
  kty?: string;
  use?: string;
}

interface JwksCacheEntry {
  keys: Jwk[];
  fetchedAt: number;
}

const JWKS_TTL_MS = 10 * 60 * 1000;
const jwksCache = new Map<string, JwksCacheEntry>();

/**
 * The signing keys for an issuer, cached for ten minutes. `forceRefresh`
 * bypasses the cache: an unknown key id may simply be a rotated key, and the
 * caller retries exactly once with a fresh fetch before refusing.
 */
export async function fetchJwks(
  config: OidcConfig,
  fetchImpl: typeof fetch = fetch,
  options: { forceRefresh?: boolean; now?: number } = {},
): Promise<Jwk[]> {
  const now = options.now ?? Date.now();
  const cached = jwksCache.get(config.jwksUrl);
  if (!options.forceRefresh && cached && now - cached.fetchedAt < JWKS_TTL_MS) {
    return cached.keys;
  }
  const res = await fetchImpl(config.jwksUrl);
  if (!res.ok) throw new Error(`JWKS endpoint returned HTTP ${res.status}`);
  const json = (await res.json()) as { keys?: unknown };
  if (!Array.isArray(json.keys)) throw new Error("JWKS response has no keys array");
  const keys = json.keys.filter(
    (k): k is Jwk => typeof k === "object" && k !== null && (k as Jwk).kty === "RSA",
  );
  jwksCache.set(config.jwksUrl, { keys, fetchedAt: now });
  return keys;
}

export function clearJwksCacheForTesting(): void {
  jwksCache.clear();
}

/* ─────────────────────────── id_token ─────────────────────────── */

const CLOCK_SKEW_SECONDS = 300;

export interface IdTokenClaims {
  iss: string;
  sub: string;
  aud: string;
  exp: number;
  iat: number;
  nbf?: number;
  nonce?: string;
  [claim: string]: unknown;
}

function decodeSegment(segment: string, what: string): Record<string, unknown> {
  try {
    const parsed: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    /* fall through */
  }
  throw new Error(`${what} is not readable JSON`);
}

/**
 * Verify an id_token: RS256 signature against the JWKS, then issuer,
 * audience and time claims. A rotated key gets exactly one fresh JWKS fetch.
 * The nonce is returned for the caller to compare with its transaction
 * cookie — this function does not know the expected value.
 */
export async function verifyIdToken(
  idToken: string,
  config: OidcConfig,
  fetchImpl: typeof fetch = fetch,
  now: Date = new Date(),
): Promise<IdTokenClaims> {
  const segments = idToken.split(".");
  if (segments.length !== 3) throw new Error("id_token is not a compact JWT");
  const [headerSeg, payloadSeg, signatureSeg] = segments;
  const header = decodeSegment(headerSeg, "id_token header");
  const claims = decodeSegment(payloadSeg, "id_token payload");
  if (header.alg !== "RS256") throw new Error("id_token is not RS256");

  const kid = typeof header.kid === "string" ? header.kid : null;
  const signature = Buffer.from(signatureSeg, "base64url");
  const signed = Buffer.from(`${headerSeg}.${payloadSeg}`);
  const verifiesWith = (key: Jwk): boolean => {
    try {
      return cryptoVerify("RSA-SHA256", signed, createPublicKey({ key, format: "jwk" }), signature);
    } catch {
      return false;
    }
  };

  const pick = (keys: Jwk[]) => (kid ? keys.filter((k) => k.kid === kid) : keys);
  let keys = pick(await fetchJwks(config, fetchImpl));
  if (keys.length === 0) keys = pick(await fetchJwks(config, fetchImpl, { forceRefresh: true }));
  if (!keys.some(verifiesWith)) throw new Error("id_token signature does not verify");

  const nowSec = Math.floor(now.getTime() / 1000);
  const iss = claims.iss;
  if (typeof iss !== "string" || (config.issuer !== null && iss !== config.issuer)) {
    throw new Error("id_token issuer mismatch");
  }
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(config.clientId)) throw new Error("id_token audience mismatch");
  const exp = Number(claims.exp);
  if (!Number.isFinite(exp)) throw new Error("id_token carries no finite expiry");
  if (exp < nowSec) throw new Error("id_token expired");
  const iat = Number(claims.iat);
  if (!Number.isFinite(iat)) throw new Error("id_token carries no issue time");
  if (iat > nowSec + CLOCK_SKEW_SECONDS) throw new Error("id_token issued in the future");
  const nbf = Number(claims.nbf);
  if (Number.isFinite(nbf) && nbf > nowSec + CLOCK_SKEW_SECONDS) {
    throw new Error("id_token not valid yet");
  }
  if (typeof claims.sub !== "string" || claims.sub.length === 0) {
    throw new Error("id_token carries no subject");
  }
  return claims as IdTokenClaims;
}
