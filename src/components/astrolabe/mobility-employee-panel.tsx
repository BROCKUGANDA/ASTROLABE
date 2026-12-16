"use client";

/**
 * ASTROLABE — Employee mobility surface (directive §5).
 *
 * The employee's own view of a move: open a request, attach the documents that
 * are theirs, see eligibility, who owns each task, approval decisions and the
 * history. It holds no authority: submit/withdraw/attach are the only actions,
 * and the server scopes every read to this employee.
 *
 * `compact` renders the Today card (status + next action + owner); the full
 * panel renders in Requests.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  CheckCircle2,
  Clock,
  FileText,
  GitBranch,
  Plus,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import type { MobilityCase } from "@/lib/mobility/cases";
import {
  MOBILITY_STAGE_ORDER,
  mobilityShortDate,
  mobilityStageIndex,
  mobilityStatusLabel,
  mobilityStatusTone,
} from "@/lib/mobility/labels";
import { Chip, DueChip } from "@/components/astrolabe/mobility-chips";

interface CasePerson {
  id: string;
  name: string;
  role: string;
}

interface CasesPayload {
  cases: MobilityCase[];
  total: number;
  people?: Record<string, CasePerson>;
  /** Server clock for SLA countdowns (the demo clock is frozen). */
  asOf?: string;
}

function nextAction(
  c: MobilityCase,
  people: Record<string, CasePerson>,
  ar: boolean,
): { label: string; owner: string } {
  if (c.status === "draft" || c.status === "returned") {
    return { label: ar ? "قدّم ملفك" : "Submit your case", owner: ar ? "أنت" : "you" };
  }
  const missing = c.documents.find((d) => d.required && d.status === "missing");
  if (missing)
    return {
      label: ar ? `أرفق: ${missing.label}` : `Attach: ${missing.label}`,
      owner: ar ? "أنت" : "you",
    };
  const task =
    c.tasks.find((t) => t.status !== "done" && t.stage === c.status) ??
    c.tasks.find((t) => t.status !== "done");
  if (task) {
    return {
      label: task.label,
      owner: people[task.primaryOwnerId]?.name ?? task.primaryOwnerId,
    };
  }
  return {
    label: ar ? "بانتظار قرار الموارد البشرية" : "Waiting on the HR decision",
    owner: "HRBP",
  };
}

