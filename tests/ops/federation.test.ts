import { beforeEach, describe, expect, test } from "bun:test";
import { generateKeyPairSync, createSign, X509Certificate } from "node:crypto";
import {
  resetReplayCache,
  sessionFromAssertion,
  ssoConfig,
  verifyRs256,
  type SsoConfig,
} from "../../src/lib/auth/federation";

/**
 * The federation core is tested with a real generated RSA keypair: a real
 * signature is produced and verified. The IdP itself is out of scope — what
 * is under test is that claims we trust are exactly the ones the IdP signed.
 */

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();

function sign(input: string): string {
  const s = createSign("RSA-SHA256");
  s.update(input);
  s.end();
  return s.sign(privateKey).toString("base64url");
}

const baseConfig: SsoConfig = {
  provider: "oidc",
  issuer: "https://idp.example.test",
  audience: "astrolabe",
  certPem: publicPem,
  roleClaim: "groups",
  groupMap: { "Emirates-HRBP": "hrbp", "Emirates-Admin": "admin" },
  allowedGroups: ["Emirates-HRBP", "Emirates-Admin"],
  mfaAmrValues: ["mfa", "otp"],
  mfaAcrValue: null,
  requireMfaForPrivileged: true,
};

beforeEach(() => resetReplayCache());

describe("verifyRs256", () => {
  test("a real signature verifies; a tampered one does not", () => {
    const input = "header.payload";
    const sig = sign(input);
    expect(verifyRs256(input, sig, publicPem)).toBe(true);
    expect(verifyRs256(input + "x", sig, publicPem)).toBe(false);
    expect(verifyRs256(input, sig.slice(0, -2) + "AA", publicPem)).toBe(false);
  });
});

describe("sessionFromAssertion", () => {
  const assertion = {
    subject: "HRBP-1",
    displayName: "Fatima",
    groups: ["Emirates-HRBP"],
    issuedAt: Math.floor(Date.now() / 1000),
    assertionId: "assert-1",
  };
  const resolveScope = () => ["E-1042", "E-1044"];

  test("maps an allowlisted group to a role and carries scope", () => {
    const r = sessionFromAssertion(assertion, baseConfig, resolveScope);
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.role).toBe("hrbp");
      expect(r.session.scope).toEqual(["E-1042", "E-1044"]);
      expect(r.session.role).toBe("hrbp");
    }
  });

  test("a group outside the allowlist is refused", () => {
    const r = sessionFromAssertion(
      { ...assertion, groups: ["Emirates-Contractor"], assertionId: "assert-2" },
      baseConfig,
      resolveScope,
    );
    expect(r).toEqual({ ok: false, reason: "not_allowlisted" });
  });

  test("a mapped group the subject lacks is refused", () => {
    const r = sessionFromAssertion(
      { ...assertion, groups: ["Emirates-Unmapped"], assertionId: "assert-3" },
      { ...baseConfig, allowedGroups: [] },
      resolveScope,
    );
    expect(r).toEqual({ ok: false, reason: "no_role_mapping" });
  });

  test("no groups at all is refused", () => {
    const r = sessionFromAssertion(
      { ...assertion, groups: [], assertionId: "assert-4" },
      baseConfig,
      resolveScope,
    );
    expect(r).toEqual({ ok: false, reason: "no_groups" });
  });

  test("the same assertion id cannot be replayed", () => {
    const first = sessionFromAssertion(assertion, baseConfig, resolveScope);
    expect(first.ok).toBe(true);
    const replay = sessionFromAssertion(assertion, baseConfig, resolveScope);
    expect(replay).toEqual({ ok: false, reason: "replay" });
  });

  test("mapping precedence follows the configured group order, not the token's", () => {
    const cfg: SsoConfig = {
      ...baseConfig,
      allowedGroups: [],
      groupMap: { "Emirates-Admin": "admin", "Emirates-HRBP": "hrbp" },
    };
    // Token lists HRBP first, config lists Admin first → admin wins.
    const r = sessionFromAssertion(
      {
        ...assertion,
        groups: ["Emirates-HRBP", "Emirates-Admin"],
        amr: ["mfa"],
        assertionId: "assert-5",
      },
      cfg,
      () => [],
    );
    expect(r.ok && r.role).toBe("admin");
  });

  test("a privileged role needs an MFA indicator from the IdP", () => {
    const adminAssertion = {
      ...assertion,
      groups: ["Emirates-Admin"],
      assertionId: "assert-mfa-1",
    };
    expect(sessionFromAssertion(adminAssertion, baseConfig, resolveScope)).toEqual({
      ok: false,
      reason: "mfa_required",
    });
    expect(
      sessionFromAssertion(
        { ...adminAssertion, amr: ["pwd"], assertionId: "assert-mfa-2" },
        baseConfig,
        resolveScope,
      ),
    ).toEqual({ ok: false, reason: "mfa_required" });

    const ok = sessionFromAssertion(
      { ...adminAssertion, amr: ["pwd", "otp"], assertionId: "assert-mfa-3" },
      baseConfig,
      resolveScope,
    );
    expect(ok.ok && ok.role).toBe("admin");
  });

  test("ACR counts as MFA when the IdP uses it, and the opt-out is explicit", () => {
    const adminAssertion = {
      ...assertion,
      groups: ["Emirates-Admin"],
      assertionId: "assert-acr-1",
      acr: "urn:emirates:loa:high",
    };
    expect(
      sessionFromAssertion(
        adminAssertion,
        { ...baseConfig, mfaAcrValue: "urn:emirates:loa:high" },
        resolveScope,
      ).ok,
    ).toBe(true);

    // Explicit configuration, not an accident: single-factor admins allowed.
    const relaxed = sessionFromAssertion(
      { ...adminAssertion, acr: null, assertionId: "assert-acr-2" },
      { ...baseConfig, requireMfaForPrivileged: false },
      resolveScope,
    );
    expect(relaxed.ok && relaxed.role).toBe("admin");
  });
});

