/**
 * ASTROLABE API — /api/v1/ask (POST)
 * Policy answering with simulated 3-stage retrieval + composition.
 * PRD §13, §19.
 */
import { NextRequest } from "next/server";
import { success, error } from "@/lib/api/envelope";
import { answer } from "@/lib/policy/retrieval";
import { employees, type Locale } from "@/lib/data/pack";
import { guard } from "@/lib/privacy/guard";
import { canAccessEmployee } from "@/lib/privacy/access";
import { RATE_LIMITS } from "@/lib/rate-limit";
import { enforceRateLimit } from "@/lib/api/rate-limit";

export const dynamic = "force-dynamic";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function POST(req: NextRequest) {
  const start = Date.now();
  const auth = await guard(req, "ask");
  if (!auth.ok) return auth.response;

  // Rate limit BEFORE we spend a turn on parsing — defence first (PRD §19).
  // Scope: "ask" — 30 / 5 min, keyed on the signed session.
  const rl = enforceRateLimit(req, "ask", RATE_LIMITS.ask, auth.session.sub);
  if (!rl.ok && rl.response) return rl.response;

  let body: { question?: string; locale?: "en" | "ar"; employeeId?: string };
  try {
    body = (await req.json()) as typeof body;
  } catch {
    return error("E_BAD_BODY", "Request body must be valid JSON", 400);
  }

  const question = (body.question ?? "").trim();
  const locale: Locale = body.locale === "ar" ? "ar" : "en";

  // The question is answered in the context of an employee's journey. A
  // session may only name someone it can already see, and an unknown id is a
  // 404 rather than being echoed back as if it existed.
  if (body.employeeId) {
    if (!employees.some((e) => e.id === body.employeeId)) {
      return error("E_NOT_FOUND", `Employee ${body.employeeId} not found`, 404);
    }
    if (!canAccessEmployee(auth.session, body.employeeId)) {
      return error("E_FORBIDDEN", "That employee is outside this session's scope.", 403, {
        hint: "An employee asks in their own context; staff are scoped by portfolio or cohort.",
        retryable: false,
      });
    }
  }

  if (!question) {
    return rl.apply(
      error("E_VALIDATION", "`question` is required", 422, {
        hint: "Ask something like: 'What is the relocation allowance for a single joiner?'",
      }),
    );
  }
  if (question.length > 1000) {
    return rl.apply(error("E_VALIDATION", "Question too long (max 1000 chars)", 422));
  }

  // Simulate 3-stage thinking: retrieval, reading, drafting.
  // 400–700ms total artificial latency (PRD §13 retrieval simulation).
  const totalLatency = 400 + Math.floor(Math.random() * 300);
  await delay(totalLatency);

  const policyAnswer = answer(question, locale);

  const stages = ["checking your journey", "reading policy", "drafting"];

  const res = success(
    {
      stages,
      answer: policyAnswer,
      employeeId: body.employeeId ?? null,
    },
    {
      // The PolicyAnswer's own `servedFrom` is one of "live"|"extractive"|"cache".
      // The API envelope only knows "live"|"cache"|"deterministic", so we map
      // "extractive" → "live" (the retrieval was live, just extractive in style).
      servedFrom: policyAnswer.servedFrom === "cache" ? "cache" : "live",
      degraded: policyAnswer.degraded,
      asOf: new Date().toISOString(),
      latencyMs: Date.now() - start,
    },
  );
  res.headers.set("X-RateLimit-Remaining", String(rl.result.remaining));
  res.headers.set("X-RateLimit-Reset", String(Math.ceil(rl.result.resetAt / 1000)));
  res.headers.set("X-RateLimit-Limit", String(RATE_LIMITS.ask.limit));
  return res;
}
