import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { NextRequest } from "next/server";
import {
  BREAKER_COOLDOWN_MS,
  breakerFor,
  clearExecutionForTesting,
  discardDeadLetterJob,
  enqueueJob,
  executionSnapshot,
  jobById,
  listJobs,
  processDueJobs,
  registerJobHandler,
  restoreExecutionJobs,
  retryDeadLetterJob,
  retryDelayMs,
  type JobRecord,
} from "../../src/lib/execution/queue";
import {
  MemoryBackend,
  flushDurable,
  setDurableBackendForTesting,
} from "../../src/lib/persistence/durable";
import { newSession, signSession, type Session } from "../../src/lib/privacy/access";

const T0 = new Date("2026-01-05T09:00:00Z");
const at = (ms: number) => new Date(T0.getTime() + ms);

/* A controllable handler: fails while `failUntilAttempt` has not passed. */
let failUntilAttempt = 0;
const handled: string[] = [];
registerJobHandler("exec_test", async (job) => {
  handled.push(job.id);
  if (job.attempts <= failUntilAttempt) throw new Error(`boom-${job.attempts}`);
  return { ok: true, id: job.id };
});
registerJobHandler("exec_route", async (job) => ({ routed: job.id }));

beforeEach(() => {
  clearExecutionForTesting();
  failUntilAttempt = 0;
  handled.length = 0;
});
afterEach(() => {
  clearExecutionForTesting();
  setDurableBackendForTesting(null);
});

describe("idempotent enqueue", () => {
  test("the same key returns the same job and never creates a second one", () => {
    const first = enqueueJob({
      kind: "exec_test",
      target: "t1",
      idempotencyKey: "key-1",
      now: T0,
    });
    const second = enqueueJob({
      kind: "exec_test",
      target: "t1",
      idempotencyKey: "key-1",
      now: at(5_000),
    });
    expect(first.deduped).toBe(false);
    expect(second.deduped).toBe(true);
    expect(second.job.id).toBe(first.job.id);
    expect(listJobs().length).toBe(1);
    expect(second.job.createdAt).toBe(T0.toISOString());
  });
});

describe("retry with exponential backoff", () => {
  test("fails, waits out the backoff, then succeeds on the third attempt", async () => {
    failUntilAttempt = 2;
    const { job } = enqueueJob({
      kind: "exec_test",
      target: "t1",
      idempotencyKey: "retry-1",
      maxAttempts: 5,
      now: T0,
    });

    const first = await processDueJobs(T0);
    expect(first.retried).toBe(1);
    const afterFirst = jobById(job.id)!;
    expect(afterFirst.status).toBe("retrying");
    const delay1 = retryDelayMs(job.id, 1);
    expect(delay1).toBeGreaterThanOrEqual(850);
    expect(delay1).toBeLessThanOrEqual(1150);
    expect(afterFirst.nextAttemptAt).toBe(at(delay1).toISOString());

    // One millisecond early: not due, nothing runs.
    expect((await processDueJobs(at(delay1 - 1))).processed).toBe(0);

    const second = await processDueJobs(at(delay1));
    expect(second.retried).toBe(1);
    const delay2 = retryDelayMs(job.id, 2);
    expect(delay2).toBeGreaterThan(delay1);
    expect(jobById(job.id)!.nextAttemptAt).toBe(at(delay1 + delay2).toISOString());

    const third = await processDueJobs(at(delay1 + delay2));
    expect(third.succeeded).toBe(1);
    const final = jobById(job.id)!;
    expect(final.status).toBe("succeeded");
    expect(final.attempts).toBe(3);
    expect(final.result).toEqual({ ok: true, id: job.id });
    expect(final.history.map((h) => h.status)).toEqual([
      "queued",
      "running",
      "retrying",
      "running",
      "retrying",
      "running",
      "succeeded",
    ]);
  });

  test("the backoff is deterministic for the same job and attempt", () => {
    expect(retryDelayMs("JOB-000001", 3)).toBe(retryDelayMs("JOB-000001", 3));
    expect(retryDelayMs("JOB-000001", 3)).not.toBe(retryDelayMs("JOB-000002", 3));
  });
});

