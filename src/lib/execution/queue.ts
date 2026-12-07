/**
 * ASTROLABE — Reliable asynchronous execution layer (flagship directive §9).
 *
 * The connector front door (`events/store.ts`) decides WHAT may enter the
 * event log. This module is the durable work queue that decides WHEN slow,
 * fallible work runs and what happens when it keeps failing:
 *
 *  - AT-LEAST-ONCE + IDEMPOTENCY: a job is uniquely identified by its
 *    idempotency key, so a caller that retries an enqueue (or a route that is
 *    hit twice) gets the SAME job back instead of a second unit of work.
 *  - RETRY WITH EXPONENTIAL BACKOFF: a failed attempt schedules the next one
 *    at `base * 2^(attempt-1)`, capped, with deterministic ±15% jitter derived
 *    from the job id and attempt number. Deterministic jitter spreads a
 *    thundering herd without making replay non-reproducible.
 *  - DEAD-LETTER: after `maxAttempts`, the job moves to dead_letter with its
 *    last error and full attempt history. It is never silently dropped; an
 *    operator retries or discards it through the guarded admin surface.
 *  - CIRCUIT BREAKER per target: consecutive failures open the circuit, due
 *    jobs for that target are skipped (not failed) while it is open, and a
 *    single half-open probe after the cooldown decides whether to close it
 *    again. A target that is down stops consuming retry budget.
 *  - DURABILITY: every transition is written through the existing
 *    `persistRecord` seam, so a restart restores the queue with `rehydrateDurable`.
 *    Breaker state is operational, not history: it resets closed on boot,
 *    which is the safe direction (try again rather than stay blocked).
 *  - A WORKER: `startExecutionWorker` is an opt-in interval loop (enabled by
 *    `ASTROLABE_ASYNC_WORKER=1` in instrumentation). `processDueJobs` is the
 *    same tick the worker runs, exposed so tests and the admin console can
 *    drive it deterministically with an injected clock.
 *
 * What this is not: a distributed broker. It is an in-process durable queue
 * with the same contract a Redis/SQS-backed implementation would expose
 * (`enqueue`, `processDue`, `retry`, `discard`), so replacing the storage and
 * worker loop does not touch call sites. That boundary is stated in
 * docs/enterprise rather than implied.
 */

import { createHash } from "node:crypto";
import { persistRecord } from "@/lib/persistence/durable";

export type JobStatus =
  "queued" | "running" | "retrying" | "succeeded" | "dead_letter" | "cancelled";

export interface JobHistoryEntry {
  at: string;
  status: JobStatus;
  detail: string;
  /** Present for operator actions (retry/discard), never for the worker. */
  actor?: string;
}

export interface JobRecord {
  id: string;
  kind: string;
  /** The circuit-breaker key: a connector id, queue name or downstream system. */
  target: string;
  idempotencyKey: string;
  payload: Record<string, unknown>;
  status: JobStatus;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  updatedAt: string;
  /** Earliest time the next attempt may run (backoff). */
  nextAttemptAt: string;
  lastError: string | null;
  result: unknown;
  history: JobHistoryEntry[];
}

export interface EnqueueInput {
  kind: string;
  target: string;
  idempotencyKey: string;
  payload?: Record<string, unknown>;
  maxAttempts?: number;
  now?: Date;
}

export interface EnqueueResult {
  job: JobRecord;
  /** True when the idempotency key matched an existing job (nothing new ran). */
  deduped: boolean;
}

export type BreakerStatus = "closed" | "open" | "half_open";

export interface BreakerState {
  target: string;
  state: BreakerStatus;
  consecutiveFailures: number;
  openedAt: string | null;
  nextProbeAt: string | null;
  /** How many times this target has opened the circuit since boot. */
  trips: number;
}

export interface TickSummary {
  at: string;
  considered: number;
  processed: number;
  succeeded: number;
  retried: number;
  deadLettered: number;
  /** Due jobs left for a later tick because their target's circuit is open. */
  skippedOpenCircuit: number;
}

export interface ExecutionSnapshot {
  queue: {
    total: number;
    byStatus: Record<JobStatus, number>;
    due: number;
    oldestQueuedAt: string | null;
  };
  deadLetter: JobRecord[];
  breakers: BreakerState[];
  worker: { running: boolean; lastTickAt: string | null; lastTick: TickSummary | null };
}

export type JobHandler = (job: JobRecord) => Promise<unknown> | unknown;