describe("ssoConfig", () => {
  const env = (over: Record<string, string>) =>
    ({
      ASTROLABE_SSO_PROVIDER: "oidc",
      ASTROLABE_SSO_ISSUER: "https://idp.example.test",
      ASTROLABE_SSO_AUDIENCE: "astrolabe",
      ASTROLABE_SSO_CERT_PEM: publicPem,
      ASTROLABE_SSO_GROUP_MAP: '{"Emirates-Admin":"admin","Emirates-Bogus":"superuser"}',
      ASTROLABE_SSO_ALLOWED_GROUPS: '["Emirates-Admin"]',
      ...over,
    }) as unknown as NodeJS.ProcessEnv;

  test("parses a complete config and drops unknown roles from the map", () => {
    const cfg = ssoConfig(env({}));
    expect(cfg).not.toBeNull();
    expect(cfg?.groupMap).toEqual({ "Emirates-Admin": "admin" });
    expect(cfg?.allowedGroups).toEqual(["Emirates-Admin"]);
    // MFA for privileged roles is on unless explicitly switched off.
    expect(cfg?.requireMfaForPrivileged).toBe(true);
    expect(
      ssoConfig(env({ ASTROLABE_SSO_ALLOW_SINGLE_FACTOR_ADMIN: "1" }))?.requireMfaForPrivileged,
    ).toBe(false);
    expect(ssoConfig(env({ ASTROLABE_SSO_MFA_AMR: "otp, fido2" }))?.mfaAmrValues).toEqual([
      "otp",
      "fido2",
    ]);
  });

  test("missing pieces mean disabled, never open", () => {
    expect(ssoConfig(env({ ASTROLABE_SSO_CERT_PEM: "" }))).toBeNull();
    expect(ssoConfig(env({ ASTROLABE_SSO_PROVIDER: "saml2" }))).toBeNull();
    expect(ssoConfig(env({ ASTROLABE_SSO_GROUP_MAP: "not-json" }))).toBeNull();
  });
});
