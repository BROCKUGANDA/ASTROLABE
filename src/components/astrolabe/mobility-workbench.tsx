"use client";

/**
 * ASTROLABE — Mobility workbench (HRBP console, directive §5).
 *
 * The operational surface for the case engine (`lib/mobility/cases.ts`):
 * open a case, submit it, review eligibility, close stage tasks, approve or
 * return it, attach/verify document metadata, and reassign a task to a new
 * primary + backup with a reason. Every action calls the guarded API and the
 * server re-checks who may do it; this screen holds no authority of its own.
 */

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  FileText,
  GitBranch,
  Plus,
  RefreshCw,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import { currentSessionSubject } from "@/lib/session-client";
import type { MobilityCase } from "@/lib/mobility/cases";
import {
  MOBILITY_STAGE_ORDER,
  mobilityShortDate,
  mobilityStageIndex,
  mobilityStatusLabel,
  mobilityStatusTone,
} from "@/lib/mobility/labels";
import { Chip, DueChip } from "@/components/astrolabe/mobility-chips";

interface EmployeeOption {
  id: string;
  displayName: string;
  journeyType: string;
  location: string;
  role: string;
  team: string;
}

const FLOW = MOBILITY_STAGE_ORDER;
const stageIndex = mobilityStageIndex;
const statusLabel = mobilityStatusLabel;
const statusTone = mobilityStatusTone;
const shortDate = mobilityShortDate;

function ActionButton({
  children,
  onClick,
  disabled,
  primary,
  tone,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  tone?: string;
}) {
  return (
    <button
      onClick={onClick}
      disabled={disabled}
      className="ast-focus inline-flex items-center gap-1.5 h-8 px-3 rounded-full text-[11px] font-medium disabled:opacity-40"
      style={
        primary
          ? {
              background: "var(--brand-500)",
              color: "var(--surface-0)",
              border: "1px solid var(--brand-500)",
            }
          : {
              background: "transparent",
              color: tone ?? "var(--text-mid)",
              border: "1px solid var(--border)",
            }
      }
    >
      {children}
    </button>
  );
}

