/**
 * The OIDC authorization-code flow.
 *
 * The IdP is a fixture: keys generated in-test, JWKS and token responses
 * served through an injected fetch. What is under test is that the token we
 * accept is signed by the key we fetched, that a rotated key gets exactly
 * one refresh (not an infinite loop), and that time/audience lies are
 * refused. No network.
 */
import { beforeEach, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { createSign, generateKeyPairSync } from "node:crypto";
import {
  clearJwksCacheForTesting,
  exchangeCode,
  verifyIdToken,
  type OidcConfig,
} from "@/lib/auth/oidc";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = {
  ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>),
  kid: "kid-1",
  use: "sig",
};

const config: OidcConfig = {
  authorizationUrl: "https://idp.example.test/authorize",
  tokenUrl: "https://idp.example.test/token",
  jwksUrl: "https://idp.example.test/jwks",
  clientId: "astrolabe",
  clientSecretRef: "OIDC_CLIENT_SECRET",
  redirectUri: "https://app.example.test/api/v1/auth/sso/callback",
  issuer: "https://idp.example.test",
};

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

function idToken(claims: Record<string, unknown>, kid = "kid-1"): string {
  const header = b64url({ alg: "RS256", typ: "JWT", kid });
  const payload = b64url(claims);
  const signature = createSign("RSA-SHA256")
    .update(`${header}.${payload}`)
    .sign(privateKey)
    .toString("base64url");
  return `${header}.${payload}.${signature}`;
}

const nowSec = () => Math.floor(Date.now() / 1000);
const goodClaims = () => ({
  iss: config.issuer,
  aud: config.clientId,
  sub: "HRBP-1",
  exp: nowSec() + 600,
  iat: nowSec(),
  nonce: "n-1",
  jti: "j-1",
});

function jwksFetch(keys: unknown[] = [jwk]): { fetchImpl: typeof fetch; calls: () => number } {
  let calls = 0;
  const fetchImpl = (async () => {
    calls += 1;
    return new Response(JSON.stringify({ keys }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls: () => calls };
}

beforeEach(() => clearJwksCacheForTesting());

describe("verifyIdToken", () => {
  test("a token signed by the published key verifies", async () => {
    const { fetchImpl } = jwksFetch();
    const claims = await verifyIdToken(idToken(goodClaims()), config, fetchImpl);
    expect(claims.sub).toBe("HRBP-1");
    expect(claims.nonce).toBe("n-1");
  });

  test("a tampered payload is refused", async () => {
    const { fetchImpl } = jwksFetch();
    const token = idToken(goodClaims());
    const [h, , s] = token.split(".");
    const forged = `${h}.${b64url({ ...goodClaims(), sub: "ADMIN-1" })}.${s}`;
    await expect(verifyIdToken(forged, config, fetchImpl)).rejects.toThrow(/signature/);
  });

  test("an unknown key id refreshes the JWKS exactly once, then refuses", async () => {
    const { fetchImpl, calls } = jwksFetch();
    await expect(
      verifyIdToken(idToken(goodClaims(), "kid-rotated"), config, fetchImpl),
    ).rejects.toThrow(/signature/);
    expect(calls()).toBe(2);
  });

  test("an expired token is refused", async () => {
    const { fetchImpl } = jwksFetch();
    const claims = { ...goodClaims(), exp: nowSec() - 1 };
    await expect(verifyIdToken(idToken(claims), config, fetchImpl)).rejects.toThrow(/expired/);
  });

  test("a token for another client is refused", async () => {
    const { fetchImpl } = jwksFetch();
    const claims = { ...goodClaims(), aud: "someone-else" };
    await expect(verifyIdToken(idToken(claims), config, fetchImpl)).rejects.toThrow(/audience/);
  });
});

describe("exchangeCode", () => {
  test("posts the code with its PKCE verifier and the server-held secret", async () => {
    let body = "";
    const fetchImpl = (async (_url: string | URL | Request, init?: RequestInit) => {
      body = String(init?.body);
      return new Response(JSON.stringify({ id_token: "the-token" }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    const token = await exchangeCode(config, {
      code: "code-1",
      codeVerifier: "verifier-1",
      clientSecret: "shhh",
      fetchImpl,
    });
    expect(token.id_token).toBe("the-token");
    expect(body).toContain("code=code-1");
    expect(body).toContain("code_verifier=verifier-1");
    expect(body).toContain("client_secret=shhh");
  });
});

describe("the OIDC routes fail closed", () => {
  test("start is 501 when the flow is not configured", async () => {
    const saved = process.env.ASTROLABE_OIDC_AUTHORIZATION_URL;
    delete process.env.ASTROLABE_OIDC_AUTHORIZATION_URL;
    try {
      const route = await import("../../src/app/api/v1/auth/sso/start/route");
      const res = await route.GET(new NextRequest("http://localhost:3100/api/v1/auth/sso/start"));
      expect(res.status).toBe(501);
    } finally {
      if (saved !== undefined) process.env.ASTROLABE_OIDC_AUTHORIZATION_URL = saved;
    }
  });

  test("callback refuses a request it did not start", async () => {
    process.env.ASTROLABE_OIDC_AUTHORIZATION_URL = config.authorizationUrl;
    process.env.ASTROLABE_OIDC_TOKEN_URL = config.tokenUrl;
    process.env.ASTROLABE_OIDC_JWKS_URL = config.jwksUrl;
    process.env.ASTROLABE_OIDC_CLIENT_ID = config.clientId;
    process.env.ASTROLABE_OIDC_CLIENT_SECRET_REF = config.clientSecretRef;
    process.env.ASTROLABE_OIDC_REDIRECT_URI = config.redirectUri;
    // The callback checks group mapping too; without it the door is 501
    // before the transaction is even examined.
    process.env.ASTROLABE_SSO_PROVIDER = "oidc";
    process.env.ASTROLABE_SSO_ISSUER = config.issuer ?? "";
    process.env.ASTROLABE_SSO_AUDIENCE = config.clientId;
    process.env.ASTROLABE_SSO_CERT_PEM = "unused-in-this-path";
    try {
      const route = await import("../../src/app/api/v1/auth/sso/callback/route");
      const res = await route.GET(
        new NextRequest("http://localhost:3100/api/v1/auth/sso/callback?code=c&state=s"),
      );
      expect(res.status).toBe(401);
    } finally {
      delete process.env.ASTROLABE_OIDC_AUTHORIZATION_URL;
      delete process.env.ASTROLABE_OIDC_TOKEN_URL;
      delete process.env.ASTROLABE_OIDC_JWKS_URL;
      delete process.env.ASTROLABE_OIDC_CLIENT_ID;
      delete process.env.ASTROLABE_OIDC_CLIENT_SECRET_REF;
      delete process.env.ASTROLABE_OIDC_REDIRECT_URI;
      delete process.env.ASTROLABE_SSO_PROVIDER;
      delete process.env.ASTROLABE_SSO_ISSUER;
      delete process.env.ASTROLABE_SSO_AUDIENCE;
      delete process.env.ASTROLABE_SSO_CERT_PEM;
    }
  });
});