/* ────────────────────────────────────────────
   Tunables (exported so tests and docs agree)
   ──────────────────────────────────────────── */

export const DEFAULT_MAX_ATTEMPTS = 3;
export const RETRY_BASE_MS = 1_000;
export const RETRY_MAX_MS = 5 * 60_000;
export const BREAKER_FAILURE_THRESHOLD = 3;
export const BREAKER_COOLDOWN_MS = 60_000;

/* ────────────────────────────────────────────
   Store
   ──────────────────────────────────────────── */

const jobs = new Map<string, JobRecord>();
const jobIdByKey = new Map<string, string>();
const breakers = new Map<string, BreakerState>();
const handlers = new Map<string, JobHandler>();
let sequence = 0;

let workerTimer: ReturnType<typeof setInterval> | null = null;
let workerTicking = false;
let lastTickAt: string | null = null;
let lastTick: TickSummary | null = null;

function copyJob(job: JobRecord): JobRecord {
  return {
    ...job,
    payload: { ...job.payload },
    history: job.history.map((h) => ({ ...h })),
  };
}

function copyBreaker(b: BreakerState): BreakerState {
  return { ...b };
}

/** Deterministic spread in [0,1) from the job identity and attempt number. */
function jitterUnit(jobId: string, attempt: number): number {
  const digest = createHash("sha256").update(`${jobId}:${attempt}`).digest();
  return digest[0] / 256;
}

/**
 * Backoff for the attempt that just failed. ±15% deterministic jitter keeps a
 * batch of jobs that failed together from retrying in lockstep while leaving
 * the schedule reproducible byte for byte.
 */
export function retryDelayMs(jobId: string, attempt: number): number {
  const exponential = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** Math.max(0, attempt - 1));
  const factor = 0.85 + 0.3 * jitterUnit(jobId, attempt);
  return Math.round(exponential * factor);
}

function breakerOf(target: string): BreakerState {
  let b = breakers.get(target);
  if (!b) {
    b = {
      target,
      state: "closed",
      consecutiveFailures: 0,
      openedAt: null,
      nextProbeAt: null,
      trips: 0,
    };
    breakers.set(target, b);
  }
  return b;
}

function recordBreakerSuccess(target: string): void {
  const b = breakerOf(target);
  b.state = "closed";
  b.consecutiveFailures = 0;
  b.openedAt = null;
  b.nextProbeAt = null;
}

function recordBreakerFailure(target: string, at: Date): void {
  const b = breakerOf(target);
  b.consecutiveFailures += 1;
  if (b.state === "half_open" || b.consecutiveFailures >= BREAKER_FAILURE_THRESHOLD) {
    b.state = "open";
    b.openedAt = at.toISOString();
    b.nextProbeAt = new Date(at.getTime() + BREAKER_COOLDOWN_MS).toISOString();
    b.trips += 1;
  }
}

/* ────────────────────────────────────────────
   Handlers
   ──────────────────────────────────────────── */

/** Register the executor for a job kind. Re-registering replaces it. */
export function registerJobHandler(kind: string, handler: JobHandler): void {
  handlers.set(kind, handler);
}

export function hasJobHandler(kind: string): boolean {
  return handlers.has(kind);
}

/* ────────────────────────────────────────────
   Enqueue
   ──────────────────────────────────────────── */

export function enqueueJob(input: EnqueueInput): EnqueueResult {
  const existingId = jobIdByKey.get(input.idempotencyKey);
  if (existingId) {
    const existing = jobs.get(existingId);
    if (existing) return { job: copyJob(existing), deduped: true };
  }

  const now = input.now ?? new Date();
  const at = now.toISOString();
  sequence += 1;
  const job: JobRecord = {
    id: `JOB-${String(sequence).padStart(6, "0")}`,
    kind: input.kind,
    target: input.target,
    idempotencyKey: input.idempotencyKey,
    payload: { ...(input.payload ?? {}) },
    status: "queued",
    attempts: 0,
    maxAttempts: input.maxAttempts ?? DEFAULT_MAX_ATTEMPTS,
    createdAt: at,
    updatedAt: at,
    nextAttemptAt: at,
    lastError: null,
    result: null,
    history: [{ at, status: "queued", detail: `enqueued:${input.kind}` }],
  };
  jobs.set(job.id, job);
  jobIdByKey.set(job.idempotencyKey, job.id);
  persistRecord("execution_job", job.id, job);
  return { job: copyJob(job), deduped: false };
}

