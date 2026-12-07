"use client";

/**
 * Operational analytics (flagship directive §8) — real figures from the
 * analytics read model, with k≥5 suppression and an explicit
 * "not measured, and why" list instead of invented trends.
 */

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BarChart3,
  Clock,
  Gauge,
  Loader2,
  MessageSquareQuote,
  RefreshCw,
  ShieldCheck,
  Users,
} from "lucide-react";
import type { AnalyticsResult, JourneyFilter } from "@/lib/ops/analytics";
import { useAppStore } from "@/lib/store/app-store";

interface ApiEnvelope<T> {
  ok: boolean;
  data: T | null;
  error: { code: string; message: string; hint?: string } | null;
}

const OWNER_GROUPS = ["IT", "HR", "Learning", "Facilities", "Mobility", "Payroll", "Immigration"];

function pct(value: number | null): string {
  return value === null ? "—" : `${value}%`;
}

function Kpi({
  label,
  labelAr,
  value,
  caption,
  captionAr,
  tone,
  ar,
}: {
  label: string;
  labelAr: string;
  value: string;
  caption: string;
  captionAr: string;
  tone?: string;
  ar: boolean;
}) {
  return (
    <div
      className="rounded-[12px] p-3"
      style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
    >
      <div
        className="text-[10px] font-medium uppercase tracking-[0.12em]"
        style={{ color: "var(--text-lo)" }}
      >
        {ar ? labelAr : label}
      </div>
      <div
        className="mt-1 text-[24px] font-semibold tabular leading-tight"
        style={{ color: tone ?? "var(--text-hi)" }}
      >
        {value}
      </div>
      <div className="mt-0.5 text-[10px]" style={{ color: "var(--text-mid)" }}>
        {ar ? captionAr : caption}
      </div>
    </div>
  );
}

function SectionCard({
  title,
  titleAr,
  Icon,
  children,
  ar,
}: {
  title: string;
  titleAr: string;
  Icon: typeof Gauge;
  children: React.ReactNode;
  ar: boolean;
}) {
  return (
    <section
      className="rounded-[14px] p-4"
      style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
    >
      <h2
        className="flex items-center gap-2 text-[13px] font-semibold"
        style={{ color: "var(--text-hi)" }}
      >
        <Icon className="h-3.5 w-3.5" strokeWidth={1.75} style={{ color: "var(--brand-400)" }} />
        {ar ? titleAr : title}
      </h2>
      <div className="mt-3">{children}</div>
    </section>
  );
}