export function MobilityWorkbench() {
  const locale = useAppStore((s) => s.locale);
  const currentEmployeeId = useAppStore((s) => s.currentEmployeeId);
  const ar = locale === "ar";

  const [cases, setCases] = useState<MobilityCase[]>([]);
  const [employees, setEmployees] = useState<EmployeeOption[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [acting, setActing] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({
    employeeId: currentEmployeeId,
    toRole: "",
    toDepartment: "",
    toLocation: "DXB",
    targetDate: "",
    reason: "",
  });
  const [note, setNote] = useState("");
  const [documentName, setDocumentName] = useState("");
  const [reassignTaskId, setReassignTaskId] = useState<string | null>(null);
  const [newPrimary, setNewPrimary] = useState("");
  const [newBackup, setNewBackup] = useState("");
  /** The server's authoritative clock, for SLA countdowns. */
  const [asOf, setAsOf] = useState<string>(() => new Date().toISOString());

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [casesRes, employeesRes] = await Promise.all([
        fetch("/api/v1/mobility/cases", { credentials: "same-origin" }),
        fetch("/api/v1/employees", { credentials: "same-origin" }),
      ]);
      const casesJson = (await casesRes.json()) as {
        ok: boolean;
        data?: { cases: MobilityCase[]; asOf?: string };
        error?: { message?: string } | null;
      };
      if (!casesRes.ok || !casesJson.ok || !casesJson.data) {
        throw new Error(casesJson.error?.message ?? `Request failed (${casesRes.status})`);
      }
      setCases(casesJson.data.cases);
      if (casesJson.data.asOf) setAsOf(casesJson.data.asOf);
      if (employeesRes.ok) {
        const employeesJson = (await employeesRes.json()) as { data?: { items: EmployeeOption[] } };
        setEmployees(employeesJson.data?.items ?? []);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const selected = useMemo(
    () => cases.find((c) => c.id === selectedId) ?? null,
    [cases, selectedId],
  );

  // The signed-in owner's queue: tasks where they are primary or backup.
  const me = currentSessionSubject();
  const myHandoffs = useMemo(() => {
    if (!me) return [];
    return cases.flatMap((c) =>
      c.tasks
        .filter((t) => t.status !== "done" && (t.primaryOwnerId === me || t.backupOwnerId === me))
        .map((t) => ({ caseRef: c.ref, caseId: c.id, task: t })),
    );
  }, [cases, me]);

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
          data?: unknown;
          error?: { message?: string } | null;
        };
        if (!res.ok || !json.ok)
          throw new Error(json.error?.message ?? `Request failed (${res.status})`);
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
        employeeId: form.employeeId,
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
      setForm((f) => ({ ...f, toRole: "", toDepartment: "", targetDate: "", reason: "" }));
    }
  }, [call, form]);

  return (
    <section className="ast-card p-4 sm:p-5" dir={ar ? "rtl" : "ltr"}>
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h2
            className="text-[16px] font-semibold flex items-center gap-2"
            style={{ color: "var(--text-hi)" }}
          >
            <GitBranch
              className="w-4 h-4"
              strokeWidth={1.75}
              style={{ color: "var(--brand-400)" }}
            />
            {ar ? "ملفات الانتقال الداخلي" : "Internal mobility cases"}
          </h2>
          <p className="text-[12px] mt-1" style={{ color: "var(--text-mid)" }}>
            {ar
              ? "الأهلية والمستندات والمهام والموافقات وإعادة الإسناد — كل قرار بشري مسجّل باسم صاحبه."
              : "Eligibility, documents, tasks, approvals and reassignment — every human decision recorded with its actor."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <ActionButton onClick={() => setCreating((v) => !v)} primary>
            <Plus className="w-3.5 h-3.5" strokeWidth={2} />
            {ar ? "ملف جديد" : "New case"}
          </ActionButton>
          <ActionButton onClick={() => void load()} disabled={loading}>
            <RefreshCw
              className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`}
              strokeWidth={1.75}
            />
            {ar ? "تحديث" : "Refresh"}
          </ActionButton>
        </div>
      </div>

      {error && (
        <div
          role="alert"
          className="mt-3 flex items-start gap-2 p-3 rounded-md text-[12px]"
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
          <label className="text-[11px] flex flex-col gap-1" style={{ color: "var(--text-mid)" }}>
            {ar ? "الموظف" : "Employee"}
            <select
              value={form.employeeId}
              onChange={(e) => setForm((f) => ({ ...f, employeeId: e.target.value }))}
              className="ast-focus h-8 px-2 rounded-md text-[12px]"
              style={{
                background: "var(--surface-1)",
                color: "var(--text-hi)",
                border: "1px solid var(--border)",
              }}
            >
              {employees.map((e) => (
                <option key={e.id} value={e.id}>
                  {e.displayName} · {e.id} · {e.journeyType}
                </option>
              ))}
            </select>
          </label>
          {(
            [
              ["toRole", ar ? "الدور الجديد" : "New role"],
              ["toDepartment", ar ? "القسم الجديد" : "New department"],
              ["targetDate", ar ? "التاريخ المستهدف" : "Target date"],
              ["reason", ar ? "السبب" : "Reason"],
            ] as const
          ).map(([key, label]) => (
            <label
              key={key}
              className="text-[11px] flex flex-col gap-1"
              style={{ color: "var(--text-mid)" }}
            >
              {label}
              <input
                type={key === "targetDate" ? "date" : "text"}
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
            {ar ? "الموقع الجديد" : "New location"}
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
            <ActionButton
              onClick={() => void create()}
              disabled={acting !== null || !form.toRole || !form.toDepartment}
              primary
            >
              {ar ? "إنشاء الملف" : "Create case"}
            </ActionButton>
          </div>
        </div>
      )}

      {myHandoffs.length > 0 && (
        <div
          className="mt-3 p-2.5 rounded-md text-[11px]"
          style={{ background: "var(--surface-2)", border: "1px solid var(--border)" }}
        >
          <span className="font-semibold" style={{ color: "var(--text-hi)" }}>
            {ar ? `مهامك (${myHandoffs.length})` : `Your handoffs (${myHandoffs.length})`}
          </span>
          <ul className="mt-1 space-y-0.5">
            {myHandoffs.slice(0, 6).map((h) => (
              <li key={`${h.caseId}:${h.task.id}`}>
                <button
                  onClick={() => setSelectedId(h.caseId)}
                  className="ast-focus underline"
                  style={{ color: "var(--brand-400)" }}
                >
                  {h.caseRef} · {h.task.label}
                </button>{" "}
                <span style={{ color: "var(--text-lo)" }}>
                  · {h.task.status} · {h.task.primaryOwnerId === me ? "primary" : "backup"}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="mt-4 grid md:grid-cols-[300px_minmax(0,1fr)] lg:grid-cols-[320px_minmax(0,1fr)] gap-4">
        {/* Case list */}
        <div className="space-y-2 max-h-[560px] overflow-y-auto pr-1">
          {loading && cases.length === 0 && (
            <div className="space-y-2" aria-label={ar ? "جارٍ التحميل" : "Loading"}>
              {[0, 1, 2].map((i) => (
                <div
                  key={i}
                  className="h-16 rounded-md animate-pulse"
                  style={{ background: "var(--surface-2)" }}
                />
              ))}
            </div>
          )}
          {!loading && cases.length === 0 && (
            <div
              className="p-4 rounded-md text-[12px] text-center"
              style={{ background: "var(--surface-2)", color: "var(--text-mid)" }}
            >
              {ar ? "لا ملفات انتقال بعد." : "No mobility cases yet."}
            </div>
          )}
          {cases.map((c) => {
            const done = c.tasks.filter((t) => t.status === "done").length;
            const late = c.tasks.filter(
              (t) => t.status !== "done" && new Date(t.dueAt).getTime() <= new Date(asOf).getTime(),
            ).length;
            return (
              <button
                key={c.id}
                onClick={() => setSelectedId(c.id)}
                className="w-full text-start p-3 rounded-md ast-focus"
                style={{
                  background: selectedId === c.id ? "var(--surface-2)" : "var(--surface-1)",
                  border: `1px solid ${selectedId === c.id ? "var(--brand-500)" : "var(--border)"}`,
                }}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[12px] font-semibold" style={{ color: "var(--text-hi)" }}>
                    {c.ref} · {c.employeeName}
                  </span>
                  <Chip label={statusLabel(c.status, ar)} tone={statusTone(c.status)} />
                </div>
                <div className="mt-1 text-[11px]" style={{ color: "var(--text-mid)" }}>
                  {c.fromRole} → {c.toRole}
                </div>
                <div
                  className="mt-1 flex items-center gap-2 text-[10px]"
                  style={{ color: "var(--text-lo)" }}
                >
                  <Clock className="w-3 h-3" strokeWidth={1.75} />
                  {shortDate(c.targetDate, ar)} · {done}/{c.tasks.length} {ar ? "مهام" : "tasks"} ·{" "}
                  {c.reassignCount} {ar ? "إعادة إسناد" : "reassignments"} ·{" "}
                  <span
                    style={{
                      color: late > 0 ? "var(--status-friction)" : "inherit",
                      fontWeight: late > 0 ? 600 : 400,
                    }}
                  >
                    {late} {ar ? "متأخرة" : "late"}
                  </span>
                </div>
              </button>
            );
          })}
        </div>
        {/* Detail */}
        <div>
          {!selected && (
            <div
              className="p-6 rounded-md text-[12px] text-center"
              style={{ background: "var(--surface-1)", color: "var(--text-mid)" }}
            >
              {ar ? "اختر ملفاً لعرض التفاصيل." : "Pick a case to see its detail."}
            </div>
          )}
          {selected && (
            <div className="space-y-3">
              <div
                className="p-3 rounded-md"
                style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
              >
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <div className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
                    {selected.ref} · {selected.employeeName} · {selected.toRole}
                  </div>
                  <Chip
                    label={statusLabel(selected.status, ar)}
                    tone={statusTone(selected.status)}
                  />
                </div>
                <div className="mt-2 flex items-center gap-1.5">
                  {FLOW.map((s, i) => {
                    const at = stageIndex(selected.status) >= i;
                    return (
                      <div
                        key={s}
                        title={statusLabel(s, ar)}
                        className="h-1.5 flex-1 rounded-full"
                        style={{
                          background: at ? "var(--brand-500)" : "var(--surface-3)",
                        }}
                      />
                    );
                  })}
                </div>
                <div className="mt-2 text-[11px]" style={{ color: "var(--text-mid)" }}>
                  {selected.fromDepartment} → {selected.toDepartment} · {selected.fromLocation} →{" "}
                  {selected.toLocation} · {ar ? "مستهدف" : "target"}{" "}
                  {shortDate(selected.targetDate, ar)}
                </div>
                {selected.reason && (
                  <div className="mt-1 text-[11px]" style={{ color: "var(--text-lo)" }}>
                    {selected.reason}
                  </div>
                )}

                <div
                  className="mt-3 flex flex-wrap gap-1.5"
                  aria-label={ar ? "إجراءات" : "Actions"}
                >
                  {(selected.status === "draft" || selected.status === "returned") && (
                    <ActionButton
                      onClick={() => void act(selected, "submit")}
                      disabled={acting !== null}
                      primary
                    >
                      {ar ? "تقديم" : "Submit"}
                    </ActionButton>
                  )}
                  {selected.status === "submitted" && (
                    <ActionButton
                      onClick={() => void act(selected, "start_eligibility_review")}
                      disabled={acting !== null}
                      primary
                    >
                      {ar ? "بدء مراجعة الأهلية" : "Start eligibility review"}
                    </ActionButton>
                  )}
                  {selected.status === "eligibility_review" && (
                    <ActionButton
                      onClick={() => void act(selected, "complete_eligibility")}
                      disabled={acting !== null}
                      primary
                    >
                      {ar ? "تأكيد الأهلية" : "Confirm eligibility"}
                    </ActionButton>
                  )}
                  {selected.status === "hrbp_coordination" && (
                    <>
                      <ActionButton
                        onClick={() => void act(selected, "approve", { note })}
                        disabled={acting !== null}
                        primary
                      >
                        {ar ? "اعتماد" : "Approve"}
                      </ActionButton>
                      <ActionButton
                        onClick={() => void act(selected, "reject", { note })}
                        disabled={acting !== null}
                        tone="var(--status-friction)"
                      >
                        {ar ? "رفض" : "Reject"}
                      </ActionButton>
                    </>
                  )}
                  {selected.status === "approved" && (
                    <ActionButton
                      onClick={() => void act(selected, "start_move")}
                      disabled={acting !== null}
                      primary
                    >
                      {ar ? "بدء الانتقال" : "Start move"}
                    </ActionButton>
                  )}
                  {selected.status === "in_progress" && (
                    <ActionButton
                      onClick={() => void act(selected, "complete")}
                      disabled={acting !== null}
                      primary
                    >
                      {ar ? "إكمال الملف" : "Complete case"}
                    </ActionButton>
                  )}
                  {[
                    "submitted",
                    "eligibility_review",
                    "manager_release",
                    "manager_acceptance",
                    "hrbp_coordination",
                  ].includes(selected.status) && (
                    <ActionButton
                      onClick={() => void act(selected, "return", { note })}
                      disabled={acting !== null || !note.trim()}
                      tone="var(--status-watch)"
                    >
                      {ar ? "إعادة بسبب" : "Return with reason"}
                    </ActionButton>
                  )}
                  {["draft", "submitted", "returned"].includes(selected.status) && (
                    <ActionButton
                      onClick={() => void act(selected, "cancel", { note: note || "Cancelled" })}
                      disabled={acting !== null}
                    >
                      {ar ? "إلغاء" : "Cancel"}
                    </ActionButton>
                  )}
                </div>
                <input
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  placeholder={
                    ar ? "ملاحظة القرار (مطلوبة للإعادة)" : "Decision note (required to return)"
                  }
                  className="ast-focus mt-2 w-full h-8 px-2 rounded-md text-[12px]"
                  style={{
                    background: "var(--surface-0)",
                    color: "var(--text-hi)",
                    border: "1px solid var(--border)",
                  }}
                />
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
                    >
                      <span style={{ color: "var(--text-mid)" }}>
                        <span style={{ color: "var(--text-hi)" }}>{check.label}</span> ·{" "}
                        {check.detail}
                      </span>
                      <span className="flex items-center gap-1.5 shrink-0">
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
                        {check.status !== "pass" && check.status !== "waived" && (
                          <button
                            onClick={() =>
                              void act(selected, "waive_check", {
                                checkId: check.id,
                                note: note || "Waived by HR",
                              })
                            }
                            disabled={acting !== null}
                            className="ast-focus text-[10px] underline disabled:opacity-40"
                            style={{ color: "var(--text-lo)" }}
                          >
                            {ar ? "إعفاء" : "Waive"}
                          </button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              </div>

              {/* Documents */}
              <div
                className="p-3 rounded-md"
                style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="text-[12px] font-semibold" style={{ color: "var(--text-hi)" }}>
                    {ar ? "المستندات (بيانات وصفية فقط)" : "Documents (metadata only)"}
                  </div>
                  <input
                    value={documentName}
                    onChange={(e) => setDocumentName(e.target.value)}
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
                    >
                      <span
                        className="flex items-center gap-1.5"
                        style={{ color: "var(--text-mid)" }}
                      >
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
                              fileName: documentName || `${doc.id}.pdf`,
                            })
                          }
                          disabled={acting !== null}
                          className="ast-focus text-[10px] underline disabled:opacity-40"
                          style={{ color: "var(--brand-400)" }}
                        >
                          {ar ? "إرفاق" : "Attach"}
                        </button>
                      )}
                      {doc.status === "uploaded" && (
                        <button
                          onClick={() =>
                            void act(selected, "verify_document", { documentId: doc.id })
                          }
                          disabled={acting !== null}
                          className="ast-focus text-[10px] underline disabled:opacity-40"
                          style={{ color: "var(--status-steady)" }}
                        >
                          {ar ? "تحقق" : "Verify"}
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              </div>

              {/* Tasks */}
              <div
                className="p-3 rounded-md"
                style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
              >
                <div className="text-[12px] font-semibold" style={{ color: "var(--text-hi)" }}>
                  {ar ? "المهام والمالكون" : "Tasks and owners"}
                </div>
                <ul className="mt-2 space-y-2">
                  {selected.tasks.map((task) => (
                    <li key={task.id} className="text-[11px]">
                      <div className="flex items-center justify-between gap-2 flex-wrap">
                        <span style={{ color: "var(--text-mid)" }}>
                          <span style={{ color: "var(--text-hi)" }}>{task.label}</span> ·{" "}
                          {task.ownerGroup} · {task.primaryOwnerId} / {ar ? "بديل" : "backup"}{" "}
                          {task.backupOwnerId} ·{" "}
                          <DueChip
                            dueAt={task.dueAt}
                            asOf={asOf}
                            done={task.status === "done"}
                            ar={ar}
                          />
                        </span>
                        <span className="flex items-center gap-1.5">
                          <Chip
                            label={task.status}
                            tone={
                              task.status === "done"
                                ? "var(--status-steady)"
                                : task.status === "in_progress"
                                  ? "var(--brand-400)"
                                  : "var(--text-lo)"
                            }
                          />
                          {task.status !== "done" && (
                            <>
                              {task.status === "pending" && (
                                <button
                                  onClick={() =>
                                    void act(selected, "start_task", { taskId: task.id })
                                  }
                                  disabled={acting !== null}
                                  className="ast-focus text-[10px] underline disabled:opacity-40"
                                  style={{ color: "var(--text-mid)" }}
                                >
                                  {ar ? "بدء" : "Start"}
                                </button>
                              )}
                              <button
                                onClick={() =>
                                  void act(selected, "complete_task", { taskId: task.id })
                                }
                                disabled={acting !== null}
                                className="ast-focus text-[10px] underline disabled:opacity-40"
                                style={{ color: "var(--status-steady)" }}
                              >
                                {ar ? "إتمام" : "Complete"}
                              </button>
                              <button
                                onClick={() => setReassignTaskId(task.id)}
                                disabled={acting !== null}
                                className="ast-focus text-[10px] underline disabled:opacity-40"
                                style={{ color: "var(--text-lo)" }}
                              >
                                {ar ? "إعادة إسناد" : "Reassign"}
                              </button>
                            </>
                          )}
                        </span>
                      </div>
                      {reassignTaskId === task.id && (
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                          <input
                            value={newPrimary}
                            onChange={(e) => setNewPrimary(e.target.value)}
                            placeholder="primary id"
                            className="ast-focus h-7 px-2 rounded-md text-[11px] w-28"
                            style={{
                              background: "var(--surface-0)",
                              color: "var(--text-hi)",
                              border: "1px solid var(--border)",
                            }}
                          />
                          <input
                            value={newBackup}
                            onChange={(e) => setNewBackup(e.target.value)}
                            placeholder="backup id"
                            className="ast-focus h-7 px-2 rounded-md text-[11px] w-28"
                            style={{
                              background: "var(--surface-0)",
                              color: "var(--text-hi)",
                              border: "1px solid var(--border)",
                            }}
                          />
                          <ActionButton
                            onClick={async () => {
                              const ok = await act(selected, "reassign_task", {
                                taskId: task.id,
                                primaryOwnerId: newPrimary,
                                backupOwnerId: newBackup,
                                note: note || "Owner availability",
                              });
                              if (ok) {
                                setReassignTaskId(null);
                                setNewPrimary("");
                                setNewBackup("");
                              }
                            }}
                            disabled={acting !== null || !newPrimary || !newBackup}
                          >
                            {ar ? "حفظ" : "Save"}
                          </ActionButton>
                        </div>
                      )}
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
                <ul className="mt-2 space-y-1">
                  {selected.approvals.map((a) => (
                    <li key={a.id} style={{ color: "var(--text-mid)" }}>
                      <CheckCircle2
                        className="w-3 h-3 inline mr-1"
                        strokeWidth={1.75}
                        style={{ color: "var(--status-steady)" }}
                      />
                      {a.decision} · {a.actor} · {shortDate(a.at, ar)} · {a.note}
                    </li>
                  ))}
                  {selected.history
                    .slice(-8)
                    .reverse()
                    .map((h, i) => (
                      <li key={`${h.at}-${i}`} style={{ color: "var(--text-lo)" }}>
                        {shortDate(h.at, ar)} · {h.actor} · {h.action} · {h.detail}
                      </li>
                    ))}
                </ul>
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
