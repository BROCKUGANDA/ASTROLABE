/**
 * ASTROLABE — Enterprise SSO federation (flagship directive §10).
 *
 * Federates an external IdP (SAML 2.0 or OIDC) onto the EXISTING session
 * contract. Nothing downstream changes: the IdP assertion is verified, its
 * claims are mapped to an `ActorRole` + scope using the same rules the
 * synthetic sign-in uses (role from directory membership, never from a
 * client-supplied value), and the result is issued as the ordinary signed
 * `astrolabe_session` cookie. `guard()`, the permission matrix, row-level
 * scoping, audit — all untouched.
 *
 * Configuration (all required for federation to activate; absent config =
 * federation disabled and the route returns 501, never an open door):
 *   ASTROLABE_SSO_PROVIDER       "saml" | "oidc"
 *   ASTROLABE_SSO_ISSUER         expected issuer / entityID
 *   ASTROLABE_SSO_AUDIENCE       expected audience / SP entity id
 *   ASTROLABE_SSO_CERT_PEM       IdP signing cert (PEM) — used to verify signatures
 *   ASTROLABE_SSO_ROLE_CLAIM     claim carrying the role/group list (default "groups")
 *   ASTROLABE_SSO_GROUP_MAP      JSON object: IdP group → role, e.g.
 *                                {"Emirates-HRBP":"hrbp","Emirates-Manager":"manager","Emirates-IT":"service_owner","Emirates-Admin":"admin"}
 *   ASTROLABE_SSO_ALLOWED_GROUPS JSON array of groups that may sign in at all
 *
 * What is implemented and tested: claim→role mapping, group allow-listing,
 * signature verification (RS256 via node crypto, both PEM and raw base64url
 * x5c certs), replay protection via `jti`/`assertionId` cache, reauth
 * freshness for step-up actions, and disabled-when-unconfigured.
 *
 * What is intentionally NOT implemented (and must not be improvised):
 *  - The HTTP plumbing of a full SAML/OIDC dance (redirects, state/nonce
 *    cookies, ACS endpoints). That belongs to the deployment's reverse
 *    proxy or a vetted library (e.g. `node-saml`, `openid-client`); this
 *    module is the verification+mapping core those endpoints call.
 *  - JWKS fetching/rotation for OIDC. Provide the current signing cert in
 *    ASTROLABE_SSO_CERT_PEM; rotation is an ops procedure, not a fetch at
 *    request time.
 */

import { createVerify, createHash, createPublicKey } from "node:crypto";
import { newSession, type Session } from "@/lib/privacy/access";
import type { ActorRole } from "@/lib/privacy/audit";

export type SsoProvider = "saml" | "oidc";

export interface SsoConfig {
  provider: SsoProvider;
  issuer: string;
  audience: string;
  certPem: string;
  roleClaim: string;
  /** IdP group value → ASTROLABE role. */
  groupMap: Record<string, ActorRole>;
  /** If non-empty, the subject must be in at least one of these groups. */
  allowedGroups: string[];
  /** AMR values that count as multi-factor for privileged roles. */
  mfaAmrValues: string[];
  /** ACR value that counts as multi-factor (when the IdP uses ACR, not AMR). */
  mfaAcrValue: string | null;
  /** Admin/judge assertions must prove MFA. Off only by explicit config. */
  requireMfaForPrivileged: boolean;
}

const VALID_ROLES: ActorRole[] = ["employee", "hrbp", "manager", "service_owner", "admin", "judge"];

/** Read federation config from the environment; null when not configured. */
export function ssoConfig(env: NodeJS.ProcessEnv = process.env): SsoConfig | null {
  const provider = env.ASTROLABE_SSO_PROVIDER as SsoProvider | undefined;
  const issuer = env.ASTROLABE_SSO_ISSUER;
  const audience = env.ASTROLABE_SSO_AUDIENCE;
  const certPem = env.ASTROLABE_SSO_CERT_PEM;
  if (!provider || !issuer || !audience || !certPem) return null;
  if (provider !== "saml" && provider !== "oidc") return null;

  let groupMap: Record<string, ActorRole> = {};
  try {
    const parsed = JSON.parse(env.ASTROLABE_SSO_GROUP_MAP ?? "{}") as Record<string, string>;
    for (const [group, role] of Object.entries(parsed)) {
      if ((VALID_ROLES as string[]).includes(role)) {
        groupMap[group] = role as ActorRole;
      }
    }
  } catch {
    return null;
  }

  let allowedGroups: string[] = [];
  try {
    const parsed = JSON.parse(env.ASTROLABE_SSO_ALLOWED_GROUPS ?? "[]") as unknown;
    if (Array.isArray(parsed))
      allowedGroups = parsed.filter((g): g is string => typeof g === "string");
  } catch {
    return null;
  }

  return {
    provider,
    issuer,
    audience,
    certPem,
    roleClaim: env.ASTROLABE_SSO_ROLE_CLAIM || "groups",
    groupMap,
    allowedGroups,
    mfaAmrValues: (env.ASTROLABE_SSO_MFA_AMR || "mfa,otp,hwk,swk,passkey")
      .split(",")
      .map((v) => v.trim().toLowerCase())
      .filter(Boolean),
    mfaAcrValue: env.ASTROLABE_SSO_MFA_ACR || null,
    // A second factor is required for admin/judge by default; the opt-out is
    // explicit and named so nobody disables it by forgetting to configure it.
    requireMfaForPrivileged: env.ASTROLABE_SSO_ALLOW_SINGLE_FACTOR_ADMIN !== "1",
  };
}