export function MobilityEmployeePanel({
  employeeId,
  compact = false,
}: {
  employeeId: string;
  compact?: boolean;
}) {
  const locale = useAppStore((s) => s.locale);
  const setView = useAppStore((s) => s.setView);
  const ar = locale === "ar";

  const [payload, setPayload] = useState<CasesPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [responseNote, setResponseNote] = useState("");
  const [responseDate, setResponseDate] = useState("");
  const [form, setForm] = useState({
    toRole: "",
    toDepartment: "",
    toLocation: "DXB",
    targetDate: "",
    reason: "",
  });

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/v1/mobility/cases?employeeId=${encodeURIComponent(employeeId)}`,
        { credentials: "same-origin" },
      );
      const json = (await res.json()) as {
        ok: boolean;
        data?: CasesPayload;
        error?: { message?: string } | null;
      };
      if (!res.ok || !json.ok || !json.data) {
        throw new Error(json.error?.message ?? `Request failed (${res.status})`);
      }
      setPayload(json.data);
      setSelectedId((current) => current ?? json.data?.cases[0]?.id ?? null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [employeeId]);

  useEffect(() => {
    void load();
  }, [load]);

  const cases = useMemo(() => payload?.cases ?? [], [payload]);
  const people = useMemo(() => payload?.people ?? {}, [payload]);
  const asOf = payload?.asOf ?? new Date().toISOString();
  const selected = useMemo(
    () => cases.find((c) => c.id === selectedId) ?? cases[0] ?? null,
    [cases, selectedId],
  );

  const call = useCallback(
    async (url: string, body: unknown, label: string) => {
      setActing(label);
      setError(null);
      try {
        const res = await fetch(url, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        const json = (await res.json()) as {
          ok: boolean;
          error?: { message?: string } | null;
        };
        if (!res.ok || !json.ok) {
          throw new Error(json.error?.message ?? `Request failed (${res.status})`);
        }
        await load();
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setActing(null);
      }
    },
    [load],
  );

  const act = useCallback(
    (c: MobilityCase, action: string, extra: Record<string, unknown> = {}) =>
      call(`/api/v1/mobility/cases/${c.id}`, { action, ...extra }, `${c.id}:${action}`),
    [call],
  );

  const create = useCallback(async () => {
    const ok = await call(
      "/api/v1/mobility/cases",
      {
        toRole: form.toRole,
        toDepartment: form.toDepartment,
        toLocation: form.toLocation,
        targetDate: form.targetDate || null,
        reason: form.reason,
      },
      "create",
    );
    if (ok) {
      setCreating(false);
      setForm({ toRole: "", toDepartment: "", toLocation: "DXB", targetDate: "", reason: "" });
    }
  }, [call, form]);

  /* ── Compact Today card ───────────────────────────────────────────── */

  if (compact) {
    if (loading) {
      return (
        <section className="ast-card p-4" aria-label={ar ? "ملف الانتقال" : "Mobility case"}>
          <div
            className="h-12 rounded-md animate-pulse"
            style={{ background: "var(--surface-2)" }}
          />
        </section>
      );
    }
    if (error) {
      return (
        <section className="ast-card p-4 text-[12px]" style={{ color: "var(--text-mid)" }}>
          <AlertTriangle
            className="w-4 h-4 inline mr-1.5"
            strokeWidth={1.75}
            style={{ color: "var(--status-friction)" }}
          />
          {error}
        </section>
      );
    }
    if (!selected) {
      return (
        <section
          className="ast-card p-4 flex items-center justify-between gap-3 flex-wrap"
          aria-label={ar ? "بدء انتقال" : "Start a move"}
        >
          <div>
            <div className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {ar ? "تفكر في انتقال داخلي؟" : "Thinking about an internal move?"}
            </div>
            <div className="text-[11px] mt-0.5" style={{ color: "var(--text-mid)" }}>
              {ar
                ? "افتح طلب انتقال وتابع الأهلية والمستندات والمالكين."
                : "Open a move request and follow eligibility, documents and owners."}
            </div>
          </div>
          <button
            onClick={() => setView("requests")}
            className="ast-focus inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-[11px] font-medium"
            style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
          >
            <ArrowRight className="w-3.5 h-3.5" strokeWidth={2} />
            {ar ? "اذهب للطلبات" : "Go to Requests"}
          </button>
        </section>
      );
    }
    const next = nextAction(selected, people, ar);
    return (
      <section
        className="ast-card p-4 flex items-start justify-between gap-3 flex-wrap"
        aria-label={ar ? "ملف الانتقال" : "Mobility case"}
      >
        <div className="min-w-0">
          <div className="flex items-center gap-2 flex-wrap">
            <GitBranch
              className="w-4 h-4"
              strokeWidth={1.75}
              style={{ color: "var(--brand-400)" }}
            />
            <span className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {selected.ref} · {mobilityStatusLabel(selected.status, ar)}
            </span>
            <Chip
              label={mobilityStatusLabel(selected.status, ar)}
              tone={mobilityStatusTone(selected.status)}
            />
          </div>
          <div className="mt-1 text-[11px]" style={{ color: "var(--text-mid)" }}>
            {next.label} · {next.owner}
          </div>
        </div>
        <button
          onClick={() => setView("requests")}
          className="ast-focus inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-[11px] font-medium"
          style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
        >
          {ar ? "التفاصيل" : "Details"}
          <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.75} />
        </button>
      </section>
    );
  }

  /* ── Full panel (Requests) ───────────────────────────────────────── */

  return (
    <section
      dir={ar ? "rtl" : "ltr"}
      className="ast-card p-4 sm:p-5"
      aria-label={ar ? "انتقالي" : "My mobility"}
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2
            className="text-[15px] font-semibold flex items-center gap-2"
            style={{ color: "var(--text-hi)" }}
          >
            <GitBranch
              className="w-4 h-4"
              strokeWidth={1.75}
              style={{ color: "var(--brand-400)" }}
            />
            {ar ? "انتقالي الداخلي" : "My internal mobility"}
          </h2>
          <p className="text-[12px] mt-0.5" style={{ color: "var(--text-mid)" }}>
            {ar
              ? "افتح طلب انتقال وتابع الأهلية والمستندات والمالكين والموافقات."
              : "Open a move request and follow eligibility, documents, owners and approvals."}
          </p>
        </div>
        <button
          onClick={() => setCreating((v) => !v)}
          className="ast-focus inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-[11px] font-medium"
          style={{
            background: creating ? "var(--surface-2)" : "var(--brand-500)",
            color: creating ? "var(--text-mid)" : "var(--surface-0)",
            border: `1px solid ${creating ? "var(--border)" : "var(--brand-500)"}`,
          }}
        >
          <Plus className="w-3.5 h-3.5" strokeWidth={2} />
          {creating ? (ar ? "إغلاق" : "Close") : ar ? "طلب انتقال" : "New move request"}
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 p-2.5 rounded-md text-[12px]"
          style={{ background: "var(--surface-2)", color: "var(--text-mid)" }}
        >
          <AlertTriangle
            className="w-4 h-4 mt-0.5 shrink-0"
            strokeWidth={1.75}
            style={{ color: "var(--status-friction)" }}
          />
          <span>{error}</span>
        </div>
      )}

      {creating && (
        <div
          className="mt-3 p-3 rounded-md grid sm:grid-cols-2 gap-2"
          style={{ background: "var(--surface-2)", border: "1px solid var(--border)" }}
        >
          {(
            [
              ["toRole", ar ? "الدور المطلوب" : "Role you want", "text"],
              ["toDepartment", ar ? "القسم" : "Department", "text"],
              ["targetDate", ar ? "التاريخ المستهدف" : "Target date", "date"],
              ["reason", ar ? "لماذا؟" : "Why?", "text"],
            ] as const
          ).map(([key, label, type]) => (
            <label
              key={key}
              className="text-[11px] flex flex-col gap-1"
              style={{ color: "var(--text-mid)" }}
            >
              {label}
              <input
                type={type}
                value={form[key]}
                onChange={(e) => setForm((f) => ({ ...f, [key]: e.target.value }))}
                className="ast-focus h-8 px-2 rounded-md text-[12px]"
                style={{
                  background: "var(--surface-1)",
                  color: "var(--text-hi)",
                  border: "1px solid var(--border)",
                }}
              />
            </label>
          ))}
          <label className="text-[11px] flex flex-col gap-1" style={{ color: "var(--text-mid)" }}>
            {ar ? "الموقع" : "Location"}
            <select
              value={form.toLocation}
              onChange={(e) => setForm((f) => ({ ...f, toLocation: e.target.value }))}
              className="ast-focus h-8 px-2 rounded-md text-[12px]"
              style={{
                background: "var(--surface-1)",
                color: "var(--text-hi)",
                border: "1px solid var(--border)",
              }}
            >
              {["DXB", "AUH", "SHJ", "REMOTE"].map((l) => (
                <option key={l} value={l}>
                  {l}
                </option>
              ))}
            </select>
          </label>
          <div className="sm:col-span-2 flex justify-end">
            <button
              onClick={() => void create()}
              disabled={acting !== null || !form.toRole || !form.toDepartment}
              className="ast-focus h-8 px-3 rounded-full text-[11px] font-medium disabled:opacity-40"
              style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
            >
              {ar ? "فتح الملف" : "Open case"}
            </button>
          </div>
        </div>
      )}

      {loading && cases.length === 0 && (
        <div className="mt-3 space-y-2" aria-label={ar ? "جارٍ التحميل" : "Loading"}>
          {[0, 1].map((i) => (
            <div
              key={i}
              className="h-14 rounded-md animate-pulse"
              style={{ background: "var(--surface-2)" }}
            />
          ))}
        </div>
      )}

      {!loading && cases.length === 0 && !creating && (
        <div
          className="mt-3 p-4 rounded-md text-[12px] text-center"
          style={{ background: "var(--surface-2)", color: "var(--text-mid)" }}
        >
          {ar ? "لا يوجد طلب انتقال بعد." : "No move request yet."}
        </div>
      )}

      {cases.length > 1 && (
        <div className="mt-3 flex flex-wrap gap-1.5">
          {cases.map((c) => (
            <button
              key={c.id}
              onClick={() => setSelectedId(c.id)}
              className="ast-focus h-7 px-2.5 rounded-full text-[11px]"
              style={{
                border: `1px solid ${selected?.id === c.id ? "var(--brand-500)" : "var(--border)"}`,
                color: selected?.id === c.id ? "var(--brand-400)" : "var(--text-mid)",
              }}
            >
              {c.ref} · {mobilityStatusLabel(c.status, ar)}
            </button>
          ))}
        </div>
      )}

      {selected && (
        <div className="mt-3 space-y-3">
          <div
            className="p-3 rounded-md"
            style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <span className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
                {selected.ref} · {selected.fromRole} → {selected.toRole}
              </span>
              <Chip
                label={mobilityStatusLabel(selected.status, ar)}
                tone={mobilityStatusTone(selected.status)}
              />
            </div>
            <div className="mt-2 flex items-center gap-1.5">
              {MOBILITY_STAGE_ORDER.map((s, i) => (
                <div
                  key={s}
                  title={mobilityStatusLabel(s, ar)}
                  className="h-1.5 flex-1 rounded-full"
                  style={{
                    background:
                      mobilityStageIndex(selected.status) >= i
                        ? "var(--brand-500)"
                        : "var(--surface-3)",
                  }}
                />
              ))}
            </div>
            <div
              className="mt-2 flex items-center gap-2 text-[11px]"
              style={{ color: "var(--text-mid)" }}
            >
              <Clock className="w-3 h-3" strokeWidth={1.75} />
              {ar ? "مستهدف" : "target"} {mobilityShortDate(selected.targetDate, ar)} ·{" "}
              {selected.fromDepartment} → {selected.toDepartment} · {selected.fromLocation} →{" "}
              {selected.toLocation}
            </div>
            {selected.status === "returned" && (
              <div className="mt-2 space-y-1.5">
                <div
                  className="p-2 rounded-md text-[11px]"
                  style={{ background: "rgba(217,119,6,0.08)", color: "var(--status-watch)" }}
                >
                  {selected.approvals.at(-1)?.note ??
                    (ar ? "أُعيد الملف للمراجعة." : "The case was returned for review.")}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  <input
                    value={responseNote}
                    onChange={(e) => setResponseNote(e.target.value)}
                    placeholder={ar ? "ردّك على الملاحظات" : "Your response to HR"}
                    className="ast-focus h-7 px-2 rounded-md text-[11px] flex-1 min-w-[160px]"
                    style={{
                      background: "var(--surface-0)",
                      color: "var(--text-hi)",
                      border: "1px solid var(--border)",
                    }}
                  />
                  <input
                    type="date"
                    value={responseDate}
                    onChange={(e) => setResponseDate(e.target.value)}
                    aria-label={ar ? "تاريخ مستهدف جديد" : "New target date"}
                    className="ast-focus h-7 px-2 rounded-md text-[11px]"
                    style={{
                      background: "var(--surface-0)",
                      color: "var(--text-hi)",
                      border: "1px solid var(--border)",
                    }}
                  />
                  <button
                    onClick={async () => {
                      const extra: Record<string, unknown> = { note: responseNote };
                      if (responseDate) extra.targetDate = responseDate;
                      const ok = await act(selected, "respond", extra);
                      if (ok) {
                        setResponseNote("");
                        setResponseDate("");
                      }
                    }}
                    disabled={acting !== null || !responseNote.trim()}
                    className="ast-focus h-7 px-2.5 rounded-full text-[11px] font-medium disabled:opacity-40"
                    style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
                  >
                    {ar ? "إرسال الردّ" : "Send response"}
                  </button>
                </div>
                <div className="text-[10px]" style={{ color: "var(--text-lo)" }}>
                  {ar
                    ? "إن كان كل شيء مكتملاً يعود الملف تلقائياً للمراجعة."
                    : "If everything is in order, the case goes back to review automatically."}
                </div>
              </div>
            )}
            <div className="mt-2 flex flex-wrap gap-1.5">
              {(selected.status === "draft" || selected.status === "returned") && (
                <button
                  onClick={() => void act(selected, "submit")}
                  disabled={acting !== null}
                  className="ast-focus h-8 px-3 rounded-full text-[11px] font-medium disabled:opacity-40"
                  style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
                >
                  {ar ? "تقديم الطلب" : "Submit request"}
                </button>
              )}
              {["draft", "submitted", "returned"].includes(selected.status) && (
                <button
                  onClick={() =>
                    void act(selected, "cancel", { note: "Withdrawn by the employee" })
                  }
                  disabled={acting !== null}
                  className="ast-focus h-8 px-3 rounded-full text-[11px] font-medium disabled:opacity-40"
                  style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
                >
                  {ar ? "سحب الطلب" : "Withdraw"}
                </button>
              )}
            </div>
          </div>

          {/* Eligibility */}
          <div
            className="p-3 rounded-md"
            style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
          >
            <div className="text-[12px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {ar ? "الأهلية" : "Eligibility"}
            </div>
            <ul className="mt-2 space-y-1.5">
              {selected.eligibility.map((check) => (
                <li
                  key={check.id}
                  className="flex items-start justify-between gap-2 text-[11px]"
                  style={{ color: "var(--text-mid)" }}
                >
                  <span>
                    <span style={{ color: "var(--text-hi)" }}>{check.label}</span> · {check.detail}
                  </span>
                  <Chip
                    label={check.status}
                    tone={
                      check.status === "pass"
                        ? "var(--status-steady)"
                        : check.status === "fail"
                          ? "var(--status-friction)"
                          : check.status === "waived"
                            ? "var(--brand-400)"
                            : "var(--status-watch)"
                    }
                  />
                </li>
              ))}
            </ul>
          </div>

          {/* Documents */}
          <div
            className="p-3 rounded-md"
            style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
          >
            <div className="flex items-center justify-between gap-2 flex-wrap">
              <div className="text-[12px] font-semibold" style={{ color: "var(--text-hi)" }}>
                {ar ? "مستنداتك" : "Your documents"}
              </div>
              <input
                value={fileName}
                onChange={(e) => setFileName(e.target.value)}
                placeholder={ar ? "اسم الملف" : "file-name.pdf"}
                className="ast-focus h-7 px-2 rounded-md text-[11px] w-40"
                style={{
                  background: "var(--surface-0)",
                  color: "var(--text-hi)",
                  border: "1px solid var(--border)",
                }}
              />
            </div>
            <ul className="mt-2 space-y-1.5">
              {selected.documents.map((doc) => (
                <li
                  key={doc.id}
                  className="flex items-center justify-between gap-2 text-[11px]"
                  style={{ color: "var(--text-mid)" }}
                >
                  <span className="flex items-center gap-1.5">
                    <FileText className="w-3 h-3" strokeWidth={1.75} />
                    <span style={{ color: "var(--text-hi)" }}>{doc.label}</span>
                    {doc.required ? " *" : ""} · {doc.status}
                    {doc.fileName ? ` · ${doc.fileName}` : ""}
                  </span>
                  {doc.status === "missing" && (
                    <button
                      onClick={() =>
                        void act(selected, "attach_document", {
                          documentId: doc.id,
                          fileName: fileName || `${doc.id}.pdf`,
                        })
                      }
                      disabled={acting !== null}
                      className="ast-focus text-[10px] underline disabled:opacity-40"
                      style={{ color: "var(--brand-400)" }}
                    >
                      {ar ? "إرفاق" : "Attach"}
                    </button>
                  )}
                </li>
              ))}
            </ul>
            <div className="mt-1 text-[10px]" style={{ color: "var(--text-lo)" }}>
              {ar
                ? "بيانات وصفية فقط في هذا الإصدار — لا يُخزَّن محتوى الملف."
                : "Metadata only in this build — no file content is stored."}
            </div>
          </div>

          {/* Owners */}
          <div
            className="p-3 rounded-md"
            style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
          >
            <div className="text-[12px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {ar ? "من يملك ماذا" : "Who owns what"}
            </div>
            <ul className="mt-2 space-y-1.5">
              {selected.tasks.map((task) => (
                <li
                  key={task.id}
                  className="flex items-center justify-between gap-2 text-[11px]"
                  style={{ color: "var(--text-mid)" }}
                >
                  <span>
                    <span style={{ color: "var(--text-hi)" }}>{task.label}</span> ·{" "}
                    {people[task.primaryOwnerId]?.name ?? task.primaryOwnerId}
                    {people[task.backupOwnerId]
                      ? ` (${ar ? "بديل" : "backup"}: ${people[task.backupOwnerId].name})`
                      : ""}
                  </span>
                  <span className="flex items-center gap-1.5 shrink-0">
                    {task.status === "done" && (
                      <CheckCircle2
                        className="w-3.5 h-3.5"
                        strokeWidth={1.75}
                        style={{ color: "var(--status-steady)" }}
                      />
                    )}
                    <Chip
                      label={task.status}
                      tone={
                        task.status === "done"
                          ? "var(--status-steady)"
                          : task.stage === selected.status
                            ? "var(--brand-400)"
                            : "var(--text-lo)"
                      }
                    />
                    <DueChip dueAt={task.dueAt} asOf={asOf} done={task.status === "done"} ar={ar} />
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {/* Approvals + history */}
          <div
            className="p-3 rounded-md text-[11px]"
            style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
          >
            <div className="font-semibold" style={{ color: "var(--text-hi)" }}>
              {ar ? "الموافقات والسجل" : "Approvals and history"}
            </div>
            <ul className="mt-2 space-y-1" style={{ color: "var(--text-mid)" }}>
              {selected.approvals.map((a) => (
                <li key={a.id}>
                  {a.decision} · {people[a.actor]?.name ?? a.actor} · {mobilityShortDate(a.at, ar)}{" "}
                  · {a.note}
                </li>
              ))}
              {selected.history
                .slice(-6)
                .reverse()
                .map((h, i) => (
                  <li key={`${h.at}-${i}`} style={{ color: "var(--text-lo)" }}>
                    {mobilityShortDate(h.at, ar)} · {h.action} · {h.detail}
                  </li>
                ))}
            </ul>
          </div>
        </div>
      )}
    </section>
  );
}
