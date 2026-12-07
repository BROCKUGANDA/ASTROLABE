"use client";

/**
 * Work queues (flagship directive §5) — one workbench for the exceptions and
 * requests an operator actually has to move: open service requests with their
 * owner queue and SLA, escalations awaiting acknowledgement, quarantined
 * connector deliveries and dead-lettered execution jobs.
 *
 * It prioritises unresolved PROCESS issues, never people: there is no
 * employee ranking, score or sentiment here. Actions call the real guarded
 * routes (request transition, execution retry/discard) and the list reloads
 * from the server afterwards.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowUpDown,
  CheckCircle2,
  ChevronDown,
  Inbox,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  Timer,
  Wrench,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import type { OpsDashboard } from "@/lib/ops/dashboard";
import type { ExecutionSnapshot, JobRecord } from "@/lib/execution/queue";
import type { QuarantinedEvent } from "@/lib/events/store";

interface ApiEnvelope<T> {
  ok: boolean;
  data: T | null;
  error: { code: string; message: string; hint?: string } | null;
}

interface QueueRequest {
  id: string;
  ref: string;
  employeeId: string;
  type: string;
  ownerGroup: string;
  assignee: string;
  status: string;
  openedAt: string;
  slaHours: number;
  reassignCount: number;
  returnCount: number;
  /** Present when the named owner is away and someone else is covering. */
  cover?: {
    ownerId: string;
    ownerName: string;
    coveringId: string | null;
    coveringName: string | null;
    until: string | null;
    reason: string | null;
  };
}

interface EventsPayload {
  admittedCount: number;
  deadLetterCount: number;
  duplicateCount: number;
  deadLetter: QuarantinedEvent[];
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", ...init });
  const body = (await res.json()) as ApiEnvelope<T>;
  if (!res.ok || !body.ok || body.data === null) {
    throw new Error(body.error?.message ?? `Request failed (${res.status})`);
  }
  return body.data;
}

const NEXT_ACTION: Record<string, { to: string; label: string; labelAr: string }> = {
  submitted: { to: "acknowledged", label: "Acknowledge", labelAr: "استلام" },
  acknowledged: { to: "in_progress", label: "Start work", labelAr: "بدء العمل" },
  in_progress: { to: "resolved", label: "Resolve", labelAr: "حل" },
  waiting_employee: { to: "in_progress", label: "Resume", labelAr: "استئناف" },
  reopened: { to: "in_progress", label: "Take reopened", labelAr: "استلام المعاد" },
  returned: { to: "in_progress", label: "Resume", labelAr: "استئناف" },
  reassigned: { to: "in_progress", label: "Accept reassignment", labelAr: "قبول الإسناد" },
};

const STATUS_TONE: Record<string, string> = {
  submitted: "var(--status-watch)",
  acknowledged: "var(--brand-400)",
  in_progress: "var(--brand-500)",
  waiting_employee: "var(--accent-500)",
  returned: "var(--status-watch)",
  reassigned: "var(--accent-500)",
  reopened: "var(--status-friction)",
  resolved: "var(--status-steady)",
  closed: "var(--status-steady)",
};

function Chip({ label, color }: { label: string; color: string }) {
  return (
    <span
      className="inline-flex items-center rounded-full px-1.5 py-0.5 text-[9px] font-medium"
      style={{
        color,
        background: `color-mix(in srgb, ${color} 12%, transparent)`,
        border: `1px solid color-mix(in srgb, ${color} 30%, transparent)`,
      }}
    >
      {label}
    </span>
  );
}

