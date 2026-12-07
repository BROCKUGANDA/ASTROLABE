"use client";

/**
 * Event Centre (flagship directive §6) — one searchable history over the
 * audit chain, journey event log, request ledger, escalations, execution
 * queue and connector dead-letter list, plus a read-only replay preview.
 *
 * The visual language stays ASTROLABE's: calm navy surfaces, one teal
 * instrument accent, sand-gold only where the operator has a next move to
 * make, status colours for state. Every motion respects reduced motion.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import { AnimatePresence, motion, useReducedMotion } from "framer-motion";
import { format } from "date-fns";
import {
  Activity,
  AlertTriangle,
  ChevronDown,
  Clock,
  Database,
  FileText,
  GitBranch,
  Inbox,
  Loader2,
  Lock,
  Map,
  Plug,
  RefreshCw,
  RotateCcw,
  Search,
  Settings,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Users,
  Zap,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import type {
  EventCategory,
  EventCentrePage,
  EventCentreRow,
  ReplayDiff,
} from "@/lib/ops/event-centre";

interface ApiEnvelope<T> {
  ok: boolean;
  data: T | null;
  error: { code: string; message: string; hint?: string } | null;
}

interface CategoryMeta {
  label: string;
  labelAr: string;
  color: string;
  Icon: typeof Activity;
}

const CATEGORY_META: Record<EventCategory, CategoryMeta> = {
  journey: { label: "Journey", labelAr: "الرحلة", color: "var(--brand-400)", Icon: Map },
  request: { label: "Requests", labelAr: "الطلبات", color: "var(--brand-500)", Icon: Inbox },
  sla: { label: "SLA", labelAr: "اتفاقية الخدمة", color: "var(--status-watch)", Icon: Clock },
  ownership: {
    label: "Ownership",
    labelAr: "الملكية",
    color: "var(--accent-500)",
    Icon: UserCheck,
  },
  consent: { label: "Consent", labelAr: "الموافقة", color: "var(--status-steady)", Icon: Lock },
  policy: { label: "Policy", labelAr: "السياسات", color: "var(--brand-400)", Icon: FileText },
  escalation: {
    label: "Escalations",
    labelAr: "التصعيدات",
    color: "var(--status-friction)",
    Icon: AlertTriangle,
  },
  human: { label: "Human", labelAr: "بشري", color: "var(--text-mid)", Icon: Users },
  admin: { label: "Admin", labelAr: "إدارة", color: "var(--text-mid)", Icon: Settings },
  integration: {
    label: "Integrations",
    labelAr: "التكامل",
    color: "var(--status-info)",
    Icon: Plug,
  },
};

const CATEGORY_ORDER: EventCategory[] = [
  "journey",
  "request",
  "sla",
  "ownership",
  "consent",
  "policy",
  "escalation",
  "human",
  "admin",
  "integration",
];

const INTEGRITY_META: Record<
  EventCentreRow["integrity"],
  { label: string; labelAr: string; color: string }
> = {
  verified: { label: "verified", labelAr: "مُتحقَّق", color: "var(--status-steady)" },
  hash_recorded: { label: "hash recorded", labelAr: "تجزئة مسجلة", color: "var(--brand-400)" },
  quarantined: { label: "quarantined", labelAr: "محجوز", color: "var(--status-friction)" },
  unverified: { label: "unverified", labelAr: "غير مُتحقَّق", color: "var(--text-lo)" },
};

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", ...init });
  const body = (await res.json()) as ApiEnvelope<T>;
  if (!res.ok || !body.ok || body.data === null) {
    throw new Error(body.error?.message ?? `Request failed (${res.status})`);
  }
  return body.data;
}

function shortAt(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : format(d, "d MMM yyyy · HH:mm");
}

function Chip({
  children,
  color,
  mono,
}: {
  children: React.ReactNode;
  color: string;
  mono?: boolean;
}) {
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium ${mono ? "tabular font-mono" : ""}`}
      style={{
        color,
        background: `color-mix(in srgb, ${color} 12%, transparent)`,
        border: `1px solid color-mix(in srgb, ${color} 30%, transparent)`,
      }}
    >
      {children}
    </span>
  );
}

function EventRow({
  row,
  locale,
  expanded,
  onToggle,
}: {
  row: EventCentreRow;
  locale: "en" | "ar";
  expanded: boolean;
  onToggle: () => void;
}) {
  const ar = locale === "ar";
  const meta = CATEGORY_META[row.category];
  const Icon = meta.Icon;
  const integrity = INTEGRITY_META[row.integrity];
  return (
    <li
      className="rounded-[12px] overflow-hidden"
      style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={expanded}
        className="ast-focus w-full text-start p-3 flex items-start gap-3"
      >
        <span
          className="mt-0.5 inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full"
          style={{
            color: meta.color,
            background: `color-mix(in srgb, ${meta.color} 12%, transparent)`,
            border: `1px solid color-mix(in srgb, ${meta.color} 28%, transparent)`,
          }}
          aria-hidden="true"
        >
          <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-center gap-2 flex-wrap">
            <span className="text-[12px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {row.summary}
            </span>
            <Chip color={meta.color}>{ar ? meta.labelAr : meta.label}</Chip>
            <Chip color={integrity.color}>{ar ? integrity.labelAr : integrity.label}</Chip>
          </span>
          <span
            className="mt-1 flex items-center gap-x-3 gap-y-1 flex-wrap text-[11px]"
            style={{ color: "var(--text-lo)" }}
          >
            <span className="font-mono tabular">{row.id}</span>
            <span className="tabular">{shortAt(row.at)}</span>
            <span>
              {ar ? "الفاعل" : "actor"}: {row.actor}
              {row.actorRole !== "system" ? ` (${row.actorRole})` : ""}
            </span>
            <span>
              {ar ? "الموضوع" : "subject"}: {row.subject}
            </span>
            <span style={{ color: "var(--text-mid)" }}>{row.provenance}</span>
          </span>
        </span>
        <motion.span
          animate={{ rotate: expanded ? 180 : 0 }}
          transition={{ duration: 0.18 }}
          className="mt-1 shrink-0"
          aria-hidden="true"
        >
          <ChevronDown className="h-4 w-4" style={{ color: "var(--text-lo)" }} />
        </motion.span>
      </button>
      <AnimatePresence initial={false}>
        {expanded && (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: "auto", opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ duration: 0.2, ease: [0.2, 0.8, 0.2, 1] }}
            className="overflow-hidden"
          >
            <div
              className="px-3 pb-3 pt-0 text-[11px] grid gap-1.5 sm:grid-cols-2"
              style={{ color: "var(--text-mid)", borderTop: "1px solid var(--border-soft)" }}
            >
              <div className="sm:col-span-2 pt-2 grid gap-1.5 sm:grid-cols-2">
                <div>
                  <span style={{ color: "var(--text-lo)" }}>
                    {ar ? "معرّف الارتباط" : "Correlation"}:{" "}
                  </span>
                  <span className="font-mono">{row.correlationId ?? "—"}</span>
                </div>
                <div>
                  <span style={{ color: "var(--text-lo)" }}>
                    {ar ? "السبب المباشر" : "Causation"}:{" "}
                  </span>
                  <span className="font-mono">{row.causationId ?? "—"}</span>
                </div>
                <div>
                  <span style={{ color: "var(--text-lo)" }}>{ar ? "المصدر" : "Provenance"}: </span>
                  {row.provenance}
                </div>
                <div>
                  <span style={{ color: "var(--text-lo)" }}>{ar ? "السلامة" : "Integrity"}: </span>
                  {ar ? integrity.labelAr : integrity.label}
                </div>
                {row.detail && (
                  <div className="sm:col-span-2">
                    <span style={{ color: "var(--text-lo)" }}>{ar ? "التفاصيل" : "Detail"}: </span>
                    <span className="break-words">{row.detail}</span>
                  </div>
                )}
              </div>
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </li>
  );
}

function ReplayPanel({
  locale,
  employeeId,
  onEmployee,
}: {
  locale: "en" | "ar";
  employeeId: string;
  onEmployee: (id: string) => void;
}) {
  const ar = locale === "ar";
  const [employee, setEmployee] = useState(employeeId);
  const [asOf, setAsOf] = useState("");
  const [diff, setDiff] = useState<ReplayDiff | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const reduce = useReducedMotion();

  const run = useCallback(async () => {
    setBusy(true);
    setError(null);
    setDiff(null);
    try {
      const result = await fetchJson<ReplayDiff>("/api/v1/admin/event-centre", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          action: "replay",
          employeeId: employee,
          asOf: asOf ? new Date(asOf).toISOString() : undefined,
        }),
      });
      setDiff(result);
      onEmployee(employee);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  }, [employee, asOf, onEmployee]);

  const sides = diff
    ? [
        { key: "baseline", label: ar ? "الحالي" : "Baseline", side: diff.baseline },
        { key: "replayed", label: ar ? "بعد الإعادة" : "Replayed", side: diff.replayed },
      ]
    : [];

  return (
    <section
      className="rounded-[14px] p-4 sm:p-5"
      style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
      aria-label={ar ? "معاينة الإعادة" : "Replay preview"}
    >
      <h3
        className="text-[13px] font-semibold flex items-center gap-2"
        style={{ color: "var(--text-hi)" }}
      >
        <RotateCcw
          className="h-3.5 w-3.5"
          strokeWidth={1.75}
          style={{ color: "var(--brand-400)" }}
        />
        {ar ? "إعادة معاينة (قراءة فقط)" : "Replay preview (read-only)"}
      </h3>
      <p className="mt-1 text-[11px]" style={{ color: "var(--text-mid)" }}>
        {ar
          ? "يدمج أحداث الموصلات المقبولة في تقييم موظف واحد على نفس الساعة ويعرض الفرق. لا يكتب شيئاً ولا يشغّل أي أثر خارجي."
          : "Folds admitted connector events into one employee's assessment on the same clock and shows the diff. It writes nothing and runs no external side effect."}
      </p>
      <div className="mt-3 flex flex-wrap items-end gap-2">
        <label
          className="flex flex-col gap-1 text-[10px] uppercase tracking-wide"
          style={{ color: "var(--text-lo)" }}
        >
          {ar ? "الموظف" : "Employee"}
          <select
            value={employee}
            onChange={(e) => {
              setEmployee(e.target.value);
              setDiff(null);
            }}
            className="ast-focus h-9 rounded-md px-2 text-[12px] normal-case tracking-normal"
            style={{
              background: "var(--surface-2)",
              border: "1px solid var(--border)",
              color: "var(--text-hi)",
            }}
          >
            {["E-1042", "E-1043", "E-1044", "E-1045", "E-1046", "E-1047"].map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
        </label>
        <label
          className="flex flex-col gap-1 text-[10px] uppercase tracking-wide"
          style={{ color: "var(--text-lo)" }}
        >
          {ar ? "الساعة (اختياري)" : "Clock (optional)"}
          <input
            type="datetime-local"
            value={asOf}
            onChange={(e) => setAsOf(e.target.value)}
            className="ast-focus h-9 rounded-md px-2 text-[12px] normal-case tracking-normal tabular"
            style={{
              background: "var(--surface-2)",
              border: "1px solid var(--border)",
              color: "var(--text-hi)",
              colorScheme: "dark",
            }}
          />
        </label>
        <button
          type="button"
          onClick={() => void run()}
          disabled={busy}
          className="ast-focus inline-flex h-9 items-center gap-2 rounded-full px-4 text-[12px] font-semibold disabled:opacity-50"
          style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
        >
          {busy ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
          ) : (
            <Zap className="h-3.5 w-3.5" strokeWidth={1.75} />
          )}
          {ar ? "تشغيل الإعادة" : "Run replay"}
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 rounded-md p-2.5 text-[11px]"
          style={{ background: "var(--surface-2)", color: "var(--status-friction)" }}
        >
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
          <span>
            {ar ? "تعذّرت الإعادة" : "Replay failed"}: {error}
          </span>
        </div>
      )}

      <AnimatePresence>
        {diff && (
          <motion.div
            initial={reduce ? { opacity: 1 } : { opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.22 }}
            className="mt-3"
          >
            <div
              className="flex flex-wrap items-center gap-2 text-[11px]"
              style={{ color: "var(--text-lo)" }}
            >
              <span className="font-semibold" style={{ color: "var(--text-hi)" }}>
                {diff.employeeName}
              </span>
              <span className="tabular">{shortAt(diff.asOf)}</span>
              <Chip color="var(--brand-400)">
                {diff.appliedEventIds.length} {ar ? "حدث مطبَّق" : "events applied"}
              </Chip>
              {diff.excludedEventIds.length > 0 && (
                <Chip color="var(--status-watch)">
                  {diff.excludedEventIds.length} {ar ? "بعد الساعة" : "after clock"}
                </Chip>
              )}
              {diff.changed.band ||
              diff.changed.score ||
              diff.changed.stage ||
              diff.changed.nextStep ? (
                <Chip color="var(--accent-500)">{ar ? "هناك تغيير" : "changed"}</Chip>
              ) : (
                <Chip color="var(--status-steady)">{ar ? "لا تغيير" : "no change"}</Chip>
              )}
            </div>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {sides.map(({ key, label, side }) => (
                <div
                  key={key}
                  className="rounded-md p-2.5 text-[11px]"
                  style={{
                    background: "var(--surface-0)",
                    border: `1px solid ${key === "replayed" ? "color-mix(in srgb, var(--brand-500) 40%, transparent)" : "var(--border)"}`,
                  }}
                >
                  <div
                    className="text-[10px] font-semibold uppercase tracking-wide"
                    style={{ color: key === "replayed" ? "var(--brand-400)" : "var(--text-lo)" }}
                  >
                    {label}
                  </div>
                  <dl className="mt-1 grid grid-cols-2 gap-x-2 gap-y-0.5 tabular">
                    <dt style={{ color: "var(--text-lo)" }}>{ar ? "الحالة" : "Band"}</dt>
                    <dd style={{ color: "var(--text-hi)" }}>{side.band}</dd>
                    <dt style={{ color: "var(--text-lo)" }}>{ar ? "النقاط" : "Score"}</dt>
                    <dd style={{ color: "var(--text-hi)" }}>{side.score}</dd>
                    <dt style={{ color: "var(--text-lo)" }}>{ar ? "المرحلة" : "Stage"}</dt>
                    <dd style={{ color: "var(--text-hi)" }}>{side.stage}</dd>
                    <dt style={{ color: "var(--text-lo)" }}>{ar ? "الخطوة التالية" : "Next"}</dt>
                    <dd style={{ color: "var(--text-hi)" }}>
                      {side.nextStepKey ?? (ar ? "لا شيء" : "nothing")}
                    </dd>
                  </dl>
                </div>
              ))}
            </div>
            <p className="mt-2 text-[11px]" style={{ color: "var(--text-mid)" }}>
              {diff.note}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

export function EventCentre() {
  const locale = useAppStore((s) => s.locale);
  const ar = locale === "ar";
  const [rawQuery, setRawQuery] = useState("");
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<EventCategory | "all">("all");
  const [employeeId, setEmployeeId] = useState("");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [limit, setLimit] = useState(60);
  const [page, setPage] = useState<EventCentrePage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setQuery(rawQuery.trim()), 320);
    return () => clearTimeout(t);
  }, [rawQuery]);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (category !== "all") params.set("category", category);
      if (employeeId) params.set("employeeId", employeeId);
      if (query) params.set("q", query);
      if (from) params.set("from", new Date(from).toISOString());
      if (to) params.set("to", new Date(`${to}T23:59:59`).toISOString());
      params.set("limit", String(limit));
      const result = await fetchJson<EventCentrePage>(
        `/api/v1/admin/event-centre?${params.toString()}`,
      );
      setPage(result);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [category, employeeId, query, from, to, limit]);

  useEffect(() => {
    void load();
  }, [load]);

  const integrity = page?.integrity;
  const integrityTone = useMemo(() => {
    if (!integrity) return "var(--text-lo)";
    if (integrity.valid) return "var(--status-steady)";
    if (integrity.length === 0) return "var(--status-watch)";
    return "var(--status-friction)";
  }, [integrity]);

  return (
    <div className="space-y-4">
      <header className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1
            className="flex items-center gap-2 text-[22px] font-semibold tracking-tight"
            style={{ color: "var(--text-hi)" }}
          >
            <Activity
              className="h-5 w-5"
              strokeWidth={1.75}
              style={{ color: "var(--brand-400)" }}
            />
            {ar ? "مركز الأحداث" : "Event Centre"}
          </h1>
          <p className="mt-1 max-w-[70ch] text-[12px]" style={{ color: "var(--text-mid)" }}>
            {ar
              ? "سجل واحد قابل للبحث يجمع سلسلة التدقيق وأحداث الرحلة والطلبات والتصعيدات وقائمة التنفيذ والموصلات المعزولة."
              : "One searchable history joining the audit chain, journey events, requests, escalations, the execution queue and quarantined connector deliveries."}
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
        className="flex flex-wrap items-center gap-2 rounded-[12px] p-3"
        style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
      >
        <span
          className="inline-flex items-center gap-1.5 text-[11px] font-semibold"
          style={{ color: integrityTone }}
        >
          {page?.integrity.valid ? (
            <ShieldCheck className="h-3.5 w-3.5" strokeWidth={1.75} />
          ) : (
            <ShieldAlert className="h-3.5 w-3.5" strokeWidth={1.75} />
          )}
          {page?.integrity.valid
            ? ar
              ? "سلسلة التدقيق سليمة"
              : "Audit chain verified"
            : page?.integrity.length === 0
              ? ar
                ? "سلسلة التدقيق فارغة"
                : "Audit chain empty"
              : ar
                ? "سلسلة التدقيق مكسورة"
                : "Audit chain broken"}
          {page?.integrity.length ? ` · ${page.integrity.length}` : ""}
          {page?.integrity.brokenAt !== null && page?.integrity.brokenAt !== undefined
            ? ` · ${ar ? "عند" : "at"} #${page.integrity.brokenAt}`
            : ""}
        </span>
        <span className="text-[11px]" style={{ color: "var(--text-lo)" }}>
          {page?.integrity.reason ?? (ar ? "كل صف تم التحقق منه" : "every row re-hashed")}
        </span>
      </div>

      <div
        className="rounded-[12px] p-3 space-y-2.5"
        style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
      >
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative flex-1 min-w-[220px]">
            <span className="sr-only">{ar ? "ابحث في الأحداث" : "Search events"}</span>
            <Search
              className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
              strokeWidth={1.75}
              style={{ color: "var(--text-lo)" }}
            />
            <input
              value={rawQuery}
              onChange={(e) => setRawQuery(e.target.value)}
              placeholder={
                ar ? "ابحث بالمعرّف أو الفاعل أو الموضوع…" : "Search by id, actor, subject…"
              }
              className="ast-focus h-9 w-full rounded-full ps-9 pe-3 text-[12px]"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-hi)",
              }}
            />
          </label>
          <label
            className="flex items-center gap-1.5 text-[11px]"
            style={{ color: "var(--text-lo)" }}
          >
            {ar ? "الموظف" : "Employee"}
            <select
              value={employeeId}
              onChange={(e) => setEmployeeId(e.target.value)}
              className="ast-focus h-9 rounded-full px-2 text-[12px]"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-hi)",
              }}
            >
              <option value="">{ar ? "الكل" : "All"}</option>
              {["E-1042", "E-1043", "E-1044", "E-1045", "E-1046", "E-1047"].map((id) => (
                <option key={id} value={id}>
                  {id}
                </option>
              ))}
            </select>
          </label>
          <label
            className="flex items-center gap-1.5 text-[11px]"
            style={{ color: "var(--text-lo)" }}
          >
            {ar ? "من" : "From"}
            <input
              type="date"
              value={from}
              onChange={(e) => setFrom(e.target.value)}
              className="ast-focus h-9 rounded-full px-2 text-[12px] tabular"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-hi)",
                colorScheme: "dark",
              }}
            />
          </label>
          <label
            className="flex items-center gap-1.5 text-[11px]"
            style={{ color: "var(--text-lo)" }}
          >
            {ar ? "إلى" : "To"}
            <input
              type="date"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              className="ast-focus h-9 rounded-full px-2 text-[12px] tabular"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-hi)",
                colorScheme: "dark",
              }}
            />
          </label>
        </div>

        <div
          className="flex flex-wrap gap-1.5"
          role="group"
          aria-label={ar ? "تصفية النوع" : "Filter by type"}
        >
          <button
            type="button"
            onClick={() => setCategory("all")}
            aria-pressed={category === "all"}
            className="ast-focus inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-medium"
            style={{
              background: category === "all" ? "var(--brand-500)" : "var(--surface-2)",
              color: category === "all" ? "var(--surface-0)" : "var(--text-mid)",
              border: "1px solid var(--border)",
            }}
          >
            {ar ? "الكل" : "All"}
            <span className="tabular opacity-80">{page?.total ?? 0}</span>
          </button>
          {CATEGORY_ORDER.map((c) => {
            const meta = CATEGORY_META[c];
            const count = page?.counts[c] ?? 0;
            const active = category === c;
            return (
              <button
                key={c}
                type="button"
                onClick={() => setCategory(active ? "all" : c)}
                aria-pressed={active}
                className="ast-focus inline-flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[11px] font-medium"
                style={{
                  background: active
                    ? `color-mix(in srgb, ${meta.color} 18%, var(--surface-2))`
                    : "var(--surface-2)",
                  color: active ? meta.color : "var(--text-mid)",
                  border: `1px solid ${active ? `color-mix(in srgb, ${meta.color} 45%, transparent)` : "var(--border)"}`,
                }}
              >
                <meta.Icon className="h-3 w-3" strokeWidth={1.75} />
                {ar ? meta.labelAr : meta.label}
                <span className="tabular opacity-80">{count}</span>
              </button>
            );
          })}
        </div>
      </div>

      {loading && (
        <div role="status" aria-label={ar ? "جارٍ التحميل" : "Loading"} className="space-y-2">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-16 animate-pulse rounded-[12px]"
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
              {ar ? "تعذّر تحميل سجل الأحداث" : "Event stream unavailable"}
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

      {!loading && !error && page && (
        <>
          {page.rows.length === 0 ? (
            <div
              className="rounded-[12px] p-10 text-center"
              style={{ background: "var(--surface-1)", border: "1px dashed var(--border)" }}
            >
              <Database
                className="mx-auto h-6 w-6"
                strokeWidth={1.5}
                style={{ color: "var(--brand-400)" }}
              />
              <p className="mt-2 text-[13px] font-medium" style={{ color: "var(--text-hi)" }}>
                {ar ? "لا أحداث تطابق هذا البحث" : "No events match this search"}
              </p>
              <p className="mt-1 text-[11px]" style={{ color: "var(--text-mid)" }}>
                {ar
                  ? "جرّب نوعاً آخر أو امسح التاريخ. السجل لا يُخفي شيئاً عنك."
                  : "Try another type or clear the date range. Nothing is hidden from you here."}
              </p>
            </div>
          ) : (
            <ul className="space-y-2">
              {page.rows.map((row) => (
                <EventRow
                  key={`${row.provenance}-${row.id}`}
                  row={row}
                  locale={locale}
                  expanded={expanded === `${row.provenance}-${row.id}`}
                  onToggle={() =>
                    setExpanded(
                      expanded === `${row.provenance}-${row.id}`
                        ? null
                        : `${row.provenance}-${row.id}`,
                    )
                  }
                />
              ))}
            </ul>
          )}

          <div
            className="flex flex-wrap items-center justify-between gap-2 text-[11px]"
            style={{ color: "var(--text-lo)" }}
          >
            <span className="tabular">
              {ar
                ? `عرض ${page.rows.length} من ${page.matched} مطابق (${page.total} إجمالاً)`
                : `Showing ${page.rows.length} of ${page.matched} matched (${page.total} total)`}
            </span>
            {page.matched > page.rows.length && limit < 250 ? (
              <button
                type="button"
                onClick={() => setLimit((n) => Math.min(n + 60, 250))}
                className="ast-focus h-8 rounded-full px-3 text-[11px] font-semibold"
                style={{ border: "1px solid var(--border)", color: "var(--brand-400)" }}
              >
                {ar ? "تحميل المزيد" : "Load more"}
              </button>
            ) : (
              <span>{ar ? "نهاية السجل" : "End of stream"}</span>
            )}
          </div>

          <div
            className="flex items-start gap-2 rounded-[10px] p-2.5 text-[11px]"
            style={{ background: "var(--surface-1)", color: "var(--text-lo)" }}
          >
            <GitBranch className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
            {page.clockNote}
          </div>

          <ReplayPanel
            locale={locale}
            employeeId={employeeId || "E-1042"}
            onEmployee={setEmployeeId}
          />
        </>
      )}
    </div>
  );
}
