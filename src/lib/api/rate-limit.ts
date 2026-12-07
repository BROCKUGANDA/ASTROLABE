/**
 * One rate-limit gate for every API route (PRD §19).
 *
 * The routes used to repeat the same twenty lines: build a key, call the
 * limiter, log the refusal, hand-write the 429 envelope and copy the budget
 * headers onto every response. This module owns that shape once, so the next
 * route gets consistent behaviour (and consistent headers) by calling
 * `enforceRateLimit`.
 *
 * The key is always the identity the server already trusts: the signed
 * session's subject, or the edge-derived client IP when there is no session.
 * It is never a value the caller can edit in the body.
 */

import type { NextRequest, NextResponse } from "next/server";
import { error } from "@/lib/api/envelope";
import {
  buildIdentifier,
  formatRetrySeconds,
  getClientIp,
  rateLimit,
  type RateLimitResult,
} from "@/lib/rate-limit";
import { logger } from "@/lib/logger";

export interface RateLimitPreset {
  readonly limit: number;
  readonly windowMs: number;
}

const MESSAGES: Record<string, string> = {
  ask: "Too many questions. Please wait a moment.",
  requests: "Too many requests submitted. Please wait before opening another.",
  consent: "Too many consent changes. Please wait a moment.",
  pulse: "Too many pulse answers. Please wait a moment.",
  escalations: "Too many escalations. Please wait before filing another.",
  general: "Too many API calls. Please slow down.",
};

export interface RateLimitGate {
  /** True when the caller is inside the budget. */
  ok: boolean;
  result: RateLimitResult;
  /** The bucket key, for logs and tests. */
  identifier: string;
  /** The ready 429 response when `ok` is false; null otherwise. */
  response: NextResponse | null;
  /**
   * Copy the budget headers onto a response this call produces. Pass every
   * success and validation response so clients see one consistent contract.
   */
  apply: <T extends NextResponse>(res: T) => T;
}

export function enforceRateLimit(
  req: NextRequest,
  scope: string,
  preset: RateLimitPreset,
  userId?: string | null,
): RateLimitGate {
  const identifier = buildIdentifier(scope, getClientIp(req), userId);
  const result = rateLimit(identifier, preset.limit, preset.windowMs);

  const apply = <T extends NextResponse>(res: T): T => {
    res.headers.set("X-RateLimit-Remaining", String(result.remaining));
    res.headers.set("X-RateLimit-Reset", String(Math.ceil(result.resetAt / 1000)));
    res.headers.set("X-RateLimit-Limit", String(preset.limit));
    return res;
  };

  if (result.success) {
    return { ok: true, result, identifier, response: null, apply };
  }

  const retrySec = formatRetrySeconds(result.resetAt);
  logger.warn(`${scope} rate-limited`, {
    rlId: identifier,
    retrySec,
    requestId: req.headers.get("x-request-id") ?? undefined,
  });
  const response = error(
    "E_RATE_LIMIT",
    MESSAGES[scope] ?? "Too many requests. Please wait a moment.",
    429,
    { hint: `Try again in ${retrySec} seconds`, retryable: true },
  );
  response.headers.set("Retry-After", String(retrySec));
  apply(response);
  return { ok: false, result, identifier, response, apply };
}