export function WorkQueuesPanel() {
  const locale = useAppStore((s) => s.locale);
  const ar = locale === "ar";
  const [dashboard, setDashboard] = useState<OpsDashboard | null>(null);
  const [requests, setRequests] = useState<QueueRequest[]>([]);
  const [execution, setExecution] = useState<ExecutionSnapshot | null>(null);
  const [events, setEvents] = useState<EventsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [ownerGroup, setOwnerGroup] = useState("all");
  const [status, setStatus] = useState("open");
  const [sort, setSort] = useState<"breach" | "newest" | "owner">("breach");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [showDeadLetters, setShowDeadLetters] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dash, reqs, exec, ev] = await Promise.all([
        fetchJson<OpsDashboard>("/api/v1/admin/ops"),
        fetchJson<{ items: QueueRequest[] }>("/api/v1/requests?limit=50"),
        fetchJson<ExecutionSnapshot>("/api/v1/admin/execution"),
        fetchJson<EventsPayload>("/api/v1/admin/events"),
      ]);
      setDashboard(dash);
      setRequests(reqs.items);
      setExecution(exec);
      setEvents(ev);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = useCallback(
    async (key: string, fn: () => Promise<unknown>) => {
      setBusy(key);
      setActionError(null);
      try {
        await fn();
        await load();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  const transition = useCallback(
    (request: QueueRequest, to: string) =>
      act(`req:${request.id}:${to}`, () =>
        fetchJson(`/api/v1/requests/${request.id}/transition`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            to,
            idempotencyKey: `${request.id}-${to}-${Date.now().toString(36)}`,
          }),
        }),
      ),
    [act],
  );

  const jobAction = useCallback(
    (job: JobRecord, action: "retry" | "discard") =>
      act(`job:${job.id}:${action}`, () =>
        fetchJson("/api/v1/admin/execution", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action,
            jobId: job.id,
            ...(action === "discard" ? { reason: "operator discarded from Work queues" } : {}),
          }),
        }),
      ),
    [act],
  );

  const asOf = dashboard?.asOf ?? new Date().toISOString();
  const elapsed = useCallback(
    (openedAt: string) =>
      Math.max(0, (new Date(asOf).getTime() - new Date(openedAt).getTime()) / 3600000),
    [asOf],
  );

  const visible = useMemo(() => {
    const needle = query.trim().toLowerCase();
    const openStatuses = new Set([
      "submitted",
      "acknowledged",
      "in_progress",
      "waiting_employee",
      "returned",
      "reassigned",
      "reopened",
      "validated",
      "draft",
    ]);
    const filtered = requests.filter((r) => {
      if (status === "open" && !openStatuses.has(r.status)) return false;
      if (status !== "open" && status !== "all" && r.status !== status) return false;
      if (ownerGroup !== "all" && r.ownerGroup !== ownerGroup) return false;
      if (!needle) return true;
      return `${r.ref} ${r.type} ${r.assignee} ${r.employeeId} ${r.ownerGroup}`
        .toLowerCase()
        .includes(needle);
    });
    return filtered.sort((a, b) => {
      if (sort === "owner")
        return a.ownerGroup.localeCompare(b.ownerGroup) || a.ref.localeCompare(b.ref);
      if (sort === "newest") return b.openedAt.localeCompare(a.openedAt);
      const breachA = elapsed(a.openedAt) / a.slaHours;
      const breachB = elapsed(b.openedAt) / b.slaHours;
      return breachB - breachA;
    });
  }, [requests, query, ownerGroup, status, sort, elapsed]);

  const ownerGroups = useMemo(
    () => [...new Set(requests.map((r) => r.ownerGroup))].sort(),
    [requests],
  );
  const statuses = useMemo(() => [...new Set(requests.map((r) => r.status))].sort(), [requests]);

  const breachedOpen = dashboard?.requests.slaBreached ?? 0;
  const pendingAck = dashboard?.requests.pendingAcknowledgement ?? 0;
  const ackBreached = dashboard?.escalations.acknowledgementBreached ?? 0;
  const deadJobs = execution?.deadLetter.length ?? 0;
  const dlqEvents = events?.deadLetterCount ?? 0;

  const stat = (label: string, value: number, color?: string) => (
    <div
      key={label}
      className="rounded-[10px] p-2.5"
      style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
    >
      <div className="text-[10px] uppercase tracking-wide" style={{ color: "var(--text-lo)" }}>
        {label}
      </div>
      <div
        className="mt-0.5 text-[20px] font-semibold tabular"
        style={{ color: color ?? "var(--text-hi)" }}
      >
        {value}
      </div>
    </div>
  );

  return (
    <div className="space-y-4">
      <header className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1
            className="flex items-center gap-2 text-[22px] font-semibold tracking-tight"
            style={{ color: "var(--text-hi)" }}
          >
            <Wrench className="h-5 w-5" strokeWidth={1.75} style={{ color: "var(--brand-400)" }} />
            {ar ? "قوائم العمل" : "Work queues"}
          </h1>
          <p className="mt-1 max-w-[76ch] text-[12px]" style={{ color: "var(--text-mid)" }}>
            {ar
              ? "طلبات واستثناءات تحتاج إجراءً: استلام، بدء، حل، إعادة محاولة، أو تجاهل. تُرتَّب المشكلات العملية، لا الأشخاص."
              : "Requests and exceptions that need a move: acknowledge, start, resolve, retry or discard. It orders process issues, never people."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="ast-focus inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium"
          style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            strokeWidth={1.75}
          />
          {ar ? "تحديث" : "Refresh"}
        </button>
      </header>

      {actionError && (
        <div
          role="alert"
          className="flex items-center gap-2 rounded-[10px] p-3 text-[11px]"
          style={{
            background: "var(--surface-1)",
            border: "1px solid var(--status-friction)",
            color: "var(--text-mid)",
          }}
        >
          <AlertTriangle
            className="h-3.5 w-3.5 shrink-0"
            strokeWidth={1.75}
            style={{ color: "var(--status-friction)" }}
          />
          <span className="flex-1">{actionError}</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {stat(
          ar ? "مخترقة" : "SLA breached",
          breachedOpen,
          breachedOpen ? "var(--status-friction)" : undefined,
        )}
        {stat(
          ar ? "بانتظار الاستلام" : "Pending ack",
          pendingAck,
          pendingAck ? "var(--status-watch)" : undefined,
        )}
        {stat(
          ar ? "استلام متأخر" : "Ack breached",
          ackBreached,
          ackBreached ? "var(--status-friction)" : undefined,
        )}
        {stat(
          ar ? "مهام ميتة" : "Dead-letter jobs",
          deadJobs,
          deadJobs ? "var(--status-watch)" : undefined,
        )}
        {stat(
          ar ? "تسليمات معزولة" : "Quarantined events",
          dlqEvents,
          dlqEvents ? "var(--status-watch)" : undefined,
        )}
      </div>

      <div
        className="flex flex-wrap items-center gap-2 rounded-[12px] p-3"
        style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
      >
        <label className="relative min-w-[200px] flex-1">
          <span className="sr-only">{ar ? "ابحث" : "Search"}</span>
          <Search
            className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
            strokeWidth={1.75}
            style={{ color: "var(--text-lo)" }}
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={ar ? "ابحث بالمرجع أو المالك…" : "Search ref, owner, employee…"}
            className="ast-focus h-9 w-full rounded-full ps-9 pe-3 text-[12px]"
            style={{
              background: "var(--surface-2)",
              border: "1px solid var(--border)",
              color: "var(--text-hi)",
            }}
          />
        </label>
        <select
          value={ownerGroup}
          onChange={(e) => setOwnerGroup(e.target.value)}
          aria-label={ar ? "المجموعة" : "Owner group"}
          className="ast-focus h-9 rounded-full px-2 text-[12px]"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        >
          <option value="all">{ar ? "كل المجموعات" : "All owner groups"}</option>
          {ownerGroups.map((g) => (
            <option key={g} value={g}>
              {g}
            </option>
          ))}
        </select>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value)}
          aria-label={ar ? "الحالة" : "Status"}
          className="ast-focus h-9 rounded-full px-2 text-[12px]"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        >
          <option value="open">{ar ? "المفتوحة" : "Open only"}</option>
          <option value="all">{ar ? "الكل" : "All"}</option>
          {statuses.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <label
          className="flex items-center gap-1.5 text-[11px]"
          style={{ color: "var(--text-lo)" }}
        >
          <ArrowUpDown className="h-3 w-3" strokeWidth={1.75} />
          <select
            value={sort}
            onChange={(e) => setSort(e.target.value as typeof sort)}
            aria-label={ar ? "الترتيب" : "Sort"}
            className="ast-focus h-9 rounded-full px-2 text-[12px]"
            style={{
              background: "var(--surface-2)",
              border: "1px solid var(--border)",
              color: "var(--text-hi)",
            }}
          >
            <option value="breach">{ar ? "الأقرب للاختراق" : "Closest to breach"}</option>
            <option value="newest">{ar ? "الأحدث" : "Newest"}</option>
            <option value="owner">{ar ? "حسب المجموعة" : "By owner group"}</option>
          </select>
        </label>
        <span className="text-[11px] tabular" style={{ color: "var(--text-lo)" }}>
          {visible.length}/{requests.length}
        </span>
      </div>

      {loading && (
        <div role="status" aria-label={ar ? "جارٍ التحميل" : "Loading"} className="space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-14 animate-pulse rounded-[12px]"
              style={{ background: "var(--surface-1)" }}
            />
          ))}
        </div>
      )}

      {!loading && error && (
        <div
          className="flex items-center gap-2 rounded-[10px] p-3 text-[12px]"
          style={{ background: "var(--surface-1)", border: "1px solid var(--status-friction)" }}
        >
          <AlertTriangle
            className="h-4 w-4"
            strokeWidth={1.75}
            style={{ color: "var(--status-friction)" }}
          />
          <span className="flex-1">{error}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="ast-focus h-8 rounded-full px-3 text-[11px] font-semibold"
            style={{ border: "1px solid var(--border)" }}
          >
            {ar ? "إعادة" : "Retry"}
          </button>
        </div>
      )}

      {!loading && !error && (
        <>
          <section
            className="rounded-[14px] p-4"
            style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
          >
            <h2
              className="flex items-center gap-2 text-[13px] font-semibold"
              style={{ color: "var(--text-hi)" }}
            >
              <Inbox
                className="h-3.5 w-3.5"
                strokeWidth={1.75}
                style={{ color: "var(--brand-400)" }}
              />
              {ar ? "طلبات الخدمة" : "Service requests"}
              <span className="text-[11px] font-normal" style={{ color: "var(--text-lo)" }}>
                {ar ? "مرتّبة حسب قرب الاختراق" : "ordered by breach pressure"}
              </span>
            </h2>
            {visible.length === 0 ? (
              <div className="py-8 text-center text-[12px]" style={{ color: "var(--text-mid)" }}>
                <CheckCircle2
                  className="mx-auto h-5 w-5"
                  strokeWidth={1.5}
                  style={{ color: "var(--status-steady)" }}
                />
                <p className="mt-1">
                  {ar ? "لا طلبات تطابق هذا النطاق." : "No requests match this scope."}
                </p>
              </div>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {visible.map((r) => {
                  const ratio = elapsed(r.openedAt) / r.slaHours;
                  const tone =
                    ratio >= 2
                      ? "var(--status-blocked)"
                      : ratio >= 1
                        ? "var(--status-friction)"
                        : ratio >= 0.8
                          ? "var(--status-watch)"
                          : "var(--brand-400)";
                  const open = expanded === r.id;
                  const next = NEXT_ACTION[r.status];
                  return (
                    <li
                      key={r.id}
                      className="rounded-md"
                      style={{
                        background: "var(--surface-0)",
                        border: "1px solid var(--border-soft)",
                      }}
                    >
                      <div className="flex flex-wrap items-center gap-2 p-2 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setExpanded(open ? null : r.id)}
                          aria-expanded={open}
                          className="ast-focus flex min-w-0 flex-1 items-center gap-2 text-start"
                        >
                          <span className="font-mono" style={{ color: "var(--brand-400)" }}>
                            {r.ref}
                          </span>
                          <span className="truncate" style={{ color: "var(--text-hi)" }}>
                            {r.type.replace(/_/g, " ")}
                          </span>
                          <Chip
                            label={r.status}
                            color={STATUS_TONE[r.status] ?? "var(--text-mid)"}
                          />
                          <span style={{ color: "var(--text-lo)" }}>
                            {r.ownerGroup} · {r.assignee}
                          </span>
                          {r.cover && (
                            <Chip
                              label={
                                ar
                                  ? `${r.cover.ownerName} في إجازة · ${r.cover.coveringName ?? "لا بديل متاح"} يغطي`
                                  : `${r.cover.ownerName} away · ${r.cover.coveringName ?? "no cover available"} covering`
                              }
                              color="var(--accent-500)"
                            />
                          )}
                          <span className="tabular" style={{ color: tone }}>
                            {Math.round(elapsed(r.openedAt))}h / {r.slaHours}h
                          </span>
                          {r.reassignCount > 0 && (
                            <Chip
                              label={`${r.reassignCount}× reassigned`}
                              color="var(--accent-500)"
                            />
                          )}
                          <ChevronDown
                            className={`ms-auto h-3.5 w-3.5 shrink-0 transition-transform ${open ? "rotate-180" : ""}`}
                            strokeWidth={1.75}
                            style={{ color: "var(--text-lo)" }}
                          />
                        </button>
                        {next && (
                          <button
                            type="button"
                            onClick={() => void transition(r, next.to)}
                            disabled={busy !== null}
                            className="ast-focus inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                            style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
                          >
                            {busy === `req:${r.id}:${next.to}` ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : null}
                            {ar ? next.labelAr : next.label}
                          </button>
                        )}
                      </div>
                      {open && (
                        <div
                          className="grid gap-x-3 gap-y-0.5 border-t px-2 py-2 text-[10px] sm:grid-cols-2"
                          style={{ borderColor: "var(--border-soft)", color: "var(--text-mid)" }}
                        >
                          <div>
                            {ar ? "الموظف" : "Employee"}:{" "}
                            <span className="font-mono">{r.employeeId}</span>
                          </div>
                          <div>
                            {ar ? "المعرّف" : "Request id"}:{" "}
                            <span className="font-mono">{r.id}</span>
                          </div>
                          <div>
                            {ar ? "فُتح" : "Opened"}:{" "}
                            <span className="tabular">{new Date(r.openedAt).toLocaleString()}</span>
                          </div>
                          <div>
                            {ar ? "أُعيد للموظف" : "Returned"}:{" "}
                            <span className="tabular">{r.returnCount}×</span>
                          </div>
                          <div>
                            {ar ? "أُعيد إسناده" : "Reassigned"}:{" "}
                            <span className="tabular">{r.reassignCount}×</span>
                          </div>
                          <div>
                            {ar ? "الهدف" : "Target"}:{" "}
                            <span className="tabular">{r.slaHours}h</span>
                          </div>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          <section
            className="rounded-[14px] p-4"
            style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
          >
            <h2
              className="flex flex-wrap items-center gap-2 text-[13px] font-semibold"
              style={{ color: "var(--text-hi)" }}
            >
              <ShieldAlert
                className="h-3.5 w-3.5"
                strokeWidth={1.75}
                style={{ color: "var(--status-watch)" }}
              />
              {ar ? "الاستثناءات" : "Exceptions"}
              <span className="text-[11px] font-normal" style={{ color: "var(--text-lo)" }}>
                {ar ? "مهام ميتة وتسليمات معزولة" : "dead-lettered jobs and quarantined deliveries"}
              </span>
            </h2>

            <div className="mt-2 space-y-1.5">
              {(execution?.deadLetter ?? []).length === 0 &&
              (events?.deadLetter ?? []).length === 0 ? (
                <div className="py-6 text-center text-[12px]" style={{ color: "var(--text-mid)" }}>
                  <CheckCircle2
                    className="mx-auto h-5 w-5"
                    strokeWidth={1.5}
                    style={{ color: "var(--status-steady)" }}
                  />
                  <p className="mt-1">{ar ? "لا استثناءات مفتوحة." : "No open exceptions."}</p>
                </div>
              ) : (
                <>
                  {(execution?.deadLetter ?? []).map((job) => (
                    <div
                      key={job.id}
                      className="flex flex-wrap items-center gap-2 rounded-md p-2 text-[11px]"
                      style={{
                        background: "var(--surface-0)",
                        border: "1px solid var(--border-soft)",
                      }}
                    >
                      <Timer
                        className="h-3 w-3"
                        strokeWidth={1.75}
                        style={{ color: "var(--status-watch)" }}
                      />
                      <span className="font-mono" style={{ color: "var(--brand-400)" }}>
                        {job.id}
                      </span>
                      <span style={{ color: "var(--text-hi)" }}>
                        {job.kind} · {job.target}
                      </span>
                      <span style={{ color: "var(--text-lo)" }}>
                        {job.lastError ?? "unknown error"}
                      </span>
                      <span className="ms-auto flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => void jobAction(job, "retry")}
                          disabled={busy !== null}
                          className="ast-focus h-7 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                          style={{ border: "1px solid var(--border)", color: "var(--brand-400)" }}
                        >
                          {busy === `job:${job.id}:retry` ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : ar ? (
                            "إعادة"
                          ) : (
                            "Retry"
                          )}
                        </button>
                        <button
                          type="button"
                          onClick={() => void jobAction(job, "discard")}
                          disabled={busy !== null}
                          className="ast-focus h-7 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                          style={{
                            border: "1px solid var(--border)",
                            color: "var(--status-friction)",
                          }}
                        >
                          {busy === `job:${job.id}:discard` ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : ar ? (
                            "تجاهل"
                          ) : (
                            "Discard"
                          )}
                        </button>
                      </span>
                    </div>
                  ))}
                  {events && events.deadLetter.length > 0 && (
                    <div
                      className="rounded-md p-2 text-[11px]"
                      style={{
                        background: "var(--surface-0)",
                        border: "1px solid var(--border-soft)",
                      }}
                    >
                      <button
                        type="button"
                        onClick={() => setShowDeadLetters(!showDeadLetters)}
                        aria-expanded={showDeadLetters}
                        className="ast-focus flex w-full items-center gap-2 text-start"
                      >
                        <AlertTriangle
                          className="h-3 w-3"
                          strokeWidth={1.75}
                          style={{ color: "var(--status-friction)" }}
                        />
                        <span style={{ color: "var(--text-hi)" }}>
                          {ar ? "تسليمات معزولة" : "Quarantined deliveries"} ·{" "}
                          {events.deadLetterCount}
                        </span>
                        <span style={{ color: "var(--text-lo)" }}>
                          {ar
                            ? "تحتاج قراراً بشرياً قبل التطبيق"
                            : "need a human decision before applying"}
                        </span>
                        <ChevronDown
                          className={`ms-auto h-3.5 w-3.5 transition-transform ${showDeadLetters ? "rotate-180" : ""}`}
                          strokeWidth={1.75}
                        />
                      </button>
                      {showDeadLetters && (
                        <ul className="mt-1.5 space-y-1">
                          {events.deadLetter
                            .slice(-8)
                            .reverse()
                            .map((row) => (
                              <li
                                key={`${row.eventId}-${row.quarantinedAt}`}
                                className="flex flex-wrap gap-x-2 rounded px-1.5 py-1"
                                style={{ background: "var(--surface-1)" }}
                              >
                                <span className="font-mono" style={{ color: "var(--text-hi)" }}>
                                  {row.eventId || "(no id)"}
                                </span>
                                <span style={{ color: "var(--status-friction)" }}>
                                  {row.reason}
                                </span>
                                <span style={{ color: "var(--text-mid)" }}>{row.detail}</span>
                                <span
                                  className="tabular ms-auto"
                                  style={{ color: "var(--text-lo)" }}
                                >
                                  {new Date(row.quarantinedAt).toLocaleString()}
                                </span>
                              </li>
                            ))}
                        </ul>
                      )}
                    </div>
                  )}
                </>
              )}
            </div>
          </section>

          <div className="flex items-start gap-2 text-[10px]" style={{ color: "var(--text-lo)" }}>
            <ShieldAlert className="mt-0.5 h-3 w-3 shrink-0" strokeWidth={1.75} />
            {ar
              ? `لقطة عند ${new Date(asOf).toISOString()} · كل إجراء يعيد التحقق من الدور على الخادم ويُسجَّل في سلسلة التدقيق. لا يوجد ترتيب للموظفين هنا.`
              : `Snapshot at ${new Date(asOf).toISOString()} · every action is re-authorised server-side and recorded in the audit chain. There is no employee ranking here.`}
          </div>
        </>
      )}
    </div>
  );
}