/* ────────────────────────────────────────────
   Worker tick
   ──────────────────────────────────────────── */

/**
 * Run every job whose backoff has elapsed, in creation order. Deterministic
 * given the same jobs, handlers and clock: no wall-clock reads when `now` is
 * supplied, and no randomness beyond the hashed jitter.
 */
export async function processDueJobs(now: Date = new Date()): Promise<TickSummary> {
  const at = now.toISOString();
  const due = [...jobs.values()]
    .filter((j) => (j.status === "queued" || j.status === "retrying") && j.nextAttemptAt <= at)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));

  const summary: TickSummary = {
    at,
    considered: due.length,
    processed: 0,
    succeeded: 0,
    retried: 0,
    deadLettered: 0,
    skippedOpenCircuit: 0,
  };
  const probedThisTick = new Set<string>();

  for (const job of due) {
    const breaker = breakerOf(job.target);
    if (breaker.state === "open") {
      const cooldownOver = breaker.nextProbeAt !== null && breaker.nextProbeAt <= at;
      if (!cooldownOver) {
        summary.skippedOpenCircuit += 1;
        continue;
      }
      // Cooldown elapsed: allow exactly one half-open probe per target.
      breaker.state = "half_open";
    }
    if (breaker.state === "half_open") {
      if (probedThisTick.has(job.target)) continue;
      probedThisTick.add(job.target);
    }

    summary.processed += 1;
    job.attempts += 1;
    job.status = "running";
    job.updatedAt = at;
    job.history.push({ at, status: "running", detail: `attempt:${job.attempts}` });

    const handler = handlers.get(job.kind);
    let failure: string | null = null;
    let result: unknown = null;
    if (!handler) {
      failure = `no_handler:${job.kind}`;
    } else {
      try {
        result = await handler(copyJob(job));
      } catch (err) {
        failure = err instanceof Error ? err.message : String(err);
      }
    }

    if (failure === null) {
      job.status = "succeeded";
      job.lastError = null;
      job.result = result ?? null;
      job.updatedAt = at;
      job.history.push({ at, status: "succeeded", detail: "completed" });
      recordBreakerSuccess(job.target);
      summary.succeeded += 1;
    } else {
      job.lastError = failure;
      recordBreakerFailure(job.target, now);
      job.updatedAt = at;
      if (job.attempts >= job.maxAttempts) {
        job.status = "dead_letter";
        job.history.push({ at, status: "dead_letter", detail: failure });
        summary.deadLettered += 1;
      } else {
        const delay = retryDelayMs(job.id, job.attempts);
        job.status = "retrying";
        job.nextAttemptAt = new Date(now.getTime() + delay).toISOString();
        job.history.push({
          at,
          status: "retrying",
          detail: `${failure} · retry in ${delay}ms`,
        });
        summary.retried += 1;
      }
    }
    persistRecord("execution_job", job.id, job);
  }

  return summary;
}

/* ────────────────────────────────────────────
   Operator actions (guarded by the admin route)
   ──────────────────────────────────────────── */

export function retryDeadLetterJob(
  jobId: string,
  actor: string,
  now: Date = new Date(),
): JobRecord | null {
  const job = jobs.get(jobId);
  if (!job || job.status !== "dead_letter") return null;
  const at = now.toISOString();
  job.status = "queued";
  job.attempts = 0;
  job.nextAttemptAt = at;
  job.updatedAt = at;
  job.history.push({ at, status: "queued", detail: "operator retry", actor });
  // An explicit human retry means the upstream was presumably fixed; give the
  // target a clean circuit instead of making the job wait out the cooldown.
  recordBreakerSuccess(job.target);
  persistRecord("execution_job", job.id, job);
  return copyJob(job);
}

export function discardDeadLetterJob(
  jobId: string,
  actor: string,
  reason: string,
  now: Date = new Date(),
): JobRecord | null {
  const job = jobs.get(jobId);
  if (!job || job.status !== "dead_letter") return null;
  const at = now.toISOString();
  job.status = "cancelled";
  job.updatedAt = at;
  job.history.push({ at, status: "cancelled", detail: `discarded: ${reason}`, actor });
  persistRecord("execution_job", job.id, job);
  return copyJob(job);
}

/* ────────────────────────────────────────────
   Reads
   ──────────────────────────────────────────── */

