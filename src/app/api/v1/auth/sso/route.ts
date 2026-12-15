/**
 * ASTROLABE API — /api/v1/auth/sso (POST)
 *
 * Completes an enterprise SSO federation. The IdP dance itself (redirects,
 * ACS) is terminated by the deployment's proxy or a vetted SAML/OIDC
 * library; this endpoint receives the *verified* assertion payload and
 * issues the standard astrolabe_session cookie.
 *
 * Because signature verification here requires the raw signed bytes, this
 * route expects the caller (the ACS handler or the proxy) to forward:
 *   { provider, signingInput, signature, claims }
 * where `signingInput` is the exact string the IdP signed and `claims` is
 * the decoded JSON body. The signature is checked against
 * ASTROLABE_SSO_CERT_PEM before any claim is trusted.
 *
 * When federation is not configured the route is closed (501) — never open.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { employees, managers, hrbps } from "@/lib/data/pack";
import { SESSION_COOKIE, SESSION_MAX_AGE_SECONDS, type Session } from "@/lib/privacy/access";
import { signSession } from "@/lib/privacy/access";
import { appendAudit } from "@/lib/privacy/audit";
import { logger } from "@/lib/logger";
import {
  assertionFingerprint,
  sessionFromAssertion,
  ssoConfig,
  verifyRs256,
  type VerifiedAssertion,
} from "@/lib/auth/federation";

export const dynamic = "force-dynamic";

interface SsoBody {
  provider?: "saml" | "oidc";
  /** The exact bytes the IdP signed (base64url for JWT, or the raw SAML response). */
  signingInput?: string;
  /** Signature over signingInput, base64url. */
  signature?: string;
  /** Decoded claims: sub/nameId, groups/roles, iat/exp, assertion/token id. */
  claims?: Record<string, unknown>;
}

function stringClaim(claims: Record<string, unknown>, ...keys: string[]): string | null {
  for (const k of keys) {
    const v = claims[k];
    if (typeof v === "string" && v.length > 0) return v;
  }
  return null;
}

/**
 * Decode the payload of a compact JWT (the middle segment), if the signing
 * input is one. Returns null for SAML XML or anything unreadable.
 */
