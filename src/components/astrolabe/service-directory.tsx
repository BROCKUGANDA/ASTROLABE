"use client";

/**
 * Service Directory administration (flagship directive §5/§8D).
 *
 * Routing is configuration: who owns each queue, who backs them up, where a
 * request goes when no queue matches. This panel edits a working copy of the
 * live directory, saves it as an immutable draft, and walks it through
 * submit → approve (a second human) → publish. Publishing hot-swaps routing
 * in the running process; rollback restores a prior version. Every action is
 * recorded in the audit chain by the API.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Check,
  ChevronDown,
  GitBranch,
  Loader2,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  ShieldCheck,
  Trash2,
  Users,
  X,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import type {
  DirectoryVersion,
  DirectoryVersionStatus,
  OwnerDirectory,
  OwnerSlot,
} from "@/lib/requests/directory";

interface ApiEnvelope<T> {
  ok: boolean;
  data: T | null;
  error: { code: string; message: string; hint?: string } | null;
}

interface Person {
  id: string;
  name: string;
  role: string;
  group: string | null;
}

interface DirectoryPayload {
  active: OwnerDirectory;
  versions: DirectoryVersion[];
  currentPublishedId: string | null;
  validation: string[];
  people: Person[];
  requestTypes: string[];
  locations: string[];
}

const STATUS_META: Record<
  DirectoryVersionStatus,
  { label: string; labelAr: string; color: string }
> = {
  draft: { label: "draft", labelAr: "مسودة", color: "var(--text-mid)" },
  in_review: { label: "in review", labelAr: "قيد المراجعة", color: "var(--status-watch)" },
  approved: { label: "approved", labelAr: "معتمد", color: "var(--brand-400)" },
  published: { label: "published", labelAr: "منشور", color: "var(--status-steady)" },
  superseded: { label: "superseded", labelAr: "مستبدل", color: "var(--text-lo)" },
  rejected: { label: "rejected", labelAr: "مرفوض", color: "var(--status-friction)" },
  rolled_back: { label: "rolled back", labelAr: "مُرجَع", color: "var(--status-watch)" },
};

function cloneDirectory(d: OwnerDirectory): OwnerDirectory {
  const map = (source: Record<string, OwnerSlot>): Record<string, OwnerSlot> =>
    Object.fromEntries(Object.entries(source).map(([k, v]) => [k, { ...v }]));
  return {
    version: d.version,
    stepOwners: map(d.stepOwners),
    groupOwners: map(d.groupOwners),
    locationQueues: map(d.locationQueues),
    hrbpRotation: { ...d.hrbpRotation },
    dutyContact: d.dutyContact ? { ...d.dutyContact } : null,
    availability: Object.fromEntries(
      Object.entries(d.availability ?? {}).map(([k, windows]) => [
        k,
        windows.map((w) => ({ ...w })),
      ]),
    ),
  };
}

function localProblems(d: OwnerDirectory): string[] {
  const problems: string[] = [];
  const check = (label: string, slot: OwnerSlot | null) => {
    if (!slot) {
      problems.push(`${label}: missing`);
      return;
    }
    if (!slot.primary) problems.push(`${label}: primary required`);
    if (slot.backup && slot.backup === slot.primary) {
      problems.push(`${label}: backup must differ from primary`);
    }
  };
  for (const [k, s] of Object.entries(d.groupOwners)) check(`group ${k}`, s);
  for (const [k, s] of Object.entries(d.locationQueues)) check(`queue ${k}`, s);
  for (const [k, s] of Object.entries(d.stepOwners)) check(`step ${k}`, s);
  check("duty contact", d.dutyContact);
  for (const [who, windows] of Object.entries(d.availability ?? {})) {
    for (const w of windows) {
      if (!w.reason?.trim()) problems.push(`availability ${who}: say why they are away`);
      const from = new Date(w.from).getTime();
      const to = w.to ? new Date(w.to).getTime() : Number.POSITIVE_INFINITY;
      if (!Number.isFinite(from)) problems.push(`availability ${who}: start is not a date`);
      if (Number.isFinite(to) && to <= from) {
        problems.push(`availability ${who}: the window ends before it starts`);
      }
    }
  }
  return problems;
}

function StatusChip({ status, ar }: { status: DirectoryVersionStatus; ar: boolean }) {
  const meta = STATUS_META[status];
  return (
    <span
      className="inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-medium"
      style={{
        color: meta.color,
        background: `color-mix(in srgb, ${meta.color} 12%, transparent)`,
        border: `1px solid color-mix(in srgb, ${meta.color} 30%, transparent)`,
      }}
    >
      {ar ? meta.labelAr : meta.label}
    </span>
  );
}

function PersonSelect({
  value,
  onChange,
  people,
  disabled,
  label,
}: {
  value: string;
  onChange: (id: string) => void;
  people: Person[];
  disabled: boolean;
  label: string;
}) {
  const known = people.some((p) => p.id === value);
  return (
    <select
      aria-label={label}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value)}
      className="ast-focus h-8 min-w-0 flex-1 rounded-md px-1.5 text-[11px] disabled:opacity-70"
      style={{
        background: disabled ? "transparent" : "var(--surface-2)",
        border: "1px solid var(--border)",
        color: "var(--text-hi)",
      }}
    >
      {!known && <option value={value}>{value || "—"}</option>}
      {people.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name} · {p.role}
        </option>
      ))}
    </select>
  );
}

function SlotEditor({
  slot,
  people,
  editing,
  onChange,
  label,
  onRemove,
}: {
  slot: OwnerSlot;
  people: Person[];
  editing: boolean;
  onChange: (patch: Partial<OwnerSlot>) => void;
  label: string;
  onRemove?: () => void;
}) {
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <PersonSelect
        label={`${label} primary`}
        value={slot.primary}
        people={people}
        disabled={!editing}
        onChange={(id) => onChange({ primary: id })}
      />
      <ArrowRight
        className="h-3 w-3 shrink-0"
        strokeWidth={1.75}
        style={{ color: "var(--text-lo)" }}
      />
      <PersonSelect
        label={`${label} backup`}
        value={slot.backup}
        people={people}
        disabled={!editing}
        onChange={(id) => onChange({ backup: id })}
      />
      {editing && onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={`Remove ${label}`}
          className="ast-focus inline-flex h-8 w-8 items-center justify-center rounded-md"
          style={{ border: "1px solid var(--border)", color: "var(--status-friction)" }}
        >
          <Trash2 className="h-3 w-3" strokeWidth={1.75} />
        </button>
      )}
    </div>
  );
}

export function ServiceDirectoryPanel() {
  const locale = useAppStore((s) => s.locale);
  const ar = locale === "ar";
  const [payload, setPayload] = useState<DirectoryPayload | null>(null);
  const [draft, setDraft] = useState<OwnerDirectory | null>(null);
  const [note, setNote] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [newQueueType, setNewQueueType] = useState("it_kit");
  const [newQueueLocation, setNewQueueLocation] = useState("DXB");
  const [expandedVersion, setExpandedVersion] = useState<string | null>(null);
  const [absenceOwner, setAbsenceOwner] = useState("");
  const [absenceFrom, setAbsenceFrom] = useState("");
  const [absenceTo, setAbsenceTo] = useState("");
  const [absenceReason, setAbsenceReason] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/v1/admin/directory", { credentials: "same-origin" });
      const body = (await res.json()) as ApiEnvelope<DirectoryPayload>;
      if (!res.ok || !body.ok || !body.data) {
        throw new Error(body.error?.message ?? `Request failed (${res.status})`);
      }
      setPayload(body.data);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const people = useMemo(() => payload?.people ?? [], [payload]);
  const editing = draft !== null;
  const problems = useMemo(() => (draft ? localProblems(draft) : []), [draft]);

  const patchSlot = useCallback(
    (kind: "group" | "queue" | "step" | "duty", key: string, patch: Partial<OwnerSlot>) => {
      setDraft((prev) => {
        if (!prev) return prev;
        const next = cloneDirectory(prev);
        if (kind === "group") next.groupOwners[key] = { ...next.groupOwners[key], ...patch };
        if (kind === "queue") next.locationQueues[key] = { ...next.locationQueues[key], ...patch };
        if (kind === "step") next.stepOwners[key] = { ...next.stepOwners[key], ...patch };
        if (kind === "duty" && next.dutyContact)
          next.dutyContact = { ...next.dutyContact, ...patch };
        return next;
      });
    },
    [],
  );

  const removeSlot = useCallback((kind: "queue" | "step", key: string) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = cloneDirectory(prev);
      if (kind === "queue") delete next.locationQueues[key];
      if (kind === "step") delete next.stepOwners[key];
      return next;
    });
  }, []);

  const addQueue = useCallback(() => {
    const key = `${newQueueType}:${newQueueLocation}`;
    setDraft((prev) => {
      if (!prev) return prev;
      if (prev.locationQueues[key]) return prev;
      const next = cloneDirectory(prev);
      const first = people[0]?.id ?? "HRBP-1";
      const second = people.find((p) => p.id !== first)?.id ?? "HRBP-2";
      next.locationQueues[key] = {
        primary: first,
        backup: second,
        queue: `${newQueueType} · ${newQueueLocation}`,
      };
      return next;
    });
  }, [newQueueType, newQueueLocation, people]);

  /**
   * Availability is part of the directory, so an absence is added to the
   * working copy like any other change — it becomes a draft, needs a second
   * human, and rolls back with the rest of the version.
   */
  const addAbsence = useCallback(() => {
    if (!absenceOwner || !absenceFrom || !absenceReason.trim()) {
      setActionError(
        ar
          ? "اختر المالك وحدد تاريخ البداية وسبب الغياب."
          : "Choose the owner, the start date and why they are away.",
      );
      return;
    }
    setActionError(null);
    setDraft((prev) => {
      if (!prev) return prev;
      const next = cloneDirectory(prev);
      const windows = next.availability?.[absenceOwner] ?? [];
      next.availability = {
        ...(next.availability ?? {}),
        [absenceOwner]: [
          ...windows,
          {
            from: new Date(`${absenceFrom}T00:00:00Z`).toISOString(),
            to: absenceTo ? new Date(`${absenceTo}T23:59:59Z`).toISOString() : "",
            reason: absenceReason.trim(),
          },
        ],
      };
      return next;
    });
    setAbsenceFrom("");
    setAbsenceTo("");
    setAbsenceReason("");
  }, [absenceOwner, absenceFrom, absenceTo, absenceReason, ar]);

  const removeAbsence = useCallback((ownerId: string, index: number) => {
    setDraft((prev) => {
      if (!prev) return prev;
      const next = cloneDirectory(prev);
      const windows = [...(next.availability?.[ownerId] ?? [])];
      windows.splice(index, 1);
      next.availability = { ...(next.availability ?? {}) };
      if (windows.length === 0) delete next.availability[ownerId];
      else next.availability[ownerId] = windows;
      return next;
    });
  }, []);

  const createDraft = useCallback(async () => {
    if (!draft) return;
    if (!note.trim()) {
      setActionError(ar ? "اكتب سبب التغيير أولاً." : "Describe the change first.");
      return;
    }
    setBusy("create");
    setActionError(null);
    try {
      const res = await fetch("/api/v1/admin/directory", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ directory: draft, note }),
      });
      const body = (await res.json()) as ApiEnvelope<DirectoryVersion>;
      if (!res.ok || !body.ok)
        throw new Error(body.error?.message ?? `Request failed (${res.status})`);
      setDraft(null);
      setNote("");
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [draft, note, ar, load]);

  const act = useCallback(
    async (id: string, action: string, reason?: string) => {
      setBusy(`${id}:${action}`);
      setActionError(null);
      try {
        const res = await fetch(`/api/v1/admin/directory/${id}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, reason }),
        });
        const body = (await res.json()) as ApiEnvelope<DirectoryVersion>;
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

  const active = draft ?? payload?.active;
  const card = { background: "var(--surface-1)", border: "1px solid var(--border)" } as const;

  return (
    <div className="space-y-4">
      <header className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1
            className="flex items-center gap-2 text-[22px] font-semibold tracking-tight"
            style={{ color: "var(--text-hi)" }}
          >
            <Users className="h-5 w-5" strokeWidth={1.75} style={{ color: "var(--brand-400)" }} />
            {ar ? "دليل الخدمات" : "Service directory"}
          </h1>
          <p className="mt-1 max-w-[74ch] text-[12px]" style={{ color: "var(--text-mid)" }}>
            {ar
              ? "المسار قرار مُسجَّل: كل قائمة لها مالك أساسي وبديل مسمّى، وكل ارتداد يُدوَّن. التغييرات إصدارات لا تُعدّل المنشور، والاعتماد بأربع أعين."
              : "Routing is a recorded decision: every queue names a primary and a backup, and every fall-through is logged. Changes are immutable versions, approved by a second human."}
          </p>
        </div>
        <div className="flex items-center gap-2">
          {editing ? (
            <>
              <button
                type="button"
                onClick={() => {
                  setDraft(null);
                  setActionError(null);
                }}
                className="ast-focus inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium"
                style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
              >
                <X className="h-3.5 w-3.5" strokeWidth={1.75} />
                {ar ? "إلغاء" : "Discard"}
              </button>
              <button
                type="button"
                onClick={() => void createDraft()}
                disabled={busy !== null || problems.length > 0}
                className="ast-focus inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold disabled:opacity-50"
                style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
              >
                {busy === "create" ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={2} />
                ) : (
                  <Save className="h-3.5 w-3.5" strokeWidth={1.75} />
                )}
                {ar ? "حفظ كمسودة" : "Save as draft"}
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => payload && setDraft(cloneDirectory(payload.active))}
              disabled={!payload}
              className="ast-focus inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12px] font-semibold disabled:opacity-50"
              style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
            >
              <GitBranch className="h-3.5 w-3.5" strokeWidth={1.75} />
              {ar ? "تعديل الدليل" : "Edit directory"}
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
          </button>
        </div>
      </header>

      {editing && (
        <div className="rounded-[12px] p-3 space-y-2" style={card}>
          <label
            className="block text-[10px] uppercase tracking-wide"
            style={{ color: "var(--text-lo)" }}
          >
            {ar ? "سبب التغيير (مطلوب)" : "Reason for the change (required)"}
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={
                ar
                  ? "مثال: نقل قائمة تقنية المعلومات في أبوظبي إلى مالك جديد"
                  : "e.g. move the AUH IT counter to a new owner"
              }
              className="ast-focus mt-1 h-9 w-full rounded-full px-3 text-[12px] normal-case tracking-normal"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-hi)",
              }}
            />
          </label>
          {problems.length > 0 && (
            <ul className="text-[11px]" style={{ color: "var(--status-watch)" }}>
              {problems.map((p) => (
                <li key={p}>• {p}</li>
              ))}
            </ul>
          )}
          <p className="text-[10px]" style={{ color: "var(--text-lo)" }}>
            {ar
              ? "الحفظ ينشئ إصداراً مسودة فقط. النشر يتطلب اعتماد شخص ثانٍ."
              : "Saving creates a draft version only. Publishing needs a second human's approval."}
          </p>
        </div>
      )}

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
          {actionError}
        </div>
      )}

      {loading && (
        <div role="status" aria-label={ar ? "جارٍ التحميل" : "Loading"} className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-20 animate-pulse rounded-[12px]"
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

      {!loading && !error && payload && active && (
        <>
          <div
            className="flex flex-wrap items-center gap-2 rounded-[10px] p-2.5 text-[11px]"
            style={card}
          >
            <ShieldCheck
              className="h-3.5 w-3.5"
              strokeWidth={1.75}
              style={{ color: "var(--status-steady)" }}
            />
            <span className="font-mono" style={{ color: "var(--brand-400)" }}>
              {active.version}
            </span>
            <span style={{ color: "var(--text-lo)" }}>
              {ar ? "الحي" : "live"}:{" "}
              {payload.currentPublishedId ?? (ar ? "الافتراضي المشحون" : "shipped default")}
            </span>
            <span style={{ color: "var(--text-mid)" }}>
              {ar ? "الإصدارات" : "versions"}: {payload.versions.length}
            </span>
            {payload.validation.length > 0 ? (
              <span style={{ color: "var(--status-friction)" }}>
                {ar ? "تحقق:" : "validation:"} {payload.validation.join(" · ")}
              </span>
            ) : (
              <span style={{ color: "var(--status-steady)" }}>
                {ar ? "الدليل صالح" : "directory valid"}
              </span>
            )}
            {editing && (
              <span className="ms-auto" style={{ color: "var(--accent-500)" }}>
                {ar ? "وضع التعديل" : "editing"}
              </span>
            )}
          </div>

          <section className="rounded-[14px] p-4" style={card}>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
                {ar ? "توفر الملاك" : "Owner availability"}
              </h2>
              <span className="text-[10px]" style={{ color: "var(--text-lo)" }}>
                {ar
                  ? "أثناء الغياب يتولى البديل — والقرار مسجَّل."
                  : "While a primary is away, the named backup covers the queue — and the routing decision is recorded."}
              </span>
            </div>

            {Object.entries(active.availability ?? {}).length === 0 ? (
              <p className="mt-2 text-[11px]" style={{ color: "var(--text-mid)" }}>
                {ar
                  ? "لا يوجد غياب مسجَّل."
                  : "No absence recorded — every owner is at their desk."}
              </p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {Object.entries(active.availability ?? {}).flatMap(([ownerId, windows]) =>
                  windows.map((window, index) => {
                    const person = people.find((p) => p.id === ownerId);
                    return (
                      <li
                        key={`${ownerId}-${index}`}
                        className="flex flex-wrap items-center gap-2 rounded-md px-2.5 py-1.5 text-[11px]"
                        style={{ background: "var(--surface-0)", color: "var(--text-mid)" }}
                      >
                        <span style={{ color: "var(--text-hi)" }}>{person?.name ?? ownerId}</span>
                        <span className="tabular" style={{ color: "var(--text-lo)" }}>
                          {window.from ? window.from.slice(0, 10) : "—"} →{" "}
                          {window.to ? window.to.slice(0, 10) : "open-ended"}
                        </span>
                        <span
                          className="rounded-full px-2 py-0.5"
                          style={{
                            color: "var(--accent-500)",
                            background: "rgba(201,162,39,0.10)",
                            border: "1px solid rgba(201,162,39,0.28)",
                          }}
                        >
                          {window.reason}
                        </span>
                        {editing && (
                          <button
                            type="button"
                            onClick={() => removeAbsence(ownerId, index)}
                            aria-label={ar ? "حذف الغياب" : "Remove absence"}
                            className="ast-focus ms-auto inline-flex h-6 w-6 items-center justify-center rounded-md"
                            style={{
                              border: "1px solid var(--border)",
                              color: "var(--status-friction)",
                            }}
                          >
                            <Trash2 className="h-3 w-3" strokeWidth={1.75} />
                          </button>
                        )}
                      </li>
                    );
                  }),
                )}
              </ul>
            )}

            {editing && (
              <div className="mt-3 flex flex-wrap items-end gap-2">
                <label className="flex flex-col gap-1">
                  <span className="text-[10px]" style={{ color: "var(--text-lo)" }}>
                    {ar ? "المالك" : "Owner"}
                  </span>
                  <select
                    value={absenceOwner}
                    onChange={(e) => setAbsenceOwner(e.target.value)}
                    aria-label={ar ? "مالك الغائب" : "Absent owner"}
                    className="ast-focus h-8 rounded-md px-1.5 text-[11px]"
                    style={{
                      background: "var(--surface-2)",
                      border: "1px solid var(--border)",
                      color: "var(--text-hi)",
                    }}
                  >
                    <option value="">{ar ? "اختر…" : "Choose…"}</option>
                    {people.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name} · {p.role}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px]" style={{ color: "var(--text-lo)" }}>
                    {ar ? "من" : "From"}
                  </span>
                  <input
                    type="date"
                    value={absenceFrom}
                    onChange={(e) => setAbsenceFrom(e.target.value)}
                    aria-label={ar ? "تاريخ بداية الغياب" : "Absence start"}
                    className="ast-focus h-8 rounded-md px-1.5 text-[11px]"
                    style={{
                      background: "var(--surface-2)",
                      border: "1px solid var(--border)",
                      color: "var(--text-hi)",
                    }}
                  />
                </label>
                <label className="flex flex-col gap-1">
                  <span className="text-[10px]" style={{ color: "var(--text-lo)" }}>
                    {ar ? "إلى" : "To"}
                  </span>
                  <input
                    type="date"
                    value={absenceTo}
                    onChange={(e) => setAbsenceTo(e.target.value)}
                    aria-label={ar ? "تاريخ نهاية الغياب" : "Absence end"}
                    className="ast-focus h-8 rounded-md px-1.5 text-[11px]"
                    style={{
                      background: "var(--surface-2)",
                      border: "1px solid var(--border)",
                      color: "var(--text-hi)",
                    }}
                  />
                </label>
                <label className="flex min-w-[160px] flex-1 flex-col gap-1">
                  <span className="text-[10px]" style={{ color: "var(--text-lo)" }}>
                    {ar ? "السبب" : "Reason"}
                  </span>
                  <input
                    type="text"
                    value={absenceReason}
                    onChange={(e) => setAbsenceReason(e.target.value)}
                    placeholder={ar ? "إجازة سنوية" : "Annual leave"}
                    aria-label={ar ? "سبب الغياب" : "Absence reason"}
                    className="ast-focus h-8 rounded-md px-1.5 text-[11px]"
                    style={{
                      background: "var(--surface-2)",
                      border: "1px solid var(--border)",
                      color: "var(--text-hi)",
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={addAbsence}
                  className="ast-focus inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] font-semibold"
                  style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
                >
                  <Plus className="h-3 w-3" strokeWidth={2} />
                  {ar ? "إضافة غياب" : "Add absence"}
                </button>
              </div>
            )}
          </section>

          <section className="rounded-[14px] p-4" style={card}>
            <h2 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {ar ? "ملاك المجموعات" : "Group owners"}
            </h2>
            <div className="mt-2 grid gap-2 md:grid-cols-2">
              {Object.entries(active.groupOwners).map(([key, slot]) => (
                <div
                  key={key}
                  className="rounded-md p-2"
                  style={{ background: "var(--surface-0)" }}
                >
                  <div
                    className="mb-1 text-[11px] font-semibold"
                    style={{ color: "var(--text-hi)" }}
                  >
                    {key}
                  </div>
                  <SlotEditor
                    label={`group ${key}`}
                    slot={slot}
                    people={people}
                    editing={editing}
                    onChange={(patch) => patchSlot("group", key, patch)}
                  />
                </div>
              ))}
            </div>
          </section>

          <section className="rounded-[14px] p-4" style={card}>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
                {ar ? "قوائم المواقع" : "Location queues"}
              </h2>
              {editing && (
                <span className="ms-auto flex items-center gap-1.5">
                  <select
                    value={newQueueType}
                    onChange={(e) => setNewQueueType(e.target.value)}
                    aria-label={ar ? "نوع الطلب" : "Request type"}
                    className="ast-focus h-8 rounded-md px-1.5 text-[11px]"
                    style={{
                      background: "var(--surface-2)",
                      border: "1px solid var(--border)",
                      color: "var(--text-hi)",
                    }}
                  >
                    {payload.requestTypes.map((t) => (
                      <option key={t} value={t}>
                        {t}
                      </option>
                    ))}
                  </select>
                  <select
                    value={newQueueLocation}
                    onChange={(e) => setNewQueueLocation(e.target.value)}
                    aria-label={ar ? "الموقع" : "Location"}
                    className="ast-focus h-8 rounded-md px-1.5 text-[11px]"
                    style={{
                      background: "var(--surface-2)",
                      border: "1px solid var(--border)",
                      color: "var(--text-hi)",
                    }}
                  >
                    {payload.locations.map((l) => (
                      <option key={l} value={l}>
                        {l}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    onClick={addQueue}
                    className="ast-focus inline-flex h-8 items-center gap-1 rounded-md px-2 text-[11px] font-semibold"
                    style={{ border: "1px solid var(--border)", color: "var(--brand-400)" }}
                  >
                    <Plus className="h-3 w-3" strokeWidth={2} />
                    {ar ? "أضف" : "Add"}
                  </button>
                </span>
              )}
            </div>
            <div className="mt-2 space-y-1.5">
              {Object.entries(active.locationQueues).map(([key, slot]) => (
                <div
                  key={key}
                  className="rounded-md p-2"
                  style={{ background: "var(--surface-0)" }}
                >
                  <div className="mb-1 flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="font-mono" style={{ color: "var(--brand-400)" }}>
                      {key}
                    </span>
                    <span style={{ color: "var(--text-lo)" }}>{slot.queue}</span>
                  </div>
                  <SlotEditor
                    label={`queue ${key}`}
                    slot={slot}
                    people={people}
                    editing={editing}
                    onChange={(patch) => patchSlot("queue", key, patch)}
                    onRemove={() => removeSlot("queue", key)}
                  />
                </div>
              ))}
            </div>
          </section>

          <div className="grid gap-4 md:grid-cols-2">
            <section className="rounded-[14px] p-4" style={card}>
              <h2 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
                {ar ? "ملاك الخطوات الثابتة" : "Standing step owners"}
              </h2>
              <div className="mt-2 space-y-1.5">
                {Object.entries(active.stepOwners).map(([key, slot]) => (
                  <div
                    key={key}
                    className="rounded-md p-2"
                    style={{ background: "var(--surface-0)" }}
                  >
                    <div
                      className="mb-1 text-[11px] font-mono"
                      style={{ color: "var(--brand-400)" }}
                    >
                      {key}
                    </div>
                    <SlotEditor
                      label={`step ${key}`}
                      slot={slot}
                      people={people}
                      editing={editing}
                      onChange={(patch) => patchSlot("step", key, patch)}
                      onRemove={() => removeSlot("step", key)}
                    />
                  </div>
                ))}
              </div>
            </section>

            <section className="rounded-[14px] p-4" style={card}>
              <h2 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
                {ar ? "جهة الاتصال الاحتياطية والدوران" : "Duty contact & rotation"}
              </h2>
              {active.dutyContact && (
                <div className="mt-2 rounded-md p-2" style={{ background: "var(--surface-0)" }}>
                  <div
                    className="mb-1 text-[11px] font-semibold"
                    style={{ color: "var(--text-hi)" }}
                  >
                    {ar ? "الجهة الأخيرة" : "Terminal contact"}
                  </div>
                  <SlotEditor
                    label="duty contact"
                    slot={active.dutyContact}
                    people={people}
                    editing={editing}
                    onChange={(patch) => patchSlot("duty", "duty", patch)}
                  />
                </div>
              )}
              <div className="mt-2 space-y-1.5">
                {Object.entries(active.hrbpRotation).map(([who, backup]) => (
                  <div
                    key={who}
                    className="flex items-center gap-2 rounded-md p-2 text-[11px]"
                    style={{ background: "var(--surface-0)" }}
                  >
                    <span className="font-mono" style={{ color: "var(--text-hi)" }}>
                      {who}
                    </span>
                    <ArrowRight
                      className="h-3 w-3"
                      strokeWidth={1.75}
                      style={{ color: "var(--text-lo)" }}
                    />
                    <select
                      aria-label={`rotation backup for ${who}`}
                      value={backup}
                      disabled={!editing}
                      onChange={(e) =>
                        setDraft((prev) => {
                          if (!prev) return prev;
                          const next = cloneDirectory(prev);
                          next.hrbpRotation[who] = e.target.value;
                          return next;
                        })
                      }
                      className="ast-focus h-8 min-w-0 flex-1 rounded-md px-1.5 text-[11px] disabled:opacity-70"
                      style={{
                        background: editing ? "var(--surface-2)" : "transparent",
                        border: "1px solid var(--border)",
                        color: "var(--text-hi)",
                      }}
                    >
                      {people.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name} · {p.role}
                        </option>
                      ))}
                    </select>
                  </div>
                ))}
              </div>
              <p className="mt-2 text-[10px]" style={{ color: "var(--text-lo)" }}>
                {ar
                  ? "عند تجاوز مهلة الاستلام يُعاد توجيه التصعيد إلى البديل المسمّى، لا إلى «فريق الموارد البشرية»."
                  : 'When acknowledgement lapses, an escalation moves to the named backup, never to "the HR team".'}
              </p>
            </section>
          </div>

          <section className="rounded-[14px] p-4" style={card}>
            <h2
              className="flex items-center gap-2 text-[13px] font-semibold"
              style={{ color: "var(--text-hi)" }}
            >
              <RotateCcw
                className="h-3.5 w-3.5"
                strokeWidth={1.75}
                style={{ color: "var(--brand-400)" }}
              />
              {ar ? "الإصدارات" : "Versions"}
              <span className="text-[11px] font-normal" style={{ color: "var(--text-lo)" }}>
                {ar ? "المنشور لا يُعدّل" : "published is immutable"}
              </span>
            </h2>
            {payload.versions.length === 0 ? (
              <p className="mt-2 text-[11px]" style={{ color: "var(--text-mid)" }}>
                {ar
                  ? "لا إصدارات مُدارة بعد. الدليل الحي هو الافتراضي المشحون."
                  : "No administered versions yet. The live directory is the shipped default."}
              </p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {payload.versions.map((v) => {
                  const expanded = expandedVersion === v.id;
                  return (
                    <li
                      key={v.id}
                      className="rounded-md"
                      style={{
                        background: "var(--surface-0)",
                        border: "1px solid var(--border-soft)",
                      }}
                    >
                      <div className="flex flex-wrap items-center gap-2 p-2 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setExpandedVersion(expanded ? null : v.id)}
                          aria-expanded={expanded}
                          className="ast-focus inline-flex items-center gap-1.5 font-mono"
                          style={{ color: "var(--brand-400)" }}
                        >
                          {v.id}
                          <ChevronDown
                            className={`h-3 w-3 transition-transform ${expanded ? "rotate-180" : ""}`}
                            strokeWidth={2}
                          />
                        </button>
                        <span className="font-mono" style={{ color: "var(--text-mid)" }}>
                          {v.version}
                        </span>
                        <StatusChip status={v.status} ar={ar} />
                        <span
                          className="min-w-0 flex-1 truncate"
                          style={{ color: "var(--text-mid)" }}
                        >
                          {v.note}
                        </span>
                        <span style={{ color: "var(--text-lo)" }}>
                          {v.authorId}
                          {v.approverId ? ` → ${v.approverId}` : ""}
                        </span>
                        {v.status === "draft" && (
                          <button
                            type="button"
                            onClick={() => void act(v.id, "submit")}
                            disabled={busy !== null}
                            className="ast-focus h-7 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                            style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
                          >
                            {busy === `${v.id}:submit` ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : ar ? (
                              "إرسال"
                            ) : (
                              "Submit"
                            )}
                          </button>
                        )}
                        {v.status === "in_review" && (
                          <>
                            <button
                              type="button"
                              onClick={() => void act(v.id, "approve")}
                              disabled={busy !== null}
                              className="ast-focus h-7 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                              style={{
                                border: "1px solid var(--border)",
                                color: "var(--brand-400)",
                              }}
                            >
                              {busy === `${v.id}:approve` ? (
                                <Loader2 className="h-3 w-3 animate-spin" />
                              ) : ar ? (
                                "اعتماد"
                              ) : (
                                "Approve"
                              )}
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                void act(
                                  v.id,
                                  "reject",
                                  ar
                                    ? "مرفوض من مركز العمليات"
                                    : "rejected from Operations workspace",
                                )
                              }
                              disabled={busy !== null}
                              className="ast-focus h-7 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                              style={{
                                border: "1px solid var(--border)",
                                color: "var(--status-friction)",
                              }}
                            >
                              {ar ? "رفض" : "Reject"}
                            </button>
                          </>
                        )}
                        {v.status === "approved" && (
                          <button
                            type="button"
                            onClick={() => void act(v.id, "publish")}
                            disabled={busy !== null}
                            className="ast-focus h-7 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                            style={{ background: "var(--accent-500)", color: "var(--surface-0)" }}
                          >
                            {busy === `${v.id}:publish` ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : ar ? (
                              "نشر"
                            ) : (
                              "Publish"
                            )}
                          </button>
                        )}
                        {(v.status === "superseded" || v.status === "rolled_back") && (
                          <button
                            type="button"
                            onClick={() => void act(v.id, "rollback")}
                            disabled={busy !== null}
                            className="ast-focus h-7 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                            style={{
                              border: "1px solid var(--border)",
                              color: "var(--status-watch)",
                            }}
                          >
                            {busy === `${v.id}:rollback` ? (
                              <Loader2 className="h-3 w-3 animate-spin" />
                            ) : ar ? (
                              "استعادة"
                            ) : (
                              "Roll back"
                            )}
                          </button>
                        )}
                        {v.status === "published" && (
                          <span
                            className="inline-flex items-center gap-1 text-[10px]"
                            style={{ color: "var(--status-steady)" }}
                          >
                            <Check className="h-3 w-3" strokeWidth={2} />
                            {ar ? "حي" : "live"}
                          </span>
                        )}
                      </div>
                      {expanded && (
                        <div
                          className="border-t px-2 py-2 text-[10px]"
                          style={{ borderColor: "var(--border-soft)", color: "var(--text-mid)" }}
                        >
                          <div className="mb-1" style={{ color: "var(--text-lo)" }}>
                            {ar ? "السجل" : "History"} · {new Date(v.createdAt).toLocaleString()}
                          </div>
                          <ol className="space-y-0.5">
                            {v.history.map((h, i) => (
                              <li key={`${h.at}-${i}`} className="flex flex-wrap gap-x-2">
                                <span className="tabular" style={{ color: "var(--text-lo)" }}>
                                  {new Date(h.at).toLocaleTimeString()}
                                </span>
                                <span style={{ color: "var(--text-hi)" }}>{h.actor}</span>
                                <span>{h.action}</span>
                                <span style={{ color: "var(--text-lo)" }}>{h.detail}</span>
                              </li>
                            ))}
                          </ol>
                        </div>
                      )}
                    </li>
                  );
                })}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