export function listJobs(filter?: { status?: JobStatus; kind?: string }): JobRecord[] {
  return [...jobs.values()]
    .filter((j) => (filter?.status ? j.status === filter.status : true))
    .filter((j) => (filter?.kind ? j.kind === filter.kind : true))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
    .map(copyJob);
}

export function jobById(id: string): JobRecord | null {
  const job = jobs.get(id);
  return job ? copyJob(job) : null;
}

export function deadLetterJobs(): JobRecord[] {
  return listJobs({ status: "dead_letter" });
}

export function listBreakers(): BreakerState[] {
  return [...breakers.values()].map(copyBreaker).sort((a, b) => a.target.localeCompare(b.target));
}

export function breakerFor(target: string): BreakerState {
  return copyBreaker(breakerOf(target));
}

export function executionSnapshot(now: Date = new Date()): ExecutionSnapshot {
  const byStatus: Record<JobStatus, number> = {
    queued: 0,
    running: 0,
    retrying: 0,
    succeeded: 0,
    dead_letter: 0,
    cancelled: 0,
  };
  const all = [...jobs.values()];
  for (const j of all) byStatus[j.status] += 1;
  const at = now.toISOString();
  const due = all.filter(
    (j) => (j.status === "queued" || j.status === "retrying") && j.nextAttemptAt <= at,
  ).length;
  const waiting = all
    .filter((j) => j.status === "queued" || j.status === "retrying")
    .map((j) => j.createdAt)
    .sort();
  return {
    queue: {
      total: all.length,
      byStatus,
      due,
      oldestQueuedAt: waiting[0] ?? null,
    },
    deadLetter: deadLetterJobs(),
    breakers: listBreakers(),
    worker: {
      running: workerTimer !== null,
      lastTickAt,
      lastTick: lastTick ? { ...lastTick } : null,
    },
  };
}

/* ────────────────────────────────────────────
   Worker loop (opt-in)
   ──────────────────────────────────────────── */

/**
 * Start the interval worker. Idempotent: a second call while running is a
 * no-op that returns the existing stop function. The timer is unref'd so it
 * never keeps a process alive on its own.
 */
export function startExecutionWorker(opts: { intervalMs?: number } = {}): () => void {
  if (workerTimer) return () => stopExecutionWorker();
  const intervalMs = opts.intervalMs ?? 5_000;
  const tick = async () => {
    if (workerTicking) return;
    workerTicking = true;
    try {
      const summary = await processDueJobs();
      lastTickAt = new Date().toISOString();
      lastTick = summary;
    } finally {
      workerTicking = false;
    }
  };
  void tick();
  workerTimer = setInterval(() => void tick(), intervalMs);
  (workerTimer as unknown as { unref?: () => void }).unref?.();
  return () => stopExecutionWorker();
}

export function stopExecutionWorker(): void {
  if (workerTimer) clearInterval(workerTimer);
  workerTimer = null;
}

/* ────────────────────────────────────────────
   Durability + test hooks
   ──────────────────────────────────────────── */

/** Boot restore from the durable journal. Breakers start closed (safe). */
export function restoreExecutionJobs(rows: JobRecord[]): number {
  jobs.clear();
  jobIdByKey.clear();
  breakers.clear();
  sequence = 0;
  for (const row of rows) {
    const job: JobRecord = {
      ...row,
      payload: { ...row.payload },
      history: row.history.map((h) => ({ ...h })),
    };
    // A job that was running when the process stopped has no completion
    // record. Re-deliver it (at-least-once) instead of leaving it "running"
    // forever; handlers are idempotent by contract.
    if (job.status === "running") {
      job.status = "retrying";
      job.nextAttemptAt = new Date().toISOString();
      job.history.push({
        at: job.nextAttemptAt,
        status: "retrying",
        detail: "recovered from an interrupted run",
      });
    }
    jobs.set(job.id, job);
    jobIdByKey.set(job.idempotencyKey, job.id);
    const n = Number(job.id.replace(/^JOB-/, ""));
    if (Number.isFinite(n) && n > sequence) sequence = n;
  }
  return jobs.size;
}

/** Test hook: reset queue, breakers and sequence. Handlers stay registered. */
export function clearExecutionForTesting(): void {
  jobs.clear();
  jobIdByKey.clear();
  breakers.clear();
  sequence = 0;
  lastTickAt = null;
  lastTick = null;
}