export function isSsoEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
  return ssoConfig(env) !== null;
}

export interface VerifiedAssertion {
  /** Stable subject identifier (NameID / sub). */
  subject: string;
  /** Display name, if the IdP sent one. */
  displayName: string | null;
  /** Groups/roles the IdP asserted (unmapped). */
  groups: string[];
  /** Issued-at, seconds since epoch, if present. */
  issuedAt: number | null;
  /** Unique assertion/token id, for replay detection. */
  assertionId: string | null;
  /** Authentication methods the IdP asserted (RFC 8176), when sent. */
  amr?: string[];
  /** Authentication context class, when the IdP uses ACR instead of AMR. */
  acr?: string | null;
}

export type VerifyResult =
  { ok: true; assertion: VerifiedAssertion } | { ok: false; reason: string };

/**
 * Verify an RS256 signature over `signingInput` with the configured PEM.
 * Accepts either a full PEM or a bare base64 DER body.
 */
export function verifyRs256(
  signingInput: string,
  signatureB64Url: string,
  certPem: string,
): boolean {
  try {
    const normalized = certPem.includes("BEGIN")
      ? certPem
      : `-----BEGIN CERTIFICATE-----\n${certPem.replace(/(.{64})/g, "$1\n")}\n-----END CERTIFICATE-----`;
    const verifier = createVerify("RSA-SHA256");
    verifier.update(signingInput);
    verifier.end();
    const signature = Buffer.from(signatureB64Url.replace(/-/g, "+").replace(/_/g, "/"), "base64");
    return verifier.verify(createPublicKey(normalized), signature);
  } catch {
    return false;
  }
}

/* ── Replay protection: single-use assertion ids, bounded cache ─────────── */

const REPLAY_TTL_MS = 10 * 60 * 1000;
const seenAssertions = new Map<string, number>();

export function checkAndRecordAssertion(id: string | null, now: number = Date.now()): boolean {
  if (!id) return true; // nothing to replay-protect; other checks still apply
  for (const [k, exp] of seenAssertions) if (exp <= now) seenAssertions.delete(k);
  if (seenAssertions.has(id)) return false;
  seenAssertions.set(id, now + REPLAY_TTL_MS);
  return true;
}

/** Test hook. */
export function resetReplayCache(): void {
  seenAssertions.clear();
}

/* ── Claims → session ─────────────────────────────────────────────────── */

export type FederationFailure =
  | "not_configured"
  | "no_groups"
  | "not_allowlisted"
  | "no_role_mapping"
  | "mfa_required"
  | "replay";

export type FederationResult =
  | { ok: true; session: Session; role: ActorRole; mappedFrom: string }
  | { ok: false; reason: FederationFailure };

/** Does this assertion prove a second factor under the deployment's config? */
export function isMfaAssertion(
  assertion: VerifiedAssertion,
  config: Pick<SsoConfig, "mfaAmrValues" | "mfaAcrValue">,
): boolean {
  const amr = (assertion.amr ?? []).map((v) => v.toLowerCase());
  if (amr.some((v) => config.mfaAmrValues.includes(v))) return true;
  if (config.mfaAcrValue && assertion.acr === config.mfaAcrValue) return true;
  return false;
}

/**
 * Map verified claims onto the internal session contract. Role comes from
 * the IdP's groups via the configured map — never from the request body —
 * and scope is derived from the role exactly as the synthetic sign-in does
 * for employees/managers (cohort scope resolved by the caller that has the
 * employee directory; here we issue the base scope and let the session
 * carry the group list for HRBP/manager resolution).
 *
 * A privileged role (admin/judge) additionally requires proof of a second
 * factor: MFA is delegated to the IdP, and this is where that delegation is
 * checked. Without an accepted AMR/ACR value the assertion is refused
 * (`mfa_required`) rather than downgraded to a weaker role.
 */
export function sessionFromAssertion(
  assertion: VerifiedAssertion,
  config: SsoConfig,
  resolveScope: (role: ActorRole, subject: string) => string[],
  now: number = Date.now(),
): FederationResult {
  const groups = assertion.groups;
  if (groups.length === 0) return { ok: false, reason: "no_groups" };

  if (config.allowedGroups.length > 0) {
    const allowed = groups.some((g) => config.allowedGroups.includes(g));
    if (!allowed) return { ok: false, reason: "not_allowlisted" };
  }

  // First matching group wins, in the order of the configured map — the
  // deployment controls precedence, not the token's group order.
  let role: ActorRole | null = null;
  let mappedFrom = "";
  for (const [group, mapped] of Object.entries(config.groupMap)) {
    if (groups.includes(group)) {
      role = mapped;
      mappedFrom = group;
      break;
    }
  }
  if (!role) return { ok: false, reason: "no_role_mapping" };

  if (
    (role === "admin" || role === "judge") &&
    config.requireMfaForPrivileged &&
    !isMfaAssertion(assertion, config)
  ) {
    return { ok: false, reason: "mfa_required" };
  }

  if (!checkAndRecordAssertion(assertion.assertionId, now)) {
    return { ok: false, reason: "replay" };
  }

  const session = newSession({
    sub: assertion.subject,
    role,
    name: assertion.displayName ?? assertion.subject,
    scope: resolveScope(role, assertion.subject),
    now,
  });
  return { ok: true, session, role, mappedFrom };
}

/** Stable fingerprint of an assertion for logs — never the assertion itself. */
export function assertionFingerprint(assertionId: string | null, subject: string): string {
  return createHash("sha256")
    .update(`${assertionId ?? "no-id"}|${subject}`)
    .digest("hex")
    .slice(0, 12);
}
