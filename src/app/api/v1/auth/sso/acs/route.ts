/**
 * ASTROLABE API — /api/v1/auth/sso/acs (POST)
 *
 * The SAML assertion consumer service endpoint. XML signature verification
 * needs canonicalisation, which this build does not implement: the
 * deployment's SAML proxy is the XMLDSig terminus (stated limit, see
 * docs/enterprise). What this route owns is the transaction and the reuse of
 * the hardened verification core:
 *
 *   - RelayState must equal the state in the signed transaction cookie, and
 *     the cookie must be unexpired (ten minutes);
 *   - the proxy forwards the exact signed bytes, the signature, and the
 *     decoded claims as form fields;
 *   - those are handed to POST /api/v1/auth/sso unchanged, which checks the
 *     signature, binds the claims to the signed bytes, and enforces the
 *     issuer/audience/expiry/MFA/replay rules.
 *
 * A successful completion redirects to the transaction's return path with
 * the session cookie attached; anything else returns the core's refusal.
 */
import { NextRequest, NextResponse } from "next/server";
import { error } from "@/lib/api/envelope";
import { secretEquals } from "@/lib/privacy/access";
import { OIDC_TX_COOKIE, decodeOidcTx, safeReturnTo } from "@/lib/auth/oidc-tx";
import { POST as completeSso } from "../route";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

function refuse(message: string, status = 401): NextResponse {
  const res = error("E_UNAUTHORIZED", message, status);
  res.cookies.delete(OIDC_TX_COOKIE);
  return res;
}

export async function POST(req: NextRequest) {
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return error("E_BAD_BODY", "Body must be form-encoded.", 400);
  }
  const relay = String(form.get("RelayState") ?? "");
  const signingInput = String(form.get("signingInput") ?? "");
  const signature = String(form.get("signature") ?? "");
  const claimsRaw = String(form.get("claims") ?? "");

  const tx = decodeOidcTx(req.cookies.get(OIDC_TX_COOKIE)?.value);
  if (!tx || !relay || !secretEquals(relay, tx.state)) {
    return refuse("The sign-in transaction is missing, expired or does not match.");
  }
  if (!signingInput || !signature || !claimsRaw) {
    return error("E_VALIDATION", "signingInput, signature and claims are required.", 400);
  }
  let claims: unknown;
  try {
    claims = JSON.parse(claimsRaw);
  } catch {
    return error("E_VALIDATION", "claims must be JSON.", 400);
  }

  const inner = new NextRequest(new URL("/api/v1/auth/sso", req.nextUrl.origin), {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ provider: "saml", signingInput, signature, claims }),
  });
  const response = await completeSso(inner);
  if (response.status !== 200) return response;

  const redirect = NextResponse.redirect(
    new URL(safeReturnTo(tx.returnTo), req.nextUrl.origin),
    303,
  );
  const issued = response.headers.get("set-cookie");
  if (issued) redirect.headers.append("set-cookie", issued);
  redirect.cookies.delete(OIDC_TX_COOKIE);
  return redirect;
}
