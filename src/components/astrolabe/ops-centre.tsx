"use client";

/**
 * Emirates Operations Centre card (flagship directive §8).
 *
 * Reads the guarded ops/workflow/policy/event endpoints and renders the
 * operational picture: volumes, SLA breaches, pending acknowledgements,
 * queue health, bottlenecks, escalations, the workflow and policy
 * registries, and the connector dead-letter list. Bottlenecks are queues
 * and owner groups — never ranked people — matching the platform's
 * privacy shape. Loading, error-with-retry and empty states are explicit
 * (§11) rather than a spinner that never resolves.
 */

import { useCallback, useEffect, useState } from "react";
import { Activity, AlertTriangle, RefreshCw } from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import type { OpsDashboard } from "@/lib/ops/dashboard";
import type { WorkflowVersion } from "@/lib/ops/workflows";
import type { RegisteredPolicy } from "@/lib/ops/policies";
import type { QuarantinedEvent } from "@/lib/events/store";
import type { ConnectorStatus } from "@/lib/connectors/framework";

interface OpsPayload {
  dashboard: OpsDashboard;
  workflows: WorkflowVersion[];
  currentPublishedId: string | null;
  policies: RegisteredPolicy[];
  retrievableNow: number;
  events: {
    admittedCount: number;
    deadLetterCount: number;
    duplicateCount: number;
    deadLetter: QuarantinedEvent[];
  };
  connectors: ConnectorStatus[];
}

async function fetchJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin" });
  const body = (await res.json()) as {
    ok: boolean;
    data: T | null;
    error?: { message?: string } | null;
  };
  if (!res.ok || !body.ok || body.data === null) {
    throw new Error(body.error?.message ?? `Request failed (${res.status})`);
  }
  return body.data;
}

function Stat({ label, value, tone }: { label: string; value: string | number; tone?: string }) {
  return (
    <div
      className="ast-box p-3"
      style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
    >
      <div
        className="text-[11px] font-medium uppercase tracking-wide"
        style={{ color: "var(--text-lo)" }}
      >
        {label}
      </div>
      <div
        className="mt-1 text-[20px] font-semibold tabular"
        style={{ color: tone ?? "var(--text-hi)" }}
      >
        {value}
      </div>
    </div>
  );
}

