/**
 * The door.
 *
 * The sign-in bootstrap is the one module every console passes through, and
 * its failure modes are user-visible: a shared in-flight promise resolves
 * the wrong person's session, and a fetch with no deadline strands the
 * interface on "Signing you in…" forever. These are runtime tests against
 * the real module with a stubbed fetch, plus static assertions for the
 * shell gate, which has no DOM harness in this repo.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureSession, invalidateSession, fetchSession } from "@/lib/session-client";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  invalidateSession();
});

describe("in-flight sign-ins are keyed by role and person", () => {
  // The stub holds each request open on a deferred gate: the test decides
  // when the response lands, so there is no sleep and no race.
  function gatedFetch(onCall: (init?: RequestInit) => void): { release: () => void } {
    const { promise: gate, resolve: release } = Promise.withResolvers<void>();
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      onCall(init);
      await gate;
      return new Response(
        JSON.stringify({ data: { signedInAs: { role: "employee", id: "E-1" } } }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch;
    return { release };
  }

  test("two people signing in at once get two requests, not one shared promise", async () => {
    const bodies: unknown[] = [];
    const { release } = gatedFetch((init) => bodies.push(JSON.parse(String(init?.body))));

    const first = ensureSession("employee", "E-1");
    const second = ensureSession("employee", "E-2");
    await Promise.resolve();
    expect(bodies.length).toBe(2);
    expect(bodies).toContainEqual({ employeeId: "E-1" });
    expect(bodies).toContainEqual({ employeeId: "E-2" });
    release();
    await Promise.all([first, second]);
  });

  test("the same key still dedupes", async () => {
    let calls = 0;
    const { release } = gatedFetch(() => {
      calls += 1;
    });

    const a = ensureSession("employee", "E-1");
    const b = ensureSession("employee", "E-1");
    await Promise.resolve();
    expect(calls).toBe(1);
    release();
    await Promise.all([a, b]);
  });
});

describe("every bootstrap request carries a deadline", () => {
  test("fetchSession passes an abort signal to fetch", async () => {
    let sawSignal: unknown = null;
    globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
      sawSignal = init?.signal;
      return new Response(JSON.stringify({ data: null }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;

    await fetchSession();
    expect(sawSignal).toBeInstanceOf(AbortSignal);
  });
});

describe("the shell gate is role-independent", () => {
  const page = read("src/app/page.tsx");

  test("pending and failed door states render outside the employee-only block", () => {
    const main = page.slice(page.indexOf("<main"), page.indexOf("</main>"));
    const employeeBlockStart = main.indexOf('{role === "employee" && (');
    const pending = main.indexOf('sessionState === "pending"');
    const failed = main.indexOf('sessionState === "failed"');
    expect(pending).toBeGreaterThanOrEqual(0);
    expect(failed).toBeGreaterThanOrEqual(0);
    // Both states must appear before the employee-only fragment opens.
    expect(pending).toBeLessThan(employeeBlockStart);
    expect(failed).toBeLessThan(employeeBlockStart);
  });

  test("a failed door offers both a retry and a way back to sign-in", () => {
    expect(page).toContain('sessionState === "failed"');
    const failedBlock = page.slice(
      page.indexOf('sessionState === "failed"'),
      page.indexOf("</main>"),
    );
    expect(failedBlock).toContain("ensureSession(");
    expect(failedBlock).toMatch(/Back to sign-in|العودة إلى تسجيل الدخول/);
  });

  test("the degraded banner is judge-only", () => {
    expect(page).toContain('role === "judge" && degradedLevel !== "L0"');
  });
});