describe("dead-letter and circuit breaker", () => {
  test("exhausted retries dead-letter; consecutive failures open the circuit", async () => {
    failUntilAttempt = 100;
    for (const key of ["dl-1", "dl-2", "dl-3"]) {
      enqueueJob({
        kind: "exec_test",
        target: "downstream",
        idempotencyKey: key,
        maxAttempts: 1,
        now: T0,
      });
    }
    const summary = await processDueJobs(T0);
    expect(summary.deadLettered).toBe(3);
    expect(listJobs({ status: "dead_letter" }).length).toBe(3);
    const breaker = breakerFor("downstream");
    expect(breaker.state).toBe("open");
    expect(breaker.trips).toBe(1);

    // While open, due jobs are skipped rather than burning attempts.
    enqueueJob({
      kind: "exec_test",
      target: "downstream",
      idempotencyKey: "dl-4",
      maxAttempts: 3,
      now: T0,
    });
    const skipped = await processDueJobs(T0);
    expect(skipped.processed).toBe(0);
    expect(skipped.skippedOpenCircuit).toBe(1);
    expect(listJobs({ status: "queued" }).length).toBe(1);

    // Cooldown over: one half-open probe runs. It fails, so the circuit
    // re-opens and the trip count rises.
    const probe = await processDueJobs(at(BREAKER_COOLDOWN_MS));
    expect(probe.processed).toBe(1);
    expect(breakerFor("downstream").state).toBe("open");
    expect(breakerFor("downstream").trips).toBe(2);

    // Upstream recovers: the next probe succeeds and closes the circuit.
    failUntilAttempt = 0;
    await processDueJobs(at(BREAKER_COOLDOWN_MS * 2));
    expect(breakerFor("downstream").state).toBe("closed");
    expect(breakerFor("downstream").consecutiveFailures).toBe(0);
  });
});

describe("operator reconciliation", () => {
  test("retry revives a dead-lettered job and resets its circuit", async () => {
    failUntilAttempt = 100;
    const { job } = enqueueJob({
      kind: "exec_test",
      target: "flaky",
      idempotencyKey: "op-1",
      maxAttempts: 1,
      now: T0,
    });
    // Two more failures on the same target reach the breaker threshold.
    enqueueJob({
      kind: "exec_test",
      target: "flaky",
      idempotencyKey: "op-1b",
      maxAttempts: 1,
      now: T0,
    });
    enqueueJob({
      kind: "exec_test",
      target: "flaky",
      idempotencyKey: "op-1c",
      maxAttempts: 1,
      now: T0,
    });
    await processDueJobs(T0);
    expect(jobById(job.id)!.status).toBe("dead_letter");
    expect(breakerFor("flaky").state).toBe("open");

    // An explicit human retry is a statement that the upstream was fixed.
    const retried = retryDeadLetterJob(job.id, "ADMIN-A", at(10_000))!;
    expect(retried.status).toBe("queued");
    expect(retried.attempts).toBe(0);
    expect(breakerFor("flaky").state).toBe("closed");

    failUntilAttempt = 0;
    expect((await processDueJobs(at(10_000))).succeeded).toBe(1);
    expect(jobById(job.id)!.status).toBe("succeeded");
  });

  test("discard cancels with a reason and refuses anything not dead-lettered", async () => {
    failUntilAttempt = 100;
    const { job } = enqueueJob({
      kind: "exec_test",
      target: "retired",
      idempotencyKey: "op-2",
      maxAttempts: 1,
      now: T0,
    });
    await processDueJobs(T0);

    const discarded = discardDeadLetterJob(job.id, "ADMIN-A", "upstream retired", at(5_000))!;
    expect(discarded.status).toBe("cancelled");
    expect(discarded.history.at(-1)?.detail).toContain("upstream retired");
    expect(discardDeadLetterJob(job.id, "ADMIN-A", "again", at(6_000))).toBeNull();
    expect(retryDeadLetterJob(job.id, "ADMIN-A", at(6_000))).toBeNull();
  });
});

describe("durability", () => {
  test("queue survives a simulated restart, including an interrupted run", async () => {
    const shared = new MemoryBackend();
    setDurableBackendForTesting(shared);

    const { job } = enqueueJob({
      kind: "exec_test",
      target: "t1",
      idempotencyKey: "dur-1",
      now: T0,
    });
    await processDueJobs(T0);
    expect(jobById(job.id)!.status).toBe("succeeded");

    // A second job is persisted mid-run, as a crash would leave it.
    enqueueJob({ kind: "exec_test", target: "t1", idempotencyKey: "dur-2", now: T0 });
    const running = listJobs({ status: "queued" })[0];
    const interrupted: JobRecord = { ...running, status: "running" };
    const rows = await shared.loadAll("execution_job");
    await shared.append("execution_job", interrupted.id, interrupted);
    await flushDurable();

    const allRows = await shared.loadAll("execution_job");
    // The journal is keyed by job id: the interrupted row replaced the queued
    // one rather than adding a duplicate entry.
    expect(allRows.length).toBe(rows.length);
    expect(allRows.find((r) => r.key === interrupted.id)?.payload).toMatchObject({
      status: "running",
    });

    clearExecutionForTesting();
    expect(listJobs().length).toBe(0);

    const restored = restoreExecutionJobs(allRows.map((r) => r.payload as JobRecord));
    expect(restored).toBe(2);
    expect(jobById(job.id)!.status).toBe("succeeded");
    const recovered = jobById(interrupted.id)!;
    expect(recovered.status).toBe("retrying");
    expect(recovered.history.at(-1)?.detail).toContain("interrupted run");
  });
});