export function AnalyticsPanel() {
  const locale = useAppStore((s) => s.locale);
  const ar = locale === "ar";
  const [journeyType, setJourneyType] = useState<JourneyFilter>("all");
  const [ownerGroup, setOwnerGroup] = useState("all");
  const [asOf, setAsOf] = useState("");
  const [data, setData] = useState<AnalyticsResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ journeyType, ownerGroup });
      if (asOf) params.set("asOf", new Date(asOf).toISOString());
      const res = await fetch(`/api/v1/admin/analytics?${params.toString()}`, {
        credentials: "same-origin",
      });
      const body = (await res.json()) as ApiEnvelope<AnalyticsResult>;
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? `Request failed (${res.status})`);
      }
      setData(body.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [journeyType, ownerGroup, asOf]);

  useEffect(() => {
    void load();
  }, [load]);

  const selectStyle = {
    background: "var(--surface-2)",
    border: "1px solid var(--border)",
    color: "var(--text-hi)",
  } as const;

  return (
    <div className="space-y-4">
      <header className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1
            className="flex items-center gap-2 text-[22px] font-semibold tracking-tight"
            style={{ color: "var(--text-hi)" }}
          >
            <BarChart3
              className="h-5 w-5"
              strokeWidth={1.75}
              style={{ color: "var(--brand-400)" }}
            />
            {ar ? "التحليلات التشغيلية" : "Operational analytics"}
          </h1>
          <p className="mt-1 max-w-[70ch] text-[12px]" style={{ color: "var(--text-mid)" }}>
            {ar
              ? "أرقام محسوبة من الحزمة وسجل الطلبات وسجل الإجابات ومخزن التصعيدات. لا اتجاهات مُختلقة: ما لا تدعمه البيانات يُعلن أنه غير مقيس."
              : "Figures computed from the pack, request ledger, answer log and escalation store. No invented trends: what the data cannot support is declared not measured."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="ast-focus inline-flex h-9 items-center gap-2 rounded-full px-3 text-[12px] font-medium"
          style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            strokeWidth={1.75}
          />
          {ar ? "تحديث" : "Refresh"}
        </button>
      </header>

      <div
        className="flex flex-wrap items-end gap-2 rounded-[12px] p-3"
        style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
      >
        <label
          className="flex flex-col gap-1 text-[10px] uppercase tracking-wide"
          style={{ color: "var(--text-lo)" }}
        >
          {ar ? "حتى تاريخ" : "As of"}
          <input
            type="date"
            value={asOf}
            onChange={(e) => setAsOf(e.target.value)}
            className="ast-focus h-9 rounded-full px-3 text-[12px] normal-case tracking-normal tabular"
            style={{ ...selectStyle, colorScheme: "dark" }}
          />
        </label>
        <label
          className="flex flex-col gap-1 text-[10px] uppercase tracking-wide"
          style={{ color: "var(--text-lo)" }}
        >
          {ar ? "نوع الرحلة" : "Journey"}
          <select
            value={journeyType}
            onChange={(e) => setJourneyType(e.target.value as JourneyFilter)}
            className="ast-focus h-9 rounded-full px-3 text-[12px] normal-case tracking-normal"
            style={selectStyle}
          >
            <option value="all">{ar ? "الكل" : "All journeys"}</option>
            <option value="onboarding">{ar ? "التهيئة" : "Onboarding"}</option>
            <option value="mobility">{ar ? "الانتقال" : "Mobility"}</option>
          </select>
        </label>
        <label
          className="flex flex-col gap-1 text-[10px] uppercase tracking-wide"
          style={{ color: "var(--text-lo)" }}
        >
          {ar ? "الإدارة" : "Department"}
          <select
            value={ownerGroup}
            onChange={(e) => setOwnerGroup(e.target.value)}
            className="ast-focus h-9 rounded-full px-3 text-[12px] normal-case tracking-normal"
            style={selectStyle}
          >
            <option value="all">{ar ? "الكل" : "All owner groups"}</option>
            {OWNER_GROUPS.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        </label>
        <span
          className="ms-auto inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-[10px] font-medium"
          style={{
            color: "var(--accent-500)",
            background: "color-mix(in srgb, var(--accent-500) 10%, transparent)",
            border: "1px solid color-mix(in srgb, var(--accent-500) 30%, transparent)",
          }}
        >
          <ShieldCheck className="h-3 w-3" strokeWidth={1.75} />
          {ar ? "بيانات تركيبية · k≥5" : "Synthetic pack · k≥5"}
        </span>
      </div>

      {loading && (
        <div role="status" aria-label={ar ? "جارٍ التحميل" : "Loading"} className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-24 animate-pulse rounded-[12px]"
              style={{ background: "var(--surface-1)" }}
            />
          ))}
        </div>
      )}

      {!loading && error && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[12px] p-4 text-[12px]"
          style={{ background: "var(--surface-1)", border: "1px solid var(--status-friction)" }}
        >
          <AlertTriangle
            className="mt-0.5 h-4 w-4 shrink-0"
            strokeWidth={1.75}
            style={{ color: "var(--status-friction)" }}
          />
          <div className="flex-1">
            <div className="font-semibold" style={{ color: "var(--text-hi)" }}>
              {ar ? "تعذّر تحميل التحليلات" : "Analytics unavailable"}
            </div>
            <div className="mt-0.5" style={{ color: "var(--text-mid)" }}>
              {error}
            </div>
          </div>
          <button
            type="button"
            onClick={() => void load()}
            className="ast-focus h-8 rounded-full px-3 text-[11px] font-semibold"
            style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
          >
            {ar ? "إعادة" : "Retry"}
          </button>
        </div>
      )}

      {!loading && !error && data && (
        <>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
            <Kpi
              ar={ar}
              label="Journey completion"
              labelAr="اكتمال الرحلة"
              value={pct(data.journey.completionRate)}
              caption={`${data.journey.fullyComplete}/${data.population.employees} fully complete`}
              captionAr={`${data.journey.fullyComplete}/${data.population.employees} مكتملون`}
              tone="var(--brand-400)"
            />
            <Kpi
              ar={ar}
              label="SLA attainment"
              labelAr="تحقيق اتفاقية الخدمة"
              value={pct(data.requests.slaAttainment)}
              caption={`${data.requests.open} open requests`}
              captionAr={`${data.requests.open} طلب مفتوح`}
              tone={
                data.requests.slaAttainment !== null && data.requests.slaAttainment < 80
                  ? "var(--status-watch)"
                  : undefined
              }
            />
            <Kpi
              ar={ar}
              label="First-time completeness"
              labelAr="الاكتمال من أول مرة"
              value={pct(data.requests.firstTimeCompleteness)}
              caption="requests never returned"
              captionAr="طلبات لم تُعَد للمعلومات"
            />
            <Kpi
              ar={ar}
              label="Reassignment"
              labelAr="إعادة الإسناد"
              value={pct(data.requests.reassignmentFrequency)}
              caption={`${data.requests.total} requests in view`}
              captionAr={`${data.requests.total} طلباً في النطاق`}
            />
            <Kpi
              ar={ar}
              label="Abstain rate"
              labelAr="معدل الامتناع"
              value={pct(data.assistant.abstainRate)}
              caption={`${data.assistant.logged} logged answers`}
              captionAr={`${data.assistant.logged} إجابة مسجلة`}
            />
            <Kpi
              ar={ar}
              label="Mean grounding"
              labelAr="متوسط التأصيل"
              value={
                data.assistant.meanGrounding === null
                  ? "—"
                  : data.assistant.meanGrounding.toFixed(2)
              }
              caption={`${data.assistant.answered} cited answers`}
              captionAr={`${data.assistant.answered} إجابة مستشهدة`}
            />
          </div>

          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-3">
            <Kpi
              ar={ar}
              label="Time to acknowledge"
              labelAr="وقت الاستلام"
              value={
                data.requests.timeToAcknowledge.median === null
                  ? "—"
                  : `${data.requests.timeToAcknowledge.median}h`
              }
              caption={`median · ${data.requests.timeToAcknowledge.sampleSize} request(s)${
                data.requests.timeToAcknowledge.max !== null
                  ? ` · slowest ${data.requests.timeToAcknowledge.max}h`
                  : ""
              }`}
              captionAr={`وسيط · ${data.requests.timeToAcknowledge.sampleSize} طلب`}
              tone="var(--brand-400)"
            />
            <Kpi
              ar={ar}
              label="Time to resolve"
              labelAr="وقت الحل"
              value={
                data.requests.timeToResolve.median === null
                  ? "—"
                  : `${data.requests.timeToResolve.median}h`
              }
              caption={`median · ${data.requests.timeToResolve.sampleSize} request(s)${
                data.requests.timeToResolve.max !== null
                  ? ` · slowest ${data.requests.timeToResolve.max}h`
                  : ""
              }`}
              captionAr={`وسيط · ${data.requests.timeToResolve.sampleSize} طلب`}
              tone="var(--status-steady)"
            />
            <Kpi
              ar={ar}
              label="Never acknowledged"
              labelAr="لم تُستلم أبداً"
              value={String(data.requests.unacknowledged)}
              caption="submitted, still unowned"
              captionAr="مُرسلة ولم يستلمها أحد"
              tone={data.requests.unacknowledged > 0 ? "var(--status-friction)" : undefined}
            />
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <SectionCard ar={ar} title="Dependency pressure" titleAr="ضغط التبعيات" Icon={Gauge}>
              {data.dependencies.length === 0 ? (
                <p className="text-[11px]" style={{ color: "var(--text-mid)" }}>
                  {ar ? "لا خطوات مفتوحة في هذا النطاق." : "No open steps in this scope."}
                </p>
              ) : (
                <div className="oc-table overflow-x-auto">
                  <table className="w-full text-[11px]">
                    <thead>
                      <tr style={{ color: "var(--text-lo)" }} className="text-start">
                        <th className="pb-1.5 text-start font-medium">
                          {ar ? "المجموعة" : "Owner group"}
                        </th>
                        <th className="pb-1.5 text-end font-medium">{ar ? "مفتوحة" : "Open"}</th>
                        <th className="pb-1.5 text-end font-medium">
                          {ar ? "مخترقة" : "Breached"}
                        </th>
                        <th className="pb-1.5 text-end font-medium">
                          {ar ? "الوسيط (س)" : "Median h"}
                        </th>
                        <th className="pb-1.5 text-end font-medium">{ar ? "موظفون" : "People"}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.dependencies.map((d) => (
                        <tr
                          key={d.ownerGroup}
                          style={{ borderTop: "1px solid var(--border-soft)" }}
                        >
                          <td className="py-1.5" style={{ color: "var(--text-hi)" }}>
                            {d.ownerGroup}
                          </td>
                          <td
                            className="py-1.5 text-end tabular"
                            style={{ color: "var(--text-mid)" }}
                          >
                            {d.openSteps}
                          </td>
                          <td
                            className="py-1.5 text-end tabular"
                            style={{
                              color:
                                d.breachedSteps > 0 ? "var(--status-friction)" : "var(--text-mid)",
                            }}
                          >
                            {d.breachedSteps}
                          </td>
                          <td
                            className="py-1.5 text-end tabular"
                            style={{ color: "var(--text-mid)" }}
                          >
                            {d.medianWorkingHoursOpen ?? "—"}
                          </td>
                          <td
                            className="py-1.5 text-end tabular"
                            style={{ color: "var(--text-mid)" }}
                          >
                            {d.suppressed ? (
                              <span title={ar ? "أقل من 5 أشخاص" : "fewer than 5 people"}>
                                &lt;5
                              </span>
                            ) : (
                              d.employeesAffected
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </SectionCard>

            <SectionCard ar={ar} title="Service workload" titleAr="عبء الخدمة" Icon={Users}>
              <div className="space-y-1.5">
                {data.serviceWorkload.map((s) => (
                  <div
                    key={s.ownerGroup}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-md px-2 py-1.5 text-[11px]"
                    style={{ background: "var(--surface-0)" }}
                  >
                    <span className="font-medium" style={{ color: "var(--text-hi)" }}>
                      {s.ownerGroup}
                    </span>
                    <span style={{ color: "var(--text-lo)" }}>
                      {s.primary ?? "—"} / {s.backup ?? "—"}
                    </span>
                    <span className="flex gap-2 tabular" style={{ color: "var(--text-mid)" }}>
                      <span>
                        {s.open} {ar ? "مفتوح" : "open"}
                      </span>
                      <span style={{ color: s.breached ? "var(--status-friction)" : undefined }}>
                        {s.breached} {ar ? "مخترق" : "breached"}
                      </span>
                      <span>
                        {s.pendingAcknowledgement} {ar ? "غير مُستلَم" : "unacked"}
                      </span>
                    </span>
                  </div>
                ))}
              </div>
            </SectionCard>

            <SectionCard
              ar={ar}
              title="Assistant by intent"
              titleAr="المساعد حسب النية"
              Icon={MessageSquareQuote}
            >
              <div className="space-y-1.5">
                {data.assistant.byIntent.map((row) => {
                  const share = row.count === 0 ? 0 : Math.round((row.abstained / row.count) * 100);
                  return (
                    <div key={row.intent} className="text-[11px]">
                      <div className="flex items-center justify-between gap-2">
                        <span style={{ color: "var(--text-hi)" }}>
                          {row.intent.replace(/_/g, " ")}
                        </span>
                        <span className="tabular" style={{ color: "var(--text-lo)" }}>
                          {row.count} · {row.abstained} {ar ? "امتناع" : "abstained"}
                        </span>
                      </div>
                      <div
                        className="mt-0.5 h-1 overflow-hidden rounded-full"
                        style={{ background: "var(--surface-2)" }}
                      >
                        <div
                          className="h-full rounded-full"
                          style={{ width: `${share}%`, background: "var(--status-watch)" }}
                        />
                      </div>
                    </div>
                  );
                })}
                {data.assistant.byIntent.length === 0 && (
                  <p className="text-[11px]" style={{ color: "var(--text-mid)" }}>
                    {ar ? "لا إجابات مسجلة." : "No logged answers."}
                  </p>
                )}
              </div>
            </SectionCard>

            <SectionCard
              ar={ar}
              title="Completion by journey"
              titleAr="الاكتمال حسب الرحلة"
              Icon={Gauge}
            >
              <div className="space-y-2">
                {data.journey.byJourneyType.map((j) => (
                  <div key={j.journeyType} className="text-[11px]">
                    <div className="flex items-center justify-between">
                      <span style={{ color: "var(--text-hi)" }}>{j.journeyType}</span>
                      <span className="tabular" style={{ color: "var(--text-lo)" }}>
                        {pct(j.completionRate)} · {j.employees} {ar ? "موظف" : "people"}
                      </span>
                    </div>
                    <div
                      className="mt-0.5 h-1.5 overflow-hidden rounded-full"
                      style={{ background: "var(--surface-2)" }}
                    >
                      <div
                        className="h-full rounded-full"
                        style={{
                          width: `${j.completionRate ?? 0}%`,
                          background: "var(--brand-500)",
                        }}
                      />
                    </div>
                  </div>
                ))}
              </div>
              <div
                className="mt-3 flex flex-wrap gap-2 text-[11px]"
                style={{ color: "var(--text-mid)" }}
              >
                <span>
                  {data.journey.openSteps} {ar ? "خطوة مفتوحة" : "open steps"}
                </span>
                <span style={{ color: "var(--status-friction)" }}>
                  {data.journey.breachedSteps} {ar ? "مخترقة" : "breached"}
                </span>
                <span style={{ color: "var(--status-blocked)" }}>
                  {data.journey.hardBreachedSteps} {ar ? "اختراق صارم" : "hard"}
                </span>
              </div>
            </SectionCard>
          </div>

          <section
            className="rounded-[14px] p-4"
            style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
          >
            <h2
              className="flex items-center gap-2 text-[13px] font-semibold"
              style={{ color: "var(--text-hi)" }}
            >
              <Clock
                className="h-3.5 w-3.5"
                strokeWidth={1.75}
                style={{ color: "var(--status-watch)" }}
              />
              {ar ? "غير مقيس، والسبب" : "Not measured, and why"}
            </h2>
            <ul className="mt-2 space-y-1.5">
              {data.notMeasured.map((n) => (
                <li key={n.metric} className="text-[11px]" style={{ color: "var(--text-mid)" }}>
                  <span className="font-semibold" style={{ color: "var(--text-hi)" }}>
                    {n.metric}:
                  </span>{" "}
                  {n.reason}
                </li>
              ))}
            </ul>
            <div className="mt-3 space-y-1 text-[10px]" style={{ color: "var(--text-lo)" }}>
              {data.notes.map((n) => (
                <p key={n}>{n}</p>
              ))}
            </div>
          </section>
        </>
      )}

      {loading && (
        <span className="sr-only">
          <Loader2 className="animate-spin" />
        </span>
      )}
    </div>
  );
}