export function OpsCentreCard() {
  const locale = useAppStore((s) => s.locale);
  const ar = locale === "ar";
  const [data, setData] = useState<OpsPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [dashboard, wf, pol, ev, conn] = await Promise.all([
        fetchJson<OpsDashboard>("/api/v1/admin/ops"),
        fetchJson<{ workflows: WorkflowVersion[]; currentPublishedId: string | null }>(
          "/api/v1/admin/workflows",
        ),
        fetchJson<{ policies: RegisteredPolicy[]; retrievableNow: number }>(
          "/api/v1/admin/policies",
        ),
        fetchJson<OpsPayload["events"]>("/api/v1/admin/events"),
        fetchJson<{ connectors: ConnectorStatus[] }>("/api/v1/admin/connectors"),
      ]);
      setData({
        dashboard,
        workflows: wf.workflows,
        currentPublishedId: wf.currentPublishedId,
        policies: pol.policies,
        retrievableNow: pol.retrievableNow,
        events: ev,
        connectors: conn.connectors,
      });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const dir = ar ? "rtl" : "ltr";

  return (
    <section
      dir={dir}
      className="ast-box p-4 sm:p-5"
      style={{ background: "var(--surface-0)", border: "1px solid var(--border)" }}
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2
            className="text-[16px] font-semibold flex items-center gap-2"
            style={{ color: "var(--text-hi)" }}
          >
            <Activity
              className="w-4 h-4"
              strokeWidth={1.75}
              style={{ color: "var(--brand-400)" }}
            />
            {ar ? "مركز عمليات الإمارات" : "Emirates Operations Centre"}
          </h2>
          <p className="text-[12px] mt-1" style={{ color: "var(--text-mid)" }}>
            {ar
              ? "أحجام الطلبات، وخرق اتفاقيات الخدمة، والاعترافات المعلقة، وصحة القوائم، والعنق — مشتقة من سجل الأحداث."
              : "Request volumes, SLA breaches, pending acknowledgements, queue health and bottlenecks — derived from the event log."}
          </p>
        </div>
        <button
          onClick={() => void load()}
          className="ast-focus inline-flex items-center gap-2 h-9 px-3 rounded-full text-[12px] font-medium"
          style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
        >
          <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.75} />
          {ar ? "تحديث" : "Refresh"}
        </button>
      </div>

      {loading && (
        <div role="status" className="mt-4 space-y-2" aria-label={ar ? "جارٍ التحميل" : "Loading"}>
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-10 rounded-md animate-pulse"
              style={{ background: "var(--surface-1)" }}
            />
          ))}
        </div>
      )}

      {!loading && error && (
        <div
          className="mt-4 flex items-start gap-2 p-3 rounded-md"
          style={{ background: "var(--surface-1)" }}
          role="alert"
        >
          <AlertTriangle
            className="w-4 h-4 mt-0.5 shrink-0"
            strokeWidth={1.75}
            style={{ color: "var(--warning, #d97706)" }}
          />
          <div className="text-[12px]" style={{ color: "var(--text-mid)" }}>
            <span className="font-medium" style={{ color: "var(--text-hi)" }}>
              {ar ? "تعذّر تحميل مركز العمليات" : "Operations Centre unavailable"}
            </span>
            <div className="mt-0.5">{error}</div>
          </div>
        </div>
      )}

      {!loading && !error && data && (
        <div className="mt-4 space-y-5">
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2">
            <Stat
              label={ar ? "طلبات مفتوحة" : "Open requests"}
              value={data.dashboard.requests.open}
            />
            <Stat
              label={ar ? "خرق اتفاقية الخدمة" : "Requests SLA-breached"}
              value={data.dashboard.requests.slaBreached}
              tone={
                data.dashboard.requests.slaBreached > 0 ? "var(--destructive, #dc2626)" : undefined
              }
            />
            <Stat
              label={ar ? "اعترافات معلقة" : "Pending acks"}
              value={data.dashboard.requests.pendingAcknowledgement}
            />
            <Stat
              label={ar ? "مهام متجاوزة" : "Tasks breached"}
              value={
                data.dashboard.outstandingTasks.breachedSteps +
                data.dashboard.outstandingTasks.hardBreachedSteps
              }
            />
            <Stat
              label={ar ? "تصعيدات نشطة" : "Active escalations"}
              value={data.dashboard.escalations.active}
              tone={
                data.dashboard.escalations.acknowledgementBreached > 0
                  ? "var(--destructive, #dc2626)"
                  : undefined
              }
            />
            <Stat label={ar ? "محلولة" : "Resolved"} value={data.dashboard.requests.resolved} />
          </div>

          <div className="grid lg:grid-cols-2 gap-4">
            <div>
              <h3 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
                {ar ? "صحة القوائم" : "Queue health"}
              </h3>
              <ul className="mt-2 space-y-1.5">
                {data.dashboard.queueHealth.map((q) => (
                  <li
                    key={q.ownerGroup}
                    className="flex items-center justify-between gap-2 text-[12px] p-2 rounded-md"
                    style={{ background: "var(--surface-1)" }}
                  >
                    <span className="font-medium" style={{ color: "var(--text-hi)" }}>
                      {q.ownerGroup}
                    </span>
                    <span style={{ color: "var(--text-mid)" }}>
                      {ar ? "مفتوحة" : "open"} {q.openRequests} · {ar ? "مخترقة" : "breached"}{" "}
                      {q.breachedRequests} · {q.primary?.name ?? "—"} / {q.backup?.name ?? "—"}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h3 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
                {ar ? "عنق الزجاجة (مجموعات المالكين)" : "Bottlenecks (owner groups)"}
              </h3>
              {data.dashboard.bottlenecks.length === 0 ? (
                <p className="mt-2 text-[12px]" style={{ color: "var(--text-mid)" }}>
                  {ar ? "لا مهام مفتوحة." : "No open steps."}
                </p>
              ) : (
                <ul className="mt-2 space-y-1.5">
                  {data.dashboard.bottlenecks.slice(0, 6).map((b) => (
                    <li
                      key={`${b.stage}-${b.ownerGroup}`}
                      className="flex items-center justify-between gap-2 text-[12px] p-2 rounded-md"
                      style={{ background: "var(--surface-1)" }}
                    >
                      <span className="font-medium" style={{ color: "var(--text-hi)" }}>
                        {b.ownerGroup} · {b.stage}
                      </span>
                      <span style={{ color: "var(--text-mid)" }}>
                        {b.openSteps} {ar ? "مفتوحة" : "open"}, {b.breachedSteps}{" "}
                        {ar ? "مخترقة" : "breached"}
                        {b.medianWorkingHoursOpen !== null
                          ? ` · ~${b.medianWorkingHoursOpen}h`
                          : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div
            className="grid lg:grid-cols-3 gap-4 text-[12px]"
            style={{ color: "var(--text-mid)" }}
          >
            <div className="p-3 rounded-md" style={{ background: "var(--surface-1)" }}>
              <div className="font-semibold" style={{ color: "var(--text-hi)" }}>
                {ar ? "سير العمل" : "Workflow registry"}
              </div>
              <div className="mt-1">
                {data.workflows.length === 0
                  ? ar
                    ? "لا مسودات بعد — الخريطة الحية هي ملف الحزمة."
                    : "No drafts yet — the live map is the pack map."
                  : `${data.workflows.length} · ${ar ? "الحالية المنشورة" : "current published"}: ${data.currentPublishedId ?? "—"}`}
              </div>
              <div className="mt-1 text-[11px]">
                {ar
                  ? "النشر يبدّل الخريطة الحية فوراً في هذه العملية؛ والتراجع يستعيد الإصدار السابق."
                  : "Publishing hot-swaps the live map in this process; rollback swaps the prior version back."}
              </div>
            </div>
            <div className="p-3 rounded-md" style={{ background: "var(--surface-1)" }}>
              <div className="font-semibold" style={{ color: "var(--text-hi)" }}>
                {ar ? "الوثائق" : "Policy corpus"}
              </div>
              <div className="mt-1">
                {data.policies.length} {ar ? "قطعة" : "chunks"} · {data.retrievableNow}{" "}
                {ar ? "قابلة للاستشهاد الآن" : "citable now"}
              </div>
              <div className="mt-1 text-[11px]">
                {ar
                  ? "غير المنشورة أو المنتهية لا تُستشهد أبداً."
                  : "Draft, retired and out-of-window chunks are never cited."}
              </div>
            </div>
            <div className="p-3 rounded-md" style={{ background: "var(--surface-1)" }}>
              <div className="font-semibold" style={{ color: "var(--text-hi)" }}>
                {ar ? "أحداث الموصلات" : "Connector events"}
              </div>
              <div className="mt-1">
                {data.events.admittedCount} {ar ? "مقبولة" : "admitted"} ·{" "}
                {data.events.duplicateCount} {ar ? "مكررة" : "duplicates"} ·{" "}
                {data.events.deadLetterCount} {ar ? "في قائمة الميتة" : "dead-lettered"}
              </div>
              {data.events.deadLetter.length > 0 && (
                <div className="mt-1 text-[11px]">
                  {ar ? "أحدث سبب" : "Latest"}:{" "}
                  {data.events.deadLetter[data.events.deadLetter.length - 1].reason}
                </div>
              )}
              {data.connectors.length > 0 && (
                <ul className="mt-2 space-y-0.5 text-[11px]">
                  {data.connectors.map((c) => (
                    <li key={c.id} className="flex items-center justify-between gap-2">
                      <span style={{ color: "var(--text-mid)" }}>{c.name}</span>
                      <span
                        style={{
                          color: c.lastError ? "var(--destructive, #dc2626)" : "var(--text-lo)",
                        }}
                      >
                        {c.mode === "simulated" ? (ar ? "محاكاة" : "simulated") : "live"}
                        {c.lastSyncAt
                          ? ` · ${ar ? "آخر مزامنة" : "synced"} ${new Date(c.lastSyncAt).toLocaleTimeString(ar ? "ar-AE" : "en-AE", { hour: "2-digit", minute: "2-digit" })}`
                          : ` · ${ar ? "لم تتم المزامنة" : "never synced"}`}
                        {c.deadLettered > 0 ? ` · ${c.deadLettered} DLQ` : ""}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}
