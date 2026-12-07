"use client";

/**
 * Policy administration (flagship directive §5/§8C).
 *
 * The registry API already enforces the lifecycle, effective window,
 * bilingual pairing and four-eyes; this panel is the operator's surface for
 * it: inspect the corpus, see which chunks are citable now, version a seeded
 * chunk into a draft, walk it through review → approval → publication or
 * retirement, and test that retrieval actually finds it.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  Check,
  ChevronDown,
  FilePlus2,
  FileText,
  FlaskConical,
  Languages,
  Loader2,
  Lock,
  RefreshCw,
  Search,
  ShieldCheck,
  X,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import type { PolicyChunk } from "@/lib/data/pack";
import type { PolicyStatus, RegisteredPolicy } from "@/lib/ops/policies";

interface ApiEnvelope<T> {
  ok: boolean;
  data: T | null;
  error: { code: string; message: string; hint?: string } | null;
}

interface PolicyPayload {
  policies: RegisteredPolicy[];
  retrievableNow: number;
  asOf: string;
}

interface SearchHit {
  chunkId: string;
  title: string;
  section: string;
  score: number;
}

interface RetrievalTest {
  loading: boolean;
  query: string;
  hits: SearchHit[];
  includesSelf: boolean;
  error?: string;
}

const STATUS_META: Record<PolicyStatus, { label: string; labelAr: string; color: string }> = {
  draft: { label: "draft", labelAr: "مسودة", color: "var(--text-mid)" },
  in_review: { label: "in review", labelAr: "قيد المراجعة", color: "var(--status-watch)" },
  approved: { label: "approved", labelAr: "معتمد", color: "var(--brand-400)" },
  published: { label: "published", labelAr: "منشور", color: "var(--status-steady)" },
  rejected: { label: "rejected", labelAr: "مرفوض", color: "var(--status-friction)" },
  retired: { label: "retired", labelAr: "مسحوب", color: "var(--text-lo)" },
};

function day(iso: string): string {
  return iso.slice(0, 10);
}

function windowState(chunk: PolicyChunk, asOf: string): "in_force" | "future" | "expired" {
  const today = day(asOf);
  if (day(chunk.effectiveDate) > today) return "future";
  if (day(chunk.reviewDate) < today) return "expired";
  return "in_force";
}

const WINDOW_META = {
  in_force: { label: "in force", labelAr: "سارية", color: "var(--status-steady)" },
  future: { label: "not yet effective", labelAr: "لم تسرِ بعد", color: "var(--status-watch)" },
  expired: { label: "expired", labelAr: "منتهية", color: "var(--status-friction)" },
} as const;

interface DraftForm {
  sourceId: string | null;
  id: string;
  docSlug: string;
  title: string;
  titleAr: string;
  section: string;
  lang: "en" | "ar";
  effectiveDate: string;
  reviewDate: string;
  pairId: string;
  ownerId: string;
  text: string;
}

const EMPTY_FORM: DraftForm = {
  sourceId: null,
  id: "",
  docSlug: "",
  title: "",
  titleAr: "",
  section: "",
  lang: "en",
  effectiveDate: "",
  reviewDate: "",
  pairId: "",
  ownerId: "",
  text: "",
};

export function PolicyAdministrationPanel() {
  const locale = useAppStore((s) => s.locale);
  const ar = locale === "ar";
  const [data, setData] = useState<PolicyPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<PolicyStatus | "all">("all");
  const [lang, setLang] = useState<"all" | "en" | "ar">("all");
  const [doc, setDoc] = useState("all");
  const [expanded, setExpanded] = useState<string | null>(null);
  const [form, setForm] = useState<DraftForm | null>(null);
  const [retrieval, setRetrieval] = useState<Record<string, RetrievalTest>>({});

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/admin/policies", { credentials: "same-origin" });
      const body = (await res.json()) as ApiEnvelope<PolicyPayload>;
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? `Request failed (${res.status})`);
      }
      setData(body.data);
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
    async (id: string, action: string, reason?: string) => {
      setBusy(`${id}:${action}`);
      setActionError(null);
      try {
        const res = await fetch(`/api/v1/admin/policies/${encodeURIComponent(id)}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, reason }),
        });
        const body = (await res.json()) as ApiEnvelope<RegisteredPolicy>;
        if (!res.ok || !body.ok)
          throw new Error(body.error?.message ?? `Request failed (${res.status})`);
        await load();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  const createDraft = useCallback(async () => {
    if (!form) return;
    setBusy("create");
    setActionError(null);
    try {
      const chunk: PolicyChunk = {
        id: form.id.trim(),
        docSlug: form.docSlug.trim(),
        title: form.title.trim(),
        titleAr: form.titleAr.trim() || form.title.trim(),
        section: form.section.trim(),
        effectiveDate: form.effectiveDate,
        reviewDate: form.reviewDate,
        lang: form.lang,
        text: form.text.trim(),
        pairId: form.pairId.trim(),
      };
      const res = await fetch("/api/v1/admin/policies", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ chunk, ownerId: form.ownerId.trim() }),
      });
      const body = (await res.json()) as ApiEnvelope<RegisteredPolicy>;
      if (!res.ok || !body.ok)
        throw new Error(body.error?.message ?? `Request failed (${res.status})`);
      setForm(null);
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [form, load]);

  const testRetrieval = useCallback(async (policy: RegisteredPolicy) => {
    const id = policy.chunk.id;
    const q = `${policy.chunk.section} ${policy.chunk.title}`.trim().slice(0, 80);
    setRetrieval((prev) => ({
      ...prev,
      [id]: { loading: true, query: q, hits: [], includesSelf: false },
    }));
    try {
      const params = new URLSearchParams({ q, doc: policy.chunk.docSlug });
      const res = await fetch(`/api/v1/policies/search?${params.toString()}`, {
        credentials: "same-origin",
      });
      const body = (await res.json()) as ApiEnvelope<{ results?: SearchHit[]; hits?: SearchHit[] }>;
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? `Request failed (${res.status})`);
      }
      const hits = body.data.results ?? body.data.hits ?? [];
      setRetrieval((prev) => ({
        ...prev,
        [id]: {
          loading: false,
          query: q,
          hits: hits.slice(0, 4),
          includesSelf: hits.some((h) => h.chunkId === id),
        },
      }));
    } catch (err) {
      setRetrieval((prev) => ({
        ...prev,
        [id]: {
          loading: false,
          query: q,
          hits: [],
          includesSelf: false,
          error: err instanceof Error ? err.message : String(err),
        },
      }));
    }
  }, []);

  const policies = data?.policies ?? [];
  const docs = useMemo(() => [...new Set(policies.map((p) => p.chunk.docSlug))].sort(), [policies]);
  const filtered = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return policies.filter((p) => {
      if (status !== "all" && p.status !== status) return false;
      if (lang !== "all" && p.chunk.lang !== lang) return false;
      if (doc !== "all" && p.chunk.docSlug !== doc) return false;
      if (!needle) return true;
      const hay =
        `${p.chunk.id} ${p.chunk.title} ${p.chunk.titleAr} ${p.chunk.section} ${p.chunk.docSlug} ${p.chunk.text}`.toLowerCase();
      return hay.includes(needle);
    });
  }, [policies, status, lang, doc, query]);

  const stats = useMemo(() => {
    const asOf = data?.asOf ?? new Date().toISOString();
    const inForce = policies.filter(
      (p) => p.status === "published" && windowState(p.chunk, asOf) === "in_force",
    ).length;
    const expired = policies.filter((p) => windowState(p.chunk, asOf) === "expired").length;
    const future = policies.filter((p) => windowState(p.chunk, asOf) === "future").length;
    const inReview = policies.filter(
      (p) => p.status === "in_review" || p.status === "approved" || p.status === "draft",
    ).length;
    return { total: policies.length, inForce, expired, future, inReview };
  }, [policies, data?.asOf]);

  const startVersion = useCallback(
    (policy: RegisteredPolicy) => {
      const base = policy.chunk;
      const taken = new Set(policies.map((p) => p.chunk.id));
      let n = 2;
      while (taken.has(`${base.id}-v${n}`)) n += 1;
      setForm({
        sourceId: base.id,
        id: `${base.id}-v${n}`,
        docSlug: base.docSlug,
        title: base.title,
        titleAr: base.titleAr,
        section: base.section,
        lang: base.lang,
        effectiveDate: base.effectiveDate,
        reviewDate: base.reviewDate,
        pairId: base.pairId,
        ownerId: base.docSlug,
        text: base.text,
      });
      setExpanded(base.id);
    },
    [policies],
  );

  const card = { background: "var(--surface-1)", border: "1px solid var(--border)" } as const;
  const fieldStyle = {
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
            <BookOpen
              className="h-5 w-5"
              strokeWidth={1.75}
              style={{ color: "var(--brand-400)" }}
            />
            {ar ? "إدارة السياسات" : "Policy administration"}
          </h1>
          <p className="mt-1 max-w-[76ch] text-[12px]" style={{ color: "var(--text-mid)" }}>
            {ar
              ? "دورة حياة كاملة: مسودة ← مراجعة ← اعتماد ← نشر ← سحب. لا تُستشهد وثيقة غير معتمدة أو خارج نافذة سريانها، والاعتماد بأربع أعين."
              : "Full lifecycle: draft → review → approval → publication → retirement. An unapproved or out-of-window document is never cited, and approval is four-eyes."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {form && (
            <button
              type="button"
              onClick={() => setForm(null)}
              className="ast-focus inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium"
              style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
            >
              <X className="h-3.5 w-3.5" strokeWidth={1.75} />
              {ar ? "إلغاء" : "Cancel"}
            </button>
          )}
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
        </div>
      </header>

      {actionError && (
        <div
          role="alert"
          className="flex items-start gap-2 rounded-[10px] p-3 text-[11px]"
          style={{
            background: "var(--surface-1)",
            border: "1px solid var(--status-friction)",
            color: "var(--text-mid)",
          }}
        >
          <AlertTriangle
            className="mt-0.5 h-3.5 w-3.5 shrink-0"
            strokeWidth={1.75}
            style={{ color: "var(--status-friction)" }}
          />
          <span className="flex-1">{actionError}</span>
          <button
            type="button"
            onClick={() => setActionError(null)}
            aria-label="Dismiss"
            className="ast-focus"
          >
            <X className="h-3.5 w-3.5" strokeWidth={2} />
          </button>
        </div>
      )}

      {form && (
        <section className="rounded-[14px] p-4" style={card}>
          <h2
            className="flex items-center gap-2 text-[13px] font-semibold"
            style={{ color: "var(--text-hi)" }}
          >
            <FilePlus2
              className="h-3.5 w-3.5"
              strokeWidth={1.75}
              style={{ color: "var(--brand-400)" }}
            />
            {form.sourceId
              ? ar
                ? `إصدار جديد من ${form.sourceId}`
                : `New version of ${form.sourceId}`
              : ar
                ? "تسجيل وثيقة جديدة"
                : "Register a new document"}
          </h2>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            {(
              [
                ["id", ar ? "المعرّف" : "Chunk id"],
                ["docSlug", ar ? "الوثيقة" : "Document slug"],
                ["section", ar ? "القسم" : "Section"],
                ["pairId", ar ? "معرّف الاقتران" : "Pair id"],
                ["ownerId", ar ? "المالك المسؤول" : "Accountable owner"],
                ["title", ar ? "العنوان (EN)" : "Title (EN)"],
                ["titleAr", ar ? "العنوان (AR)" : "Title (AR)"],
              ] as const
            ).map(([key, label]) => (
              <label
                key={key}
                className="flex flex-col gap-1 text-[10px] uppercase tracking-wide"
                style={{ color: "var(--text-lo)" }}
              >
                {label}
                <input
                  value={form[key]}
                  onChange={(e) => setForm({ ...form, [key]: e.target.value })}
                  className="ast-focus h-8 rounded-md px-2 text-[11px] normal-case tracking-normal"
                  style={fieldStyle}
                />
              </label>
            ))}
            <label
              className="flex flex-col gap-1 text-[10px] uppercase tracking-wide"
              style={{ color: "var(--text-lo)" }}
            >
              {ar ? "اللغة" : "Language"}
              <select
                value={form.lang}
                onChange={(e) => setForm({ ...form, lang: e.target.value as "en" | "ar" })}
                className="ast-focus h-8 rounded-md px-2 text-[11px] normal-case tracking-normal"
                style={fieldStyle}
              >
                <option value="en">EN</option>
                <option value="ar">AR</option>
              </select>
            </label>
            <label
              className="flex flex-col gap-1 text-[10px] uppercase tracking-wide"
              style={{ color: "var(--text-lo)" }}
            >
              {ar ? "ساري من" : "Effective"}
              <input
                type="date"
                value={form.effectiveDate}
                onChange={(e) => setForm({ ...form, effectiveDate: e.target.value })}
                className="ast-focus h-8 rounded-md px-2 text-[11px] normal-case tracking-normal tabular"
                style={{ ...fieldStyle, colorScheme: "dark" }}
              />
            </label>
            <label
              className="flex flex-col gap-1 text-[10px] uppercase tracking-wide"
              style={{ color: "var(--text-lo)" }}
            >
              {ar ? "مراجعة قبل" : "Review by"}
              <input
                type="date"
                value={form.reviewDate}
                onChange={(e) => setForm({ ...form, reviewDate: e.target.value })}
                className="ast-focus h-8 rounded-md px-2 text-[11px] normal-case tracking-normal tabular"
                style={{ ...fieldStyle, colorScheme: "dark" }}
              />
            </label>
          </div>
          <label
            className="mt-2 flex flex-col gap-1 text-[10px] uppercase tracking-wide"
            style={{ color: "var(--text-lo)" }}
          >
            {ar ? "النص" : "Text"}
            <textarea
              value={form.text}
              onChange={(e) => setForm({ ...form, text: e.target.value })}
              rows={5}
              className="ast-focus rounded-md p-2 text-[11px] normal-case tracking-normal"
              style={fieldStyle}
            />
          </label>
          <div className="mt-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => void createDraft()}
              disabled={busy !== null}
              className="ast-focus inline-flex h-9 items-center gap-1.5 rounded-full px-4 text-[12px] font-semibold disabled:opacity-50"
              style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
            >
              {busy === "create" ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Check className="h-3.5 w-3.5" strokeWidth={2} />
              )}
              {ar ? "تسجيل المسودة" : "Register draft"}
            </button>
            <span className="text-[10px]" style={{ color: "var(--text-lo)" }}>
              {ar ? "النشر يتطلب شخصاً ثانياً." : "Publishing needs a second human."}
            </span>
          </div>
        </section>
      )}

      <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {[
          { label: ar ? "القطع" : "Chunks", value: stats.total, color: "var(--text-hi)" },
          {
            label: ar ? "قابلة للاستشهاد الآن" : "Citable now",
            value: stats.inForce,
            color: "var(--status-steady)",
          },
          {
            label: ar ? "في الدورة" : "In lifecycle",
            value: stats.inReview,
            color: "var(--brand-400)",
          },
          {
            label: ar ? "منتهية" : "Expired",
            value: stats.expired,
            color: stats.expired ? "var(--status-friction)" : "var(--text-mid)",
          },
          {
            label: ar ? "لم تسرِ بعد" : "Future-dated",
            value: stats.future,
            color: stats.future ? "var(--status-watch)" : "var(--text-mid)",
          },
        ].map((s) => (
          <div key={s.label} className="rounded-[10px] p-2.5" style={card}>
            <div
              className="text-[10px] uppercase tracking-wide"
              style={{ color: "var(--text-lo)" }}
            >
              {s.label}
            </div>
            <div className="mt-0.5 text-[20px] font-semibold tabular" style={{ color: s.color }}>
              {s.value}
            </div>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-[12px] p-3" style={card}>
        <label className="relative min-w-[220px] flex-1">
          <span className="sr-only">{ar ? "ابحث" : "Search"}</span>
          <Search
            className="pointer-events-none absolute start-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
            strokeWidth={1.75}
            style={{ color: "var(--text-lo)" }}
          />
          <input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={
              ar ? "ابحث بالمعرّف أو العنوان أو النص…" : "Search id, title, section or text…"
            }
            className="ast-focus h-9 w-full rounded-full ps-9 pe-3 text-[12px]"
            style={fieldStyle}
          />
        </label>
        <select
          value={status}
          onChange={(e) => setStatus(e.target.value as PolicyStatus | "all")}
          aria-label={ar ? "الحالة" : "Status"}
          className="ast-focus h-9 rounded-full px-2 text-[12px]"
          style={fieldStyle}
        >
          <option value="all">{ar ? "كل الحالات" : "All statuses"}</option>
          {(Object.keys(STATUS_META) as PolicyStatus[]).map((s) => (
            <option key={s} value={s}>
              {ar ? STATUS_META[s].labelAr : STATUS_META[s].label}
            </option>
          ))}
        </select>
        <select
          value={lang}
          onChange={(e) => setLang(e.target.value as "all" | "en" | "ar")}
          aria-label={ar ? "اللغة" : "Language"}
          className="ast-focus h-9 rounded-full px-2 text-[12px]"
          style={fieldStyle}
        >
          <option value="all">{ar ? "كل اللغات" : "All languages"}</option>
          <option value="en">EN</option>
          <option value="ar">AR</option>
        </select>
        <select
          value={doc}
          onChange={(e) => setDoc(e.target.value)}
          aria-label={ar ? "الوثيقة" : "Document"}
          className="ast-focus h-9 rounded-full px-2 text-[12px]"
          style={fieldStyle}
        >
          <option value="all">{ar ? "كل الوثائق" : "All documents"}</option>
          {docs.map((d) => (
            <option key={d} value={d}>
              {d}
            </option>
          ))}
        </select>
        <span className="text-[11px] tabular" style={{ color: "var(--text-lo)" }}>
          {filtered.length}/{policies.length}
        </span>
      </div>

      {loading && (
        <div role="status" aria-label={ar ? "جارٍ التحميل" : "Loading"} className="space-y-2">
          {[0, 1, 2].map((i) => (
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

      {!loading && !error && data && (
        <>
          {filtered.length === 0 ? (
            <div
              className="rounded-[12px] p-10 text-center"
              style={{ border: "1px dashed var(--border)" }}
            >
              <FileText
                className="mx-auto h-6 w-6"
                strokeWidth={1.5}
                style={{ color: "var(--brand-400)" }}
              />
              <p className="mt-2 text-[13px]" style={{ color: "var(--text-hi)" }}>
                {ar ? "لا وثائق تطابق هذا البحث" : "No documents match this search"}
              </p>
            </div>
          ) : (
            <ul className="space-y-1.5">
              {filtered.map((p) => {
                const isOpen = expanded === p.chunk.id;
                const meta = STATUS_META[p.status];
                const window = windowState(p.chunk, data.asOf);
                const wmeta = WINDOW_META[window];
                const sibling = policies.find(
                  (x) => x.chunk.pairId === p.chunk.pairId && x.chunk.lang !== p.chunk.lang,
                );
                const registered = p.authorId !== "corpus-seed";
                const test = retrieval[p.chunk.id];
                return (
                  <li key={p.chunk.id} className="rounded-[12px] overflow-hidden" style={card}>
                    <button
                      type="button"
                      onClick={() => setExpanded(isOpen ? null : p.chunk.id)}
                      aria-expanded={isOpen}
                      className="ast-focus flex w-full items-start gap-3 p-3 text-start"
                    >
                      <span
                        className="mt-0.5 shrink-0"
                        style={{
                          color: p.chunk.lang === "ar" ? "var(--accent-500)" : "var(--brand-400)",
                        }}
                        aria-hidden="true"
                      >
                        {p.chunk.lang === "ar" ? (
                          <Languages className="h-4 w-4" strokeWidth={1.75} />
                        ) : (
                          <FileText className="h-4 w-4" strokeWidth={1.75} />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span
                            className="text-[12px] font-semibold"
                            style={{ color: "var(--text-hi)" }}
                          >
                            {p.chunk.title}
                          </span>
                          <span
                            className="rounded-full px-1.5 py-0.5 text-[9px] font-medium"
                            style={{
                              color: meta.color,
                              background: `color-mix(in srgb, ${meta.color} 12%, transparent)`,
                              border: `1px solid color-mix(in srgb, ${meta.color} 30%, transparent)`,
                            }}
                          >
                            {ar ? meta.labelAr : meta.label}
                          </span>
                          <span
                            className="rounded-full px-1.5 py-0.5 text-[9px] font-medium"
                            style={{
                              color: wmeta.color,
                              background: `color-mix(in srgb, ${wmeta.color} 10%, transparent)`,
                            }}
                          >
                            {ar ? wmeta.labelAr : wmeta.label}
                          </span>
                          {!sibling && (
                            <span
                              className="rounded-full px-1.5 py-0.5 text-[9px]"
                              style={{
                                color: "var(--status-watch)",
                                border:
                                  "1px solid color-mix(in srgb, var(--status-watch) 30%, transparent)",
                              }}
                            >
                              {ar ? "بلا نظير" : "unpaired"}
                            </span>
                          )}
                        </span>
                        <span
                          className="mt-0.5 flex flex-wrap gap-x-3 gap-y-0.5 text-[10px]"
                          style={{ color: "var(--text-lo)" }}
                        >
                          <span className="font-mono">{p.chunk.id}</span>
                          <span>
                            {p.chunk.docSlug} · {p.chunk.section}
                          </span>
                          <span className="tabular">
                            {day(p.chunk.effectiveDate)} → {day(p.chunk.reviewDate)}
                          </span>
                          <span>{p.chunk.lang.toUpperCase()}</span>
                          <span>
                            {ar ? "المالك" : "owner"}: {p.ownerId}
                          </span>
                        </span>
                      </span>
                      <ChevronDown
                        className={`mt-1 h-4 w-4 shrink-0 transition-transform ${isOpen ? "rotate-180" : ""}`}
                        strokeWidth={1.75}
                        style={{ color: "var(--text-lo)" }}
                      />
                    </button>

                    {isOpen && (
                      <div
                        className="border-t p-3 text-[11px]"
                        style={{ borderColor: "var(--border-soft)", color: "var(--text-mid)" }}
                      >
                        <p className="whitespace-pre-wrap" style={{ color: "var(--text-mid)" }}>
                          {p.chunk.text}
                        </p>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <span
                            className="inline-flex items-center gap-1"
                            style={{
                              color: sibling ? "var(--status-steady)" : "var(--status-watch)",
                            }}
                          >
                            <Languages className="h-3 w-3" strokeWidth={1.75} />
                            {sibling
                              ? `${ar ? "النظير" : "pair"}: ${sibling.chunk.lang.toUpperCase()} · ${ar ? STATUS_META[sibling.status].labelAr : STATUS_META[sibling.status].label}`
                              : ar
                                ? "لا نظير مترجم"
                                : "no translation sibling"}
                          </span>
                          <span style={{ color: "var(--text-lo)" }}>
                            {ar ? "المؤلف" : "author"}: {p.authorId}
                            {p.approverId
                              ? ` · ${ar ? "المعتمد" : "approver"}: ${p.approverId}`
                              : ""}
                          </span>
                        </div>

                        {p.history.length > 0 && (
                          <ol
                            className="mt-2 space-y-0.5 border-s-2 ps-2"
                            style={{ borderColor: "var(--border)" }}
                          >
                            {p.history.map((h, i) => (
                              <li key={`${h.at}-${i}`}>
                                <span className="tabular" style={{ color: "var(--text-lo)" }}>
                                  {new Date(h.at).toLocaleString()}
                                </span>{" "}
                                <span style={{ color: "var(--text-hi)" }}>{h.actor}</span>{" "}
                                {h.action} · {h.detail}
                              </li>
                            ))}
                          </ol>
                        )}

                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                          {registered ? (
                            <>
                              {p.status === "draft" && (
                                <ActionButton
                                  busy={busy === `${p.chunk.id}:submit`}
                                  onClick={() => void act(p.chunk.id, "submit")}
                                  label={ar ? "إرسال للمراجعة" : "Submit for review"}
                                />
                              )}
                              {p.status === "in_review" && (
                                <>
                                  <ActionButton
                                    busy={busy === `${p.chunk.id}:approve`}
                                    onClick={() => void act(p.chunk.id, "approve")}
                                    label={ar ? "اعتماد" : "Approve"}
                                    tone="var(--brand-400)"
                                  />
                                  <ActionButton
                                    busy={busy === `${p.chunk.id}:reject`}
                                    onClick={() =>
                                      void act(
                                        p.chunk.id,
                                        "reject",
                                        ar
                                          ? "مرفوض من مركز العمليات"
                                          : "rejected from Operations workspace",
                                      )
                                    }
                                    label={ar ? "رفض" : "Reject"}
                                    tone="var(--status-friction)"
                                  />
                                </>
                              )}
                              {p.status === "approved" && (
                                <ActionButton
                                  busy={busy === `${p.chunk.id}:publish`}
                                  onClick={() => void act(p.chunk.id, "publish")}
                                  label={ar ? "نشر" : "Publish"}
                                  solid
                                />
                              )}
                              {p.status === "published" && (
                                <ActionButton
                                  busy={busy === `${p.chunk.id}:retire`}
                                  onClick={() =>
                                    void act(
                                      p.chunk.id,
                                      "retire",
                                      ar ? "انتهت صلاحيتها" : "review date reached",
                                    )
                                  }
                                  label={ar ? "سحب" : "Retire"}
                                  tone="var(--status-watch)"
                                />
                              )}
                            </>
                          ) : (
                            <span
                              className="inline-flex items-center gap-1"
                              style={{ color: "var(--text-lo)" }}
                            >
                              <Lock className="h-3 w-3" strokeWidth={1.75} />
                              {ar
                                ? "قطعة مشحونة من الحزمة — أنشئ إصداراً لإدارتها"
                                : "Seeded pack chunk — version it to administer it"}
                            </span>
                          )}
                          <button
                            type="button"
                            onClick={() => startVersion(p)}
                            className="ast-focus inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[10px] font-semibold"
                            style={{ border: "1px solid var(--border)", color: "var(--brand-400)" }}
                          >
                            <FilePlus2 className="h-3 w-3" strokeWidth={1.75} />
                            {ar ? "إصدار جديد" : "New version"}
                          </button>
                          <button
                            type="button"
                            onClick={() => void testRetrieval(p)}
                            disabled={test?.loading ?? false}
                            className="ast-focus inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                            style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
                          >
                            {test?.loading ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : (
                              <FlaskConical className="h-3 w-3" strokeWidth={1.75} />
                            )}
                            {ar ? "اختبر الاسترجاع" : "Test retrieval"}
                          </button>
                        </div>

                        {test && !test.loading && (
                          <div
                            className="mt-2 rounded-md p-2"
                            style={{ background: "var(--surface-0)" }}
                          >
                            <div className="flex flex-wrap items-center gap-2">
                              <span style={{ color: "var(--text-lo)" }}>
                                {ar ? "الاستعلام" : "query"}:{" "}
                                <span className="font-mono">{test.query}</span>
                              </span>
                              {test.error ? (
                                <span style={{ color: "var(--status-friction)" }}>
                                  {test.error}
                                </span>
                              ) : test.includesSelf ? (
                                <span
                                  className="inline-flex items-center gap-1"
                                  style={{ color: "var(--status-steady)" }}
                                >
                                  <Check className="h-3 w-3" strokeWidth={2} />
                                  {ar ? "هذه القطعة في النتائج" : "this chunk is in the results"}
                                </span>
                              ) : (
                                <span style={{ color: "var(--status-watch)" }}>
                                  {ar
                                    ? "هذه القطعة ليست في أعلى النتائج"
                                    : "this chunk is not in the top results"}
                                </span>
                              )}
                            </div>
                            {test.hits.length > 0 && (
                              <ul className="mt-1 space-y-0.5">
                                {test.hits.map((h) => (
                                  <li key={h.chunkId} className="flex gap-2">
                                    <span
                                      className="font-mono"
                                      style={{
                                        color:
                                          h.chunkId === p.chunk.id
                                            ? "var(--brand-400)"
                                            : "var(--text-lo)",
                                      }}
                                    >
                                      {h.chunkId}
                                    </span>
                                    <span className="truncate">{h.section}</span>
                                    <span className="ms-auto tabular">{h.score}</span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}

          <div className="flex items-start gap-2 text-[10px]" style={{ color: "var(--text-lo)" }}>
            <ShieldCheck className="mt-0.5 h-3 w-3 shrink-0" strokeWidth={1.75} />
            {ar
              ? `لقطة عند ${new Date(data.asOf).toISOString()} · ${data.retrievableNow} قطعة قابلة للاستشهاد الآن. النشر والاعتماد يتطلبان هويتين بشريتين مختلفتين.`
              : `Snapshot at ${new Date(data.asOf).toISOString()} · ${data.retrievableNow} chunks citable now. Publishing and approval require two different human identities.`}
          </div>
        </>
      )}
    </div>
  );
}

function ActionButton({
  label,
  onClick,
  busy,
  tone,
  solid,
}: {
  label: string;
  onClick: () => void;
  busy: boolean;
  tone?: string;
  solid?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={busy}
      className="ast-focus inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
      style={
        solid
          ? { background: "var(--accent-500)", color: "var(--surface-0)" }
          : { border: "1px solid var(--border)", color: tone ?? "var(--text-mid)" }
      }
    >
      {busy ? <Loader2 className="h-3 w-3 animate-spin" /> : null}
      {label}
    </button>
  );
}
