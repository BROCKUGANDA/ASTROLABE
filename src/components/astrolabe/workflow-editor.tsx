"use client";

/**
 * ASTROLABE — Visual workflow editor (§8B).
 *
 * A real editor over the same `JourneyStep[]` the engine runs — not a
 * mock. Edit target hours / owner group / dependencies / actor; see the
 * map rendered as a stage-grouped board; validate with the engine's own
 * lint; simulate band impact over the synthetic pack; then submit the
 * draft for the normal four-eyes flow. Publishing happens from the
 * registry, never from this panel directly.
 *
 * Undo/redo covers every edit. Changes are local until "Create draft".
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Plus,
  RotateCcw,
  RotateCw,
  Save,
  FlaskConical,
  Send,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import type { JourneyStep } from "@/lib/data/pack";

const OWNER_GROUPS = [
  "HR",
  "IT",
  "Learning",
  "Facilities",
  "Mobility",
  "Payroll",
  "Immigration",
] as const;
const ACTORS = ["employee", "owner", "system"] as const;
const JOURNEYS = ["onboarding", "mobility"] as const;

interface MapPayload {
  steps: JourneyStep[];
  mapVersion: string;
  publishedWorkflowId: string | null;
  publishedLabel: string | null;
}

interface SimResult {
  ok: boolean;
  error?: string;
  lint: {
    duplicateStepKeys: string[];
    unknownDependencies: { stepKey: string; dependsOn: string }[];
    missingTarget: string[];
    missingActor: string[];
    unresolvedPolicyRefs: { stepKey: string; ref: string }[];
    cycles: string[][];
    unreachable: string[];
  } | null;
  bandDistribution: Record<string, number>;
  employeesAssessed: number;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", ...init });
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

function cloneSteps(steps: JourneyStep[]): JourneyStep[] {
  return steps.map((s) => ({ ...s, dependsOn: [...s.dependsOn], policyRefs: [...s.policyRefs] }));
}

export function WorkflowEditor() {
  const locale = useAppStore((s) => s.locale);
  const ar = locale === "ar";
  const [steps, setSteps] = useState<JourneyStep[]>([]);
  const [past, setPast] = useState<JourneyStep[][]>([]);
  const [future, setFuture] = useState<JourneyStep[][]>([]);
  const [journey, setJourney] = useState<"onboarding" | "mobility">("onboarding");
  const [meta, setMeta] = useState<{
    mapVersion: string;
    publishedWorkflowId: string | null;
  } | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [label, setLabel] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [sim, setSim] = useState<SimResult | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const data = await fetchJson<MapPayload>("/api/v1/admin/workflows/map");
      setSteps(cloneSteps(data.steps));
      setMeta({ mapVersion: data.mapVersion, publishedWorkflowId: data.publishedWorkflowId });
      setPast([]);
      setFuture([]);
      setSim(null);
      setLoadError(null);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const apply = useCallback(
    (next: JourneyStep[]) => {
      setPast((p) => [...p.slice(-49), steps]);
      setFuture([]);
      setSteps(next);
      setSim(null);
    },
    [steps],
  );

  const undo = () => {
    if (past.length === 0) return;
    const prev = past[past.length - 1];
    setPast((p) => p.slice(0, -1));
    setFuture((f) => [steps, ...f]);
    setSteps(prev);
    setSim(null);
  };
  const redo = () => {
    if (future.length === 0) return;
    const [next, ...rest] = future;
    setFuture(rest);
    setPast((p) => [...p, steps]);
    setSteps(next);
    setSim(null);
  };

  const updateStep = (key: string, patch: Partial<JourneyStep>) => {
    apply(steps.map((s) => (s.key === key ? { ...s, ...patch } : s)));
  };

  const visible = useMemo(() => steps.filter((s) => s.journeyType === journey), [steps, journey]);
  const stages = useMemo(() => {
    const seen: string[] = [];
    for (const s of visible) if (!seen.includes(s.stage)) seen.push(s.stage);
    return seen;
  }, [visible]);
  const byStage = useMemo(() => {
    const m = new Map<string, JourneyStep[]>();
    for (const s of visible) {
      const list = m.get(s.stage) ?? [];
      list.push(s);
      m.set(s.stage, list);
    }
    return m;
  }, [visible]);
  const allKeys = useMemo(() => steps.map((s) => s.key), [steps]);

  const dirty = past.length > 0;

  const createDraft = async () => {
    setBusy("draft");
    setMessage(null);
    try {
      const created = await fetchJson<{ id: string }>("/api/v1/admin/workflows", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ label: label.trim() || `${journey} map edit`, steps }),
      });
      setMessage(
        ar
          ? `تم إنشاء المسودة ${created.id} — أرسلها للمراجعة من سجل سير العمل.`
          : `Draft ${created.id} created — submit it for review from the workflow registry.`,
      );
      setLabel("");
      setPast([]);
      setFuture([]);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const simulate = async () => {
    setBusy("sim");
    setMessage(null);
    try {
      const result = await fetchJson<SimResult>("/api/v1/admin/workflows/simulate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ steps }),
      });
      setSim(result);
    } catch (err) {
      setMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const dir = ar ? "rtl" : "ltr";

  if (loadError) {
    return (
      <div
        dir={dir}
        className="ast-box p-4 text-[13px]"
        style={{
          background: "var(--surface-0)",
          border: "1px solid var(--border)",
          color: "var(--text-mid)",
        }}
      >
        {ar ? "تعذّر تحميل الخريطة" : "Could not load the map"}: {loadError}
        <button className="ast-focus ms-2 underline" onClick={() => void load()}>
          {ar ? "إعادة المحاولة" : "Retry"}
        </button>
      </div>
    );
  }

  return (
    <section
      dir={dir}
      className="ast-box p-4 sm:p-5"
      style={{ background: "var(--surface-0)", border: "1px solid var(--border)" }}
    >
      <div className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h3 className="text-[15px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {ar ? "محرر الخريطة المرئي" : "Visual map editor"}
          </h3>
          <p className="text-[12px] mt-0.5" style={{ color: "var(--text-mid)" }}>
            {ar
              ? "حرّر الخطوات، تحقق بالمحاكاة، ثم أنشئ مسودة تمر عبر المراجعة الرباعية."
              : "Edit steps, validate by simulation, then create a draft that goes through four-eyes review."}
          </p>
          {meta && (
            <p className="text-[11px] mt-1 font-mono" style={{ color: "var(--text-lo)" }}>
              {meta.mapVersion}
              {meta.publishedWorkflowId
                ? ` · ${ar ? "منشور" : "live"}: ${meta.publishedWorkflowId}`
                : " · pack map"}
              {dirty ? ` · ${ar ? "تعديلات غير محفوظة" : "unsaved edits"}` : ""}
            </p>
          )}
        </div>
        <div className="flex items-center gap-2">
          <div
            className="inline-flex rounded-md overflow-hidden"
            style={{ border: "1px solid var(--border)" }}
          >
            {JOURNEYS.map((j) => (
              <button
                key={j}
                onClick={() => setJourney(j)}
                className="ast-focus h-9 px-3 text-[12px] font-medium"
                style={{
                  background: journey === j ? "var(--brand-500)" : "var(--surface-1)",
                  color: journey === j ? "var(--surface-0)" : "var(--text-mid)",
                }}
                aria-pressed={journey === j}
              >
                {j}
              </button>
            ))}
          </div>
          <button
            className="ast-focus h-9 w-9 inline-flex items-center justify-center rounded-md"
            style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
            onClick={undo}
            disabled={past.length === 0}
            aria-label={ar ? "تراجع" : "Undo"}
            title="Undo"
          >
            <RotateCcw className="w-4 h-4" strokeWidth={1.75} />
          </button>
          <button
            className="ast-focus h-9 w-9 inline-flex items-center justify-center rounded-md"
            style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
            onClick={redo}
            disabled={future.length === 0}
            aria-label={ar ? "إعادة" : "Redo"}
            title="Redo"
          >
            <RotateCw className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>
      </div>

      <div className="mt-4 space-y-3">
        {stages.map((stage) => (
          <div key={stage} className="rounded-md" style={{ background: "var(--surface-1)" }}>
            <button
              className="ast-focus w-full flex items-center gap-2 px-3 h-9 text-[12px] font-semibold uppercase tracking-wide"
              style={{ color: "var(--text-mid)" }}
              onClick={() => setExpanded(expanded === stage ? null : stage)}
              aria-expanded={expanded === stage}
            >
              {expanded === stage ? (
                <ChevronDown className="w-4 h-4" />
              ) : (
                <ChevronRight className="w-4 h-4" />
              )}
              {stage}
              <span className="font-mono text-[10px]" style={{ color: "var(--text-lo)" }}>
                {(byStage.get(stage) ?? []).length}
              </span>
            </button>
            {expanded === stage && (
              <ul className="px-3 pb-3 space-y-2">
                {(byStage.get(stage) ?? []).map((s) => (
                  <li
                    key={s.key}
                    className="p-2 rounded"
                    style={{ background: "var(--surface-0)", border: "1px solid var(--border)" }}
                  >
                    <div className="flex items-center gap-2 flex-wrap">
                      <code
                        className="text-[10px] font-mono px-1.5 py-0.5 rounded"
                        style={{ background: "var(--surface-1)", color: "var(--text-mid)" }}
                      >
                        {s.key}
                      </code>
                      <span className="text-[12px] font-medium" style={{ color: "var(--text-hi)" }}>
                        {ar ? s.labelAr : s.label}
                      </span>
                    </div>
                    <div className="mt-2 grid grid-cols-2 sm:grid-cols-4 gap-2 text-[11px]">
                      <label className="flex flex-col gap-0.5">
                        <span style={{ color: "var(--text-lo)" }}>
                          {ar ? "ساعات الهدف" : "Target hours"}
                        </span>
                        <input
                          type="number"
                          min={0}
                          className="ast-focus h-8 rounded px-2"
                          style={{
                            background: "var(--surface-1)",
                            border: "1px solid var(--border)",
                            color: "var(--text-hi)",
                          }}
                          value={s.targetHours}
                          onChange={(e) =>
                            updateStep(s.key, { targetHours: Number(e.target.value) || 0 })
                          }
                        />
                      </label>
                      <label className="flex flex-col gap-0.5">
                        <span style={{ color: "var(--text-lo)" }}>
                          {ar ? "مجموعة المالك" : "Owner group"}
                        </span>
                        <select
                          className="ast-focus h-8 rounded px-2"
                          style={{
                            background: "var(--surface-1)",
                            border: "1px solid var(--border)",
                            color: "var(--text-hi)",
                          }}
                          value={s.ownerGroup}
                          onChange={(e) =>
                            updateStep(s.key, {
                              ownerGroup: e.target.value as JourneyStep["ownerGroup"],
                            })
                          }
                        >
                          {OWNER_GROUPS.map((g) => (
                            <option key={g} value={g}>
                              {g}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="flex flex-col gap-0.5">
                        <span style={{ color: "var(--text-lo)" }}>{ar ? "الفاعل" : "Actor"}</span>
                        <select
                          className="ast-focus h-8 rounded px-2"
                          style={{
                            background: "var(--surface-1)",
                            border: "1px solid var(--border)",
                            color: "var(--text-hi)",
                          }}
                          value={s.actor}
                          onChange={(e) =>
                            updateStep(s.key, { actor: e.target.value as JourneyStep["actor"] })
                          }
                        >
                          {ACTORS.map((a) => (
                            <option key={a} value={a}>
                              {a}
                            </option>
                          ))}
                        </select>
                      </label>
                      <label className="flex flex-col gap-0.5">
                        <span style={{ color: "var(--text-lo)" }}>
                          {ar ? "يعتمد على" : "Depends on"}
                        </span>
                        <select
                          multiple
                          className="ast-focus h-16 rounded px-2 text-[10px]"
                          style={{
                            background: "var(--surface-1)",
                            border: "1px solid var(--border)",
                            color: "var(--text-hi)",
                          }}
                          value={s.dependsOn}
                          onChange={(e) =>
                            updateStep(s.key, {
                              dependsOn: Array.from(e.target.selectedOptions).map((o) => o.value),
                            })
                          }
                        >
                          {allKeys
                            .filter((k) => k !== s.key)
                            .map((k) => (
                              <option key={k} value={k}>
                                {k}
                              </option>
                            ))}
                        </select>
                      </label>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </div>
        ))}
      </div>

      <div className="mt-4 flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-[11px]" style={{ color: "var(--text-lo)" }}>
          {ar ? "اسم المسودة" : "Draft label"}
          <input
            className="ast-focus h-9 rounded px-2 text-[12px]"
            style={{
              background: "var(--surface-1)",
              border: "1px solid var(--border)",
              color: "var(--text-hi)",
              minWidth: 220,
            }}
            value={label}
            placeholder={ar ? "مثال: ضبط هدف خطوة التأشيرة" : "e.g. Retune visa step target"}
            onChange={(e) => setLabel(e.target.value)}
          />
        </label>
        <button
          className="ast-focus inline-flex items-center gap-2 h-9 px-4 rounded-md text-[12px] font-medium"
          style={{ border: "1px solid var(--border)", color: "var(--text-hi)" }}
          onClick={simulate}
          disabled={busy !== null}
        >
          <FlaskConical className="w-4 h-4" strokeWidth={1.75} />
          {busy === "sim" ? (ar ? "جارٍ…" : "Simulating…") : ar ? "محاكاة" : "Simulate"}
        </button>
        <button
          className="ast-focus inline-flex items-center gap-2 h-9 px-4 rounded-md text-[12px] font-semibold"
          style={{
            background: "var(--brand-500)",
            color: "var(--surface-0)",
            border: "1px solid var(--brand-500)",
            opacity: dirty || label ? 1 : 0.6,
          }}
          onClick={createDraft}
          disabled={busy !== null}
        >
          {dirty ? (
            <Save className="w-4 h-4" strokeWidth={1.75} />
          ) : (
            <Plus className="w-4 h-4" strokeWidth={1.75} />
          )}
          {busy === "draft"
            ? ar
              ? "جارٍ الإنشاء…"
              : "Creating…"
            : ar
              ? "إنشاء مسودة"
              : "Create draft"}
        </button>
        <button
          className="ast-focus inline-flex items-center gap-2 h-9 px-3 rounded-md text-[11px]"
          style={{ color: "var(--text-mid)" }}
          onClick={() => void load()}
        >
          <RotateCw className="w-3.5 h-3.5" strokeWidth={1.75} /> {ar ? "إعادة التحميل" : "Reload"}
        </button>
      </div>

      {message && (
        <p
          className="mt-3 text-[12px] flex items-center gap-2"
          style={{ color: "var(--text-mid)" }}
          role="status"
        >
          <Send className="w-3.5 h-3.5" strokeWidth={1.75} /> {message}
        </p>
      )}

      {sim && (
        <div
          className="mt-3 p-3 rounded-md text-[12px]"
          style={{
            background: "var(--surface-1)",
            border: `1px solid ${sim.ok ? "var(--border)" : "var(--destructive, #dc2626)"}`,
          }}
        >
          <div className="font-semibold" style={{ color: "var(--text-hi)" }}>
            {sim.ok
              ? ar
                ? "المحاكاة نجحت"
                : "Simulation passed"
              : ar
                ? "المحاكاة فشلت"
                : "Simulation failed"}
            {" · "}
            {sim.employeesAssessed} {ar ? "موظف" : "employees"}
          </div>
          {sim.error && (
            <div className="mt-1" style={{ color: "var(--destructive, #dc2626)" }}>
              {sim.error}
            </div>
          )}
          {sim.lint &&
            (sim.lint.cycles.length > 0 ||
              sim.lint.unknownDependencies.length > 0 ||
              sim.lint.duplicateStepKeys.length > 0) && (
              <ul className="mt-1 list-disc ps-4" style={{ color: "var(--text-mid)" }}>
                {sim.lint.cycles.length > 0 && (
                  <li>
                    {ar ? "دورات" : "Cycles"}:{" "}
                    {sim.lint.cycles.map((c) => c.join(" → ")).join(" | ")}
                  </li>
                )}
                {sim.lint.unknownDependencies.length > 0 && (
                  <li>
                    {ar ? "تبعيات غير معروفة" : "Unknown deps"}:{" "}
                    {sim.lint.unknownDependencies
                      .map((d) => `${d.stepKey}→${d.dependsOn}`)
                      .join(", ")}
                  </li>
                )}
                {sim.lint.duplicateStepKeys.length > 0 && (
                  <li>
                    {ar ? "مفاتيح مكررة" : "Duplicate keys"}:{" "}
                    {sim.lint.duplicateStepKeys.join(", ")}
                  </li>
                )}
              </ul>
            )}
          {Object.keys(sim.bandDistribution).length > 0 && (
            <div className="mt-1" style={{ color: "var(--text-mid)" }}>
              {Object.entries(sim.bandDistribution)
                .map(([band, n]) => `${band}: ${n}`)
                .join(" · ")}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