function jwtPayload(signingInput: string): Record<string, unknown> | null {
  const segments = signingInput.split(".");
  // Two segments (header.payload) or three (…signature) both carry the
  // payload in the middle; the signature is verified separately.
  if (segments.length < 2) return null;
  try {
    const padded = segments[1].replace(/-/g, "+").replace(/_/g, "/");
    const parsed: unknown = JSON.parse(Buffer.from(padded, "base64").toString("utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** One claim as a comparable string, folding the common aliases. */
function claimValue(claims: Record<string, unknown>, key: string): string {
  const v = claims[key];
  if (key === "sub") {
    const raw = v ?? claims.nameId ?? claims.nameID ?? claims.NameID;
    return typeof raw === "string" ? raw : "";
  }
  if (key === "iss") {
    const raw = v ?? claims.issuer;
    return typeof raw === "string" ? raw : "";
  }
  if (key === "jti") {
    const raw = v ?? claims.id ?? claims.assertionId ?? claims.AssertionID;
    return typeof raw === "string" ? raw : "";
  }
  if (Array.isArray(v)) return v.map(String).join(",");
  return v === undefined || v === null ? "" : String(v);
}

function stringArrayClaim(claims: Record<string, unknown>, key: string): string[] {
  const v = claims[key];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === "string");
  if (typeof v === "string" && v.length > 0) return [v];
  return [];
}

export async function POST(req: NextRequest) {
  const config = ssoConfig();
  if (!config) {
    return error(
      "E_SSO_NOT_CONFIGURED",
      "Enterprise SSO is not configured on this deployment.",
      501,
      {
        hint: "Set ASTROLABE_SSO_PROVIDER/ISSUER/AUDIENCE/CERT_PEM/GROUP_MAP; see docs/enterprise.",
      },
    );
  }

  let body: SsoBody;
  try {
    body = (await req.json()) as SsoBody;
  } catch {
    return error("E_BAD_BODY", "Body must be JSON.", 400);
  }
  if (body.provider !== config.provider) {
    return error(
      "E_VALIDATION",
      `Provider mismatch; this deployment is configured for ${config.provider}.`,
      400,
    );
  }
  const { signingInput, signature, claims } = body;
  if (!signingInput || !signature || !claims || typeof claims !== "object") {
    return error("E_VALIDATION", "signingInput, signature and claims are required.", 400);
  }

  // 1. Signature — before any claim is trusted.
  if (!verifyRs256(signingInput, signature, config.certPem)) {
    logger.warn("sso rejected: bad signature", { provider: config.provider });
    return error("E_UNAUTHORIZED", "Assertion signature verification failed.", 401);
  }

  // 1b. The claims must BE the claims that were signed. Verifying the
  // signature over `signingInput` proves nothing if `claims` is a separate
  // object the caller controls: a valid assertion for one subject could be
  // paired with claims for another. For a JWT we decode the signed payload
  // and require every security-relevant claim to match. SAML XML is parsed
  // by the deployment's ACS proxy, so that binding is the proxy's contract
  // (see the route header).
  const signed = jwtPayload(signingInput);
  if (signed) {
    const boundKeys = ["iss", "sub", "aud", "exp", "jti", config.roleClaim, "nonce"];
    for (const key of boundKeys) {
      const signedValue = claimValue(signed, key);
      const suppliedValue = claimValue(claims, key);
      if (key === "iss" || key === "sub" || key === "aud" || key === "exp") {
        if (signedValue === "") {
          return error("E_UNAUTHORIZED", `Assertion is missing signed '${key}'.`, 401);
        }
      }
      if (signedValue !== suppliedValue) {
        logger.warn("sso rejected: claims do not match the signed assertion", {
          provider: config.provider,
          claim: key,
        });
        return error("E_UNAUTHORIZED", `Claim '${key}' does not match the signed assertion.`, 401);
      }
    }
  } else if (!signingInput.trimStart().startsWith("<")) {
    return error("E_UNAUTHORIZED", "Unrecognised assertion format.", 401);
  }

  // 2. Issuer / audience / expiry.
  const issuer = stringClaim(claims, "iss", "issuer");
  const audience =
    stringClaim(claims, "aud", "audience") ??
    (Array.isArray(claims.aud)
      ? ((claims.aud as unknown[]).find((x) => typeof x === "string") as string | undefined)
      : null) ??
    null;
  if (issuer !== config.issuer) {
    return error("E_UNAUTHORIZED", "Issuer mismatch.", 401);
  }
  if (audience !== config.audience) {
    return error("E_UNAUTHORIZED", "Audience mismatch.", 401);
  }
  const exp = typeof claims.exp === "number" ? claims.exp : Number(claims.exp);
  // A missing or unreadable exp is a refusal, not a pass: an assertion
  // without an expiry can be replayed forever.
  if (!Number.isFinite(exp)) {
    return error("E_UNAUTHORIZED", "Assertion carries no finite expiry.", 401);
  }
  if (exp * 1000 < Date.now()) {
    return error("E_UNAUTHORIZED", "Assertion expired.", 401);
  }
  const skewMs = 300_000;
  const iat = Number(claims.iat);
  if (Number.isFinite(iat) && iat * 1000 > Date.now() + skewMs) {
    return error("E_UNAUTHORIZED", "Assertion was issued in the future.", 401);
  }
  const nbf = Number(claims.nbf);
  if (Number.isFinite(nbf) && nbf * 1000 > Date.now() + skewMs) {
    return error("E_UNAUTHORIZED", "Assertion is not valid yet.", 401);
  }

  // 3. Normalise into the verified-assertion shape.
  const subject = stringClaim(claims, "sub", "nameId", "nameID", "NameID");
  if (!subject) return error("E_VALIDATION", "Assertion carries no subject.", 400);
  const assertion: VerifiedAssertion = {
    subject,
    displayName: stringClaim(claims, "name", "displayName", "given_name"),
    groups: stringArrayClaim(claims, config.roleClaim),
    issuedAt:
      typeof claims.iat === "number"
        ? claims.iat
        : typeof claims.iat === "string"
          ? Number(claims.iat) || null
          : null,
    assertionId: stringClaim(claims, "jti", "id", "assertionId", "AssertionID"),
    amr: stringArrayClaim(claims, "amr"),
    acr: stringClaim(claims, "acr"),
  };

  // 4. Map groups → role and scope (same rules as the synthetic sign-in).
  const result = sessionFromAssertion(assertion, config, (role, sub) => {
    if (role === "manager") {
      const mgr = managers.find((m) => m.id === sub);
      if (mgr) return employees.filter((e) => e.managerId === mgr.id).map((e) => e.id);
      return [];
    }
    if (role === "hrbp") {
      const hrbp = hrbps.find((h) => h.id === sub);
      if (hrbp) return employees.filter((e) => e.hrbpId === hrbp.id).map((e) => e.id);
      return [];
    }
    if (role === "employee") return [sub];
    return [];
  });

  if (!result.ok) {
    logger.warn("sso rejected", { provider: config.provider, reason: result.reason });
    appendAudit({
      actor: subject,
      actorRole: "system",
      action: "auth.sso.rejected",
      subject,
      lawfulBasis: "legitimate_interests",
      purpose: result.reason,
    });
    const status = result.reason === "replay" ? 409 : 403;
    return error("E_FORBIDDEN", `Sign-in refused: ${result.reason}.`, status, {
      hint:
        result.reason === "mfa_required"
          ? "Admin and judge roles require an MFA-authenticated assertion (amr/acr) from the IdP."
          : undefined,
    });
  }

  const { session, role, mappedFrom } = result;
  const response = success(
    {
      signedInAs: { id: session.sub, role: session.role, name: session.name, scope: session.scope },
      federatedFrom: config.provider,
      mappedFromGroup: mappedFrom,
      expiresAt: new Date(session.expiresAt * 1000).toISOString(),
    },
    { servedFrom: "live" },
  );
  response.cookies.set(SESSION_COOKIE, await signSession(session), {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });
  appendAudit({
    actor: session.sub,
    actorRole: role,
    action: "auth.sso.sign_in",
    subject: session.sub,
    lawfulBasis: "legitimate_interests",
    purpose: `federated:${config.provider}`,
  });
  logger.info("sso sign-in", {
    provider: config.provider,
    role,
    assertion: assertionFingerprint(assertion.assertionId, subject),
  });
  return response;
}

/** Session type re-export for route tests. */
export type { Session };