describe("execution route authority and actions", () => {
  async function cookieFor(session: Session): Promise<string> {
    return `astrolabe_session=${await signSession(session)}`;
  }
  function adminSub(sub: string): Session {
    return newSession({ sub, role: "admin", name: sub, scope: ["*"] });
  }
  function request(
    path: string,
    init: { method?: string; cookie?: string; body?: unknown } = {},
  ): NextRequest {
    const headers = new Headers();
    if (init.cookie) headers.set("cookie", init.cookie);
    if (init.body !== undefined) headers.set("content-type", "application/json");
    return new NextRequest(`http://localhost:3100${path}`, {
      method: init.method ?? "GET",
      headers,
      body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    });
  }

  test("anonymous 401, employee 403, admin drives the queue", async () => {
    const { GET, POST } = await import("../../src/app/api/v1/admin/execution/route");
    expect((await GET(request("/api/v1/admin/execution"))).status).toBe(401);

    const employee = newSession({
      sub: "E-1042",
      role: "employee",
      name: "Maria",
      scope: ["E-1042"],
    });
    expect(
      (await GET(request("/api/v1/admin/execution", { cookie: await cookieFor(employee) }))).status,
    ).toBe(403);

    const admin = await cookieFor(adminSub("ADMIN-A"));
    const read = await GET(request("/api/v1/admin/execution", { cookie: admin }));
    expect(read.status).toBe(200);
    const readBody = await read.json();
    expect(readBody.data.queue.total).toBe(0);
    expect(Array.isArray(readBody.data.breakers)).toBe(true);

    // A custom job so run_due has exactly one unit of work and no connector
    // side effects; the route's clock is the real one, so enqueue with it.
    enqueueJob({ kind: "exec_route", target: "route-target", idempotencyKey: "route-run" });
    const tick = await POST(
      request("/api/v1/admin/execution", {
        method: "POST",
        cookie: admin,
        body: { action: "run_due" },
      }),
    );
    expect(tick.status).toBe(200);
    expect((await tick.json()).data.succeeded).toBe(1);

    const enqueue = await POST(
      request("/api/v1/admin/execution", {
        method: "POST",
        cookie: admin,
        body: {
          action: "enqueue_sync",
          connectorId: "hris-primary",
          idempotencyKey: "route-sync-1",
          dryRun: true,
        },
      }),
    );
    expect(enqueue.status).toBe(200);
    const enqueueBody = await enqueue.json();
    expect(enqueueBody.data.deduped).toBe(false);
    expect(enqueueBody.data.job.kind).toBe("connector_sync");

    const again = await POST(
      request("/api/v1/admin/execution", {
        method: "POST",
        cookie: admin,
        body: {
          action: "enqueue_sync",
          connectorId: "hris-primary",
          idempotencyKey: "route-sync-1",
          dryRun: true,
        },
      }),
    );
    expect((await again.json()).data.deduped).toBe(true);

    const badRetry = await POST(
      request("/api/v1/admin/execution", {
        method: "POST",
        cookie: admin,
        body: { action: "retry", jobId: "JOB-999999" },
      }),
    );
    expect(badRetry.status).toBe(409);

    const unknownAction = await POST(
      request("/api/v1/admin/execution", {
        method: "POST",
        cookie: admin,
        body: { action: "drop-everything" },
      }),
    );
    expect(unknownAction.status).toBe(422);

    const snapshot = await GET(request("/api/v1/admin/execution", { cookie: admin }));
    const snapshotBody = await snapshot.json();
    expect(snapshotBody.data.queue.byStatus.succeeded).toBe(1);
    expect(snapshotBody.data.queue.byStatus.queued).toBe(1);
  });
});
