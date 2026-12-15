/**
 * /api/v1/auth/sso at the boundary.
 *
 * The federation core is tested elsewhere with a real keypair. This file
 * tests the route's binding rule: the signature is over `signingInput`, so
 * the `claims` object must BE the claims inside those signed bytes. A valid
 * signature paired with different claims is a forgery of the easiest kind,
 * and a missing expiry is an assertion that can be replayed forever.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import { createSign, generateKeyPairSync } from "node:crypto";
import { resetReplayCache } from "@/lib/auth/federation";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();

function sign(input: string): string {
  const s = createSign("RSA-SHA256");
  s.update(input);
  s.end();
  return s.sign(privateKey).toString("base64url");
}

const b64url = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");

const nowSec = () => Math.floor(Date.now() / 1000);

function assertion(claims: Record<string, unknown>): {
  signingInput: string;
  signature: string;
  claims: Record<string, unknown>;
} {
  const signingInput = `${b64url({ alg: "RS256", typ: "JWT" })}.${b64url(claims)}`;
  return { signingInput, signature: sign(signingInput), claims };
}

const baseClaims = () => ({
  iss: "https://idp.example.test",
  aud: "astrolabe",
  sub: "HRBP-1",
  exp: nowSec() + 600,
  iat: nowSec(),
  jti: `jti-${Math.random()}`,
  groups: ["Emirates-HRBP"],
  amr: ["otp"],
});

async function post(body: unknown) {
  const route = await import("../../src/app/api/v1/auth/sso/route");
  const res = await route.POST(
    new NextRequest("http://localhost:3100/api/v1/auth/sso", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
  return { status: res.status, body: await res.json(), setCookie: res.headers.get("set-cookie") };
}

beforeEach(() => {
  resetReplayCache();
  process.env.ASTROLABE_SSO_PROVIDER = "oidc";
  process.env.ASTROLABE_SSO_ISSUER = "https://idp.example.test";
  process.env.ASTROLABE_SSO_AUDIENCE = "astrolabe";
  process.env.ASTROLABE_SSO_CERT_PEM = publicPem;
  process.env.ASTROLABE_SSO_GROUP_MAP = '{"Emirates-HRBP":"hrbp"}';
  process.env.ASTROLABE_SSO_ALLOWED_GROUPS = '["Emirates-HRBP"]';
});

afterEach(() => {
  delete process.env.ASTROLABE_SSO_PROVIDER;
  delete process.env.ASTROLABE_SSO_ISSUER;
  delete process.env.ASTROLABE_SSO_AUDIENCE;
  delete process.env.ASTROLABE_SSO_CERT_PEM;
  delete process.env.ASTROLABE_SSO_GROUP_MAP;
  delete process.env.ASTROLABE_SSO_ALLOWED_GROUPS;
});

describe("the SSO route trusts only the signed claims", () => {
  test("a correctly signed assertion issues the session cookie", async () => {
    const res = await post({ provider: "oidc", ...assertion(baseClaims()) });
    expect(res.status).toBe(200);
    expect(res.setCookie).toContain("astrolabe_session=");
  });

  test("claims that differ from the signed payload are refused", async () => {
    const good = assertion(baseClaims());
    // Same signature, same signingInput, but the caller claims to be someone else.
    const forged = { ...good, claims: { ...good.claims, sub: "HRBP-2" } };
    const res = await post({ provider: "oidc", ...forged });
    expect(res.status).toBe(401);
    expect(res.body.error.message).toContain("sub");
  });

  test("an assertion without a finite expiry is refused", async () => {
    const claims = baseClaims();
    delete (claims as Record<string, unknown>).exp;
    const res = await post({ provider: "oidc", ...assertion(claims) });
    expect(res.status).toBe(401);
  });

  test("an assertion issued in the future is refused", async () => {
    const claims = { ...baseClaims(), iat: nowSec() + 3600 };
    const res = await post({ provider: "oidc", ...assertion(claims) });
    expect(res.status).toBe(401);
  });

  test("a replayed assertion id is refused", async () => {
    const claims = baseClaims();
    const first = await post({ provider: "oidc", ...assertion(claims) });
    expect(first.status).toBe(200);
    const second = await post({ provider: "oidc", ...assertion(claims) });
    expect(second.status).toBe(409);
  });
});
