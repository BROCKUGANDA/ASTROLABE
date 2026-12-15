"use client";

/**
 * Handover Centre (flagship directive §9) — the client administrator's
 * workspace: ownership roster, training path, documentation index, live
 * readiness checks and the acceptance checklist that proves routine
 * administration needs no developer.
 *
 * Live checks call the real endpoints. Checklist sign-off, roster names and
 * training ticks are platform state now: they are read from and written to
 * /api/v1/admin/handover, which writes through the durable seam, and each
 * write is audited. They used to live in this browser's localStorage, which
 * made "handed over" a claim about one browser.
 */

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Database,
  FileText,
  GraduationCap,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Users,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import type { OpsSection } from "@/lib/ops/sections";

/* ── server-backed handover record ─────────────────────────────────────── */

interface SignOff {
  done: boolean;
  by: string;
  at: string | null;
}

interface HandoverState {
  roster: Record<string, string>;
  training: Record<string, boolean>;
  checklist: Record<string, SignOff>;
  updatedAt?: string | null;
  updatedBy?: string | null;
}

const EMPTY: HandoverState = { roster: {}, training: {}, checklist: {} };
const ENDPOINT = "/api/v1/admin/handover";

interface HandoverPatch {
  roster?: Record<string, string>;
  training?: Record<string, boolean>;
  checklist?: Record<string, boolean>;
}

async function readHandover(): Promise<HandoverState> {
  const res = await fetch(ENDPOINT, { credentials: "same-origin", cache: "no-store" });
  const body = (await res.json()) as {
    ok?: boolean;
    data?: HandoverState;
    error?: { message?: string };
  };
  if (!res.ok || body.ok === false || !body.data) {
    throw new Error(body.error?.message ?? `HTTP ${res.status}`);
  }
  return body.data;
}

async function writeHandover(patch: HandoverPatch): Promise<HandoverState> {
  const res = await fetch(ENDPOINT, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(patch),
  });
  const body = (await res.json()) as {
    ok?: boolean;
    data?: HandoverState;
    error?: { message?: string };
  };
  if (!res.ok || body.ok === false || !body.data) {
    throw new Error(body.error?.message ?? `HTTP ${res.status}`);
  }
  return body.data;
}

/* ── content ──────────────────────────────────────────────────────────── */

const OWNERSHIP_ROLES: { id: string; label: string; labelAr: string; hint: string }[] = [
  {
    id: "process",
    label: "Business process owner",
    labelAr: "مالك العملية",
    hint: "Owns the journey map and its approval.",
  },
  {
    id: "service",
    label: "Service owners",
    labelAr: "ملاك الخدمة",
    hint: "One primary + backup per queue, in the Service directory.",
  },
  {
    id: "platform",
    label: "Platform administrators",
    labelAr: "مديرو المنصة",
    hint: "Holds the admin key; four-eyes on every publish.",
  },
  {
    id: "policy",
    label: "Policy stewards",
    labelAr: "أمناء السياسات",
    hint: "Owns document accuracy, effective dates and translation review.",
  },
  {
    id: "security",
    label: "Security contact",
    labelAr: "جهة أمنية",
    hint: "Incident runbook owner; receives the audit-chain alert.",
  },
];

const TRAINING: {
  id: string;
  title: string;
  titleAr: string;
  audience: string;
  minutes: number;
  section: OpsSection;
  source: string;
}[] = [
  {
    id: "admin-onboarding",
    title: "Administrator onboarding",
    titleAr: "تهيئة المدير",
    audience: "New administrator",
    minutes: 20,
    section: "overview",
    source: "HANDOVER.md §1 · this checklist",
  },
  {
    id: "workflow",
    title: "Workflow administration",
    titleAr: "إدارة سير العمل",
    audience: "Process owner + platform admin",
    minutes: 30,
    section: "journeys",
    source: "HANDOVER.md §2",
  },
  {
    id: "policy",
    title: "Policy administration",
    titleAr: "إدارة السياسات",
    audience: "Policy steward",
    minutes: 25,
    section: "policies",
    source: "HANDOVER.md §3",
  },
  {
    id: "queues",
    title: "Service queue management",
    titleAr: "إدارة قوائم الخدمة",
    audience: "Service owner",
    minutes: 20,
    section: "queues",
    source: "HANDOVER.md §4",
  },
  {
    id: "incident",
    title: "Incident procedures",
    titleAr: "إجراءات الحوادث",
    audience: "Security contact + admin",
    minutes: 15,
    section: "governance",
    source: "ARCHITECTURE-INTEGRATIONS-SECURITY.md · incident response",
  },
];

const DOCS: { path: string; label: string; labelAr: string; covers: string }[] = [
  {
    path: "docs/enterprise/HANDOVER.md",
    label: "Administrator manual & handover",
    labelAr: "دليل المدير والتسليم",
    covers: "Daily routine, workflow/policy guides, training, sign-off checklist",
  },
  {
    path: "docs/enterprise/ARCHITECTURE-INTEGRATIONS-SECURITY.md",
    label: "Architecture, integrations & security",
    labelAr: "البنية والتكامل والأمن",
    covers: "API reference, RBAC matrix, data dictionary, backup, incident, release",
  },
  {
    path: "docs/enterprise/ACCEPTANCE.md",
    label: "Acceptance evidence matrix",
    labelAr: "مصفوفة أدلة القبول",
    covers: "Criterion-by-criterion status: working, simulated or not built",
  },
  {
    path: "README.md",
    label: "Product README",
    labelAr: "ملف المنتج",
    covers: "Run, deploy, what is real vs simulated, known issues",
  },
  {
    path: "SOLUTION_NOTE.md",
    label: "Solution note",
    labelAr: "مذكرة الحل",
    covers: "Problem, architecture, consent and human oversight in two pages",
  },
];

const CHECKLIST: {
  id: string;
  title: string;
  titleAr: string;
  detail: string;
  section: OpsSection;
}[] = [
  {
    id: "add-owner",
    title: "Add a service owner",
    titleAr: "أضف مالك خدمة",
    detail: "Create a draft, submit it, approve as a second human, publish it.",
    section: "directory",
  },
  {
    id: "update-sla",
    title: "Update an SLA",
    titleAr: "حدّث اتفاقية خدمة",
    detail: "Change a target or owner slot in a versioned draft and publish it.",
    section: "journeys",
  },
  {
    id: "publish-policy",
    title: "Publish an approved policy",
    titleAr: "انشر سياسة معتمدة",
    detail: "Take a document through review, approval and publication; confirm it becomes citable.",
    section: "policies",
  },
  {
    id: "create-journey",
    title: "Create a journey version",
    titleAr: "أنشئ إصدار رحلة",
    detail: "Edit the map in the workflow editor and create a draft version.",
    section: "journeys",
  },
  {
    id: "test-journey",
    title: "Test a journey",
    titleAr: "اختبر الرحلة",
    detail: "Run the simulation over the pack before submitting the draft.",
    section: "journeys",
  },
  {
    id: "publish-config",
    title: "Publish a configuration",
    titleAr: "انشر إعداداً",
    detail: "Approve as a second human and publish; the live map hot-swaps.",
    section: "journeys",
  },
  {
    id: "reassign",
    title: "Reassign a request",
    titleAr: "أعد إسناد طلب",
    detail: "Move a request to its backup owner and read the recorded path.",
    section: "queues",
  },
  {
    id: "resolve",
    title: "Resolve an exception",
    titleAr: "حل استثناء",
    detail: "Work a quarantined delivery or a dead-lettered job to a recorded outcome.",
    section: "queues",
  },
  {
    id: "audit",
    title: "Inspect the audit trail",
    titleAr: "افحص سجل التدقيق",
    detail: "Verify the hash chain and find one action by its actor and subject.",
    section: "governance",
  },
];

/* ── live checks ──────────────────────────────────────────────────────── */

type CheckState = "pass" | "warn" | "fail";

interface LiveCheck {
  id: string;
  label: string;
  labelAr: string;
  state: CheckState | "pending";
  detail: string;
}

async function readJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin" });
  const body = (await res.json()) as { ok?: boolean; data?: T; error?: { message?: string } };
  if (!res.ok || body.ok === false) throw new Error(body.error?.message ?? `HTTP ${res.status}`);
  return (body.data ?? body) as T;
}

function CheckRow({ check, ar }: { check: LiveCheck; ar: boolean }) {
  const color =
    check.state === "pass"
      ? "var(--status-steady)"
      : check.state === "warn"
        ? "var(--status-watch)"
        : check.state === "fail"
          ? "var(--status-friction)"
          : "var(--text-lo)";
  return (
    <li
      className="flex items-start gap-2 rounded-md p-2 text-[11px]"
      style={{ background: "var(--surface-0)" }}
    >
      <span className="mt-0.5 shrink-0" style={{ color }} aria-hidden="true">
        {check.state === "pending" ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
        ) : check.state === "pass" ? (
          <CheckCircle2 className="h-3.5 w-3.5" strokeWidth={1.75} />
        ) : (
          <AlertTriangle className="h-3.5 w-3.5" strokeWidth={1.75} />
        )}
      </span>
      <span className="min-w-0">
        <span className="font-medium" style={{ color: "var(--text-hi)" }}>
          {ar ? check.labelAr : check.label}
        </span>
        <span className="ms-2" style={{ color: "var(--text-mid)" }}>
          {check.detail}
        </span>
      </span>
    </li>
  );
}

/* ── main ─────────────────────────────────────────────────────────────── */

export function HandoverCentre({ onNavigate }: { onNavigate: (section: OpsSection) => void }) {
  const locale = useAppStore((s) => s.locale);
  const ar = locale === "ar";
  const [state, setState] = useState<HandoverState>(EMPTY);
  const [stateLoading, setStateLoading] = useState(true);
  const [stateError, setStateError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [checks, setChecks] = useState<LiveCheck[]>([
    {
      id: "health",
      label: "Health endpoint",
      labelAr: "نقطة الصحة",
      state: "pending",
      detail: "…",
    },
    { id: "ready", label: "Readiness", labelAr: "الجاهزية", state: "pending", detail: "…" },
    { id: "audit", label: "Audit chain", labelAr: "سلسلة التدقيق", state: "pending", detail: "…" },
    {
      id: "platform",
      label: "Platform snapshot",
      labelAr: "لقطة المنصة",
      state: "pending",
      detail: "…",
    },
    {
      id: "workflows",
      label: "Workflow registry",
      labelAr: "سجل سير العمل",
      state: "pending",
      detail: "…",
    },
    {
      id: "policies",
      label: "Policy registry",
      labelAr: "سجل السياسات",
      state: "pending",
      detail: "…",
    },
  ]);
  const [checking, setChecking] = useState(false);
  const [checkError, setCheckError] = useState<string | null>(null);

  // Load the handover record once; a failed load says so instead of
  // silently rendering an empty checklist as if nothing had been signed off.
  useEffect(() => {
    let cancelled = false;
    readHandover()
      .then((record) => {
        if (!cancelled) setState(record);
      })
      .catch((err: unknown) => {
        if (!cancelled) setStateError(err instanceof Error ? err.message : String(err));
      })
      .finally(() => {
        if (!cancelled) setStateLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const save = useCallback(async (patch: HandoverPatch) => {
    setSaving(true);
    setStateError(null);
    try {
      setState(await writeHandover(patch));
    } catch (err) {
      setStateError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, []);

  const update = useCallback((id: string, patch: Partial<LiveCheck>) => {
    setChecks((prev) => prev.map((c) => (c.id === id ? { ...c, ...patch } : c)));
  }, []);

  const runChecks = useCallback(async () => {
    setChecking(true);
    setCheckError(null);
    const jobs: Promise<void>[] = [
      readJson<{ status: string }>("/api/healthz")
        .then((d) => update("health", { state: "pass", detail: d.status }))
        .catch((e: unknown) =>
          update("health", { state: "fail", detail: e instanceof Error ? e.message : String(e) }),
        ),
      readJson<{ status: string; checks?: Record<string, unknown> }>("/api/readyz")
        .then((d) => update("ready", { state: "pass", detail: d.status }))
        .catch((e: unknown) =>
          update("ready", { state: "fail", detail: e instanceof Error ? e.message : String(e) }),
        ),
      readJson<{ integrity: { valid: boolean; length: number; brokenAt: number | null } }>(
        "/api/v1/admin/event-centre?limit=1",
      )
        .then((d) =>
          update("audit", {
            state: d.integrity.valid ? "pass" : d.integrity.length === 0 ? "warn" : "fail",
            detail: d.integrity.valid
              ? `${d.integrity.length} rows verified`
              : d.integrity.length === 0
                ? "empty chain"
                : `broken at #${d.integrity.brokenAt}`,
          }),
        )
        .catch((e: unknown) =>
          update("audit", { state: "fail", detail: e instanceof Error ? e.message : String(e) }),
        ),
      readJson<{
        release: { version: string; gitSha: string };
        environment: { persistence: string; asyncWorker: boolean };
        audit: { chainValid: boolean };
      }>("/api/v1/admin/platform")
        .then((d) =>
          update("platform", {
            state: d.audit.chainValid ? "pass" : "fail",
            detail: `v${d.release.version} · ${d.release.gitSha} · ${d.environment.persistence}`,
          }),
        )
        .catch((e: unknown) =>
          update("platform", { state: "fail", detail: e instanceof Error ? e.message : String(e) }),
        ),
      readJson<{ workflows: unknown[]; currentPublishedId: string | null }>(
        "/api/v1/admin/workflows",
      )
        .then((d) =>
          update("workflows", {
            state: "pass",
            detail: `${d.workflows.length} versions · live ${d.currentPublishedId ?? "pack map"}`,
          }),
        )
        .catch((e: unknown) =>
          update("workflows", {
            state: "fail",
            detail: e instanceof Error ? e.message : String(e),
          }),
        ),
      readJson<{ policies: unknown[]; retrievableNow: number }>("/api/v1/admin/policies")
        .then((d) =>
          update("policies", {
            state: "pass",
            detail: `${d.policies.length} chunks · ${d.retrievableNow} citable now`,
          }),
        )
        .catch((e: unknown) =>
          update("policies", { state: "fail", detail: e instanceof Error ? e.message : String(e) }),
        ),
    ];
    const results = await Promise.allSettled(jobs);
    const failed = results.filter((r) => r.status === "rejected").length;
    if (failed > 0) setCheckError(`${failed} check(s) could not complete`);
    setChecking(false);
  }, [update]);

  useEffect(() => {
    // Deferred so the first paint is not blocked by six network reads; the
    // lint rule against setState directly in an effect body is respected.
    queueMicrotask(() => {
      void runChecks();
    });
  }, [runChecks]);

  const passCount = checks.filter((c) => c.state === "pass").length;
  const doneCount = CHECKLIST.filter((c) => state.checklist[c.id]?.done).length;
  const trainingDone = TRAINING.filter((t) => state.training[t.id]).length;

  const setRoster = (id: string, value: string) => {
    // Optimistic on the field, reconciled by the server's answer.
    setState((prev) => ({ ...prev, roster: { ...prev.roster, [id]: value } }));
  };
  const commitRoster = (id: string, value: string) => {
    void save({ roster: { [id]: value } });
  };
  const toggleTraining = (id: string) => {
    void save({ training: { [id]: !state.training[id] } });
  };
  const setSignOff = (id: string, done: boolean) => {
    void save({ checklist: { [id]: done } });
  };
  const reset = () => {
    void save({
      roster: Object.fromEntries(Object.keys(state.roster).map((k) => [k, ""])),
      training: Object.fromEntries(Object.keys(state.training).map((k) => [k, false])),
      checklist: Object.fromEntries(Object.keys(state.checklist).map((k) => [k, false])),
    });
  };

  const card = {
    background: "var(--surface-1)",
    border: "1px solid var(--border)",
  } as const;

  return (
    <div className="space-y-4">
      <header className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1
            className="flex items-center gap-2 text-[22px] font-semibold tracking-tight"
            style={{ color: "var(--text-hi)" }}
          >
            <ClipboardCheck
              className="h-5 w-5"
              strokeWidth={1.75}
              style={{ color: "var(--brand-400)" }}
            />
            {ar ? "مركز التسليم" : "Handover Centre"}
          </h1>
          <p className="mt-1 max-w-[76ch] text-[12px]" style={{ color: "var(--text-mid)" }}>
            {ar
              ? "كل ما يحتاجه مدير العميل ليتسلّم المنصة: ملكية العمليات، التدريب، الوثائق، فحوص الحيوية، وقائمة القبول."
              : "Everything a client administrator needs to take the platform over: ownership, training, documentation, live checks and the acceptance checklist."}
          </p>
        </div>
        <span
          className="rounded-full px-2.5 py-1 text-[10px] font-medium"
          style={{
            color: "var(--accent-500)",
            border: "1px solid color-mix(in srgb, var(--accent-500) 30%, transparent)",
            background: "color-mix(in srgb, var(--accent-500) 10%, transparent)",
          }}
        >
          {ar ? "خطوات إدارية بشرية · بلا تدخل مطوّر" : "Human admin steps · no developer needed"}
        </span>
      </header>

      {/* 1. Ownership */}
      <section className="rounded-[14px] p-4" style={card}>
        <h2
          className="flex items-center gap-2 text-[13px] font-semibold"
          style={{ color: "var(--text-hi)" }}
        >
          <Users className="h-3.5 w-3.5" strokeWidth={1.75} style={{ color: "var(--brand-400)" }} />
          {ar ? "ملكية العمليات" : "Operational ownership"}
        </h2>
        <p className="mt-1 text-[11px]" style={{ color: "var(--text-mid)" }}>
          {ar
            ? "أسماء تُسجّل أثناء التسليم. محفوظة على الخادم عبر ASTROLABE وكل تغيير يُدقّق."
            : "Names recorded during handover. Stored server-side through ASTROLABE, and every change is audited."}
        </p>
        <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {OWNERSHIP_ROLES.map((role) => (
            <label
              key={role.id}
              className="rounded-md p-2 text-[11px]"
              style={{ background: "var(--surface-0)", border: "1px solid var(--border-soft)" }}
            >
              <span className="font-medium" style={{ color: "var(--text-hi)" }}>
                {ar ? role.labelAr : role.label}
              </span>
              <span className="mt-0.5 block text-[10px]" style={{ color: "var(--text-lo)" }}>
                {role.hint}
              </span>
              <input
                value={state.roster[role.id] ?? ""}
                onChange={(e) => setRoster(role.id, e.target.value)}
                onBlur={(e) => commitRoster(role.id, e.target.value)}
                disabled={stateLoading || saving}
                placeholder={ar ? "الاسم والدور" : "Name and role"}
                className="ast-focus mt-1.5 h-8 w-full rounded-md px-2 text-[11px]"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  color: "var(--text-hi)",
                }}
              />
            </label>
          ))}
        </div>
      </section>

      {/* 2. Live checks */}
      <section className="rounded-[14px] p-4" style={card}>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <h2
            className="flex items-center gap-2 text-[13px] font-semibold"
            style={{ color: "var(--text-hi)" }}
          >
            <ShieldCheck
              className="h-3.5 w-3.5"
              strokeWidth={1.75}
              style={{ color: "var(--status-steady)" }}
            />
            {ar ? "فحوص حية" : "Live readiness checks"}
            <span className="tabular text-[11px] font-normal" style={{ color: "var(--text-lo)" }}>
              {passCount}/{checks.length}
            </span>
          </h2>
          <button
            type="button"
            onClick={() => void runChecks()}
            disabled={checking}
            className="ast-focus inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium disabled:opacity-50"
            style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
          >
            <RefreshCw className={`h-3 w-3 ${checking ? "animate-spin" : ""}`} strokeWidth={1.75} />
            {ar ? "أعد الفحص" : "Re-run"}
          </button>
        </div>
        {checkError && (
          <p className="mt-2 text-[11px]" style={{ color: "var(--status-watch)" }}>
            {checkError}
          </p>
        )}
        <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
          {checks.map((check) => (
            <CheckRow key={check.id} check={check} ar={ar} />
          ))}
        </ul>
      </section>

      {/* 3. Training */}
      <section className="rounded-[14px] p-4" style={card}>
        <h2
          className="flex items-center gap-2 text-[13px] font-semibold"
          style={{ color: "var(--text-hi)" }}
        >
          <GraduationCap
            className="h-3.5 w-3.5"
            strokeWidth={1.75}
            style={{ color: "var(--brand-400)" }}
          />
          {ar ? "مسار التدريب" : "Training path"}
          <span className="tabular text-[11px] font-normal" style={{ color: "var(--text-lo)" }}>
            {trainingDone}/{TRAINING.length}
          </span>
        </h2>
        <ul className="mt-2 space-y-1.5">
          {TRAINING.map((t) => (
            <li
              key={t.id}
              className="flex flex-wrap items-center gap-2 rounded-md p-2 text-[11px]"
              style={{ background: "var(--surface-0)" }}
            >
              <input
                type="checkbox"
                checked={Boolean(state.training[t.id])}
                onChange={() => toggleTraining(t.id)}
                disabled={stateLoading || saving}
                aria-label={`${ar ? t.titleAr : t.title} ${ar ? "مكتمل" : "complete"}`}
                className="h-3.5 w-3.5 accent-[var(--brand-500)]"
              />
              <span
                className="font-medium"
                style={{
                  color: state.training[t.id] ? "var(--text-lo)" : "var(--text-hi)",
                  textDecoration: state.training[t.id] ? "line-through" : "none",
                }}
              >
                {ar ? t.titleAr : t.title}
              </span>
              <span style={{ color: "var(--text-lo)" }}>
                {t.audience} · {t.minutes} min · {t.source}
              </span>
              <button
                type="button"
                onClick={() => onNavigate(t.section)}
                className="ast-focus ms-auto inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[10px] font-semibold"
                style={{ border: "1px solid var(--border)", color: "var(--brand-400)" }}
              >
                <BookOpen className="h-3 w-3" strokeWidth={1.75} />
                {ar ? "تدرّب هنا" : "Practise here"}
              </button>
            </li>
          ))}
        </ul>
      </section>

      {/* 4. Documentation */}
      <section className="rounded-[14px] p-4" style={card}>
        <h2
          className="flex items-center gap-2 text-[13px] font-semibold"
          style={{ color: "var(--text-hi)" }}
        >
          <FileText
            className="h-3.5 w-3.5"
            strokeWidth={1.75}
            style={{ color: "var(--brand-400)" }}
          />
          {ar ? "الوثائق التشغيلية" : "Operational documentation"}
        </h2>
        <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
          {DOCS.map((d) => (
            <li
              key={d.path}
              className="rounded-md p-2 text-[11px]"
              style={{ background: "var(--surface-0)" }}
            >
              <div className="font-medium" style={{ color: "var(--text-hi)" }}>
                {ar ? d.labelAr : d.label}
              </div>
              <div className="font-mono text-[10px]" style={{ color: "var(--brand-400)" }}>
                {d.path}
              </div>
              <div className="mt-0.5" style={{ color: "var(--text-mid)" }}>
                {d.covers}
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* 5. Acceptance */}
      <section className="rounded-[14px] p-4" style={card}>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2
            className="flex items-center gap-2 text-[13px] font-semibold"
            style={{ color: "var(--text-hi)" }}
          >
            <ClipboardCheck
              className="h-3.5 w-3.5"
              strokeWidth={1.75}
              style={{ color: "var(--accent-500)" }}
            />
            {ar ? "قائمة القبول" : "Acceptance checklist"}
            <span className="tabular text-[11px] font-normal" style={{ color: "var(--text-lo)" }}>
              {doneCount}/{CHECKLIST.length}
            </span>
          </h2>
          <div className="flex items-center gap-2">
            {saving && (
              <span className="text-[10px]" style={{ color: "var(--text-lo)" }}>
                {ar ? "جارٍ الحفظ…" : "Saving…"}
              </span>
            )}
            <button
              type="button"
              onClick={reset}
              disabled={stateLoading || saving}
              className="ast-focus h-8 rounded-full px-3 text-[11px] font-medium disabled:opacity-50"
              style={{ border: "1px solid var(--border)", color: "var(--text-lo)" }}
            >
              {ar ? "مسح" : "Reset"}
            </button>
          </div>
        </div>
        <p className="mt-1 text-[11px]" style={{ color: "var(--text-mid)" }}>
          {ar
            ? "يفترض أن يكون مدير معتمد قادراً على إنجاز كل بند دون مطوّر. التوقيع يُسجَّل على الخادم باسم جلستك ووقت الخادم."
            : "An authorised administrator should be able to complete each item without a developer. Sign-off is recorded on the server under your session, stamped by the server clock."}
        </p>
        {stateError && (
          <p className="mt-1 text-[11px]" role="alert" style={{ color: "var(--status-friction)" }}>
            {stateError}
          </p>
        )}
        <ol className="mt-2 space-y-1.5">
          {CHECKLIST.map((item, i) => {
            const sign = state.checklist[item.id];
            const done = Boolean(sign?.done);
            return (
              <li
                key={item.id}
                className="flex flex-wrap items-start gap-2 rounded-md p-2 text-[11px]"
                style={{
                  background: "var(--surface-0)",
                  border: `1px solid ${done ? "color-mix(in srgb, var(--status-steady) 35%, transparent)" : "var(--border-soft)"}`,
                }}
              >
                <span className="tabular mt-0.5 font-mono" style={{ color: "var(--text-lo)" }}>
                  {String(i + 1).padStart(2, "0")}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="font-medium" style={{ color: "var(--text-hi)" }}>
                    {ar ? item.titleAr : item.title}
                  </span>
                  <span className="mt-0.5 block" style={{ color: "var(--text-mid)" }}>
                    {item.detail}
                  </span>
                  {done && sign?.at && (
                    <span
                      className="mt-0.5 block text-[10px] tabular"
                      style={{ color: "var(--status-steady)" }}
                    >
                      ✓ {sign.by || (ar ? "بدون اسم" : "unnamed")} ·{" "}
                      {new Date(sign.at).toLocaleString()}
                    </span>
                  )}
                </span>
                <button
                  type="button"
                  onClick={() => onNavigate(item.section)}
                  className="ast-focus inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[10px] font-semibold"
                  style={{ border: "1px solid var(--border)", color: "var(--brand-400)" }}
                >
                  {ar ? "افتح" : "Open"}
                </button>
                <label
                  className="inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[10px] font-semibold"
                  style={{
                    border: "1px solid var(--border)",
                    color: done ? "var(--status-steady)" : "var(--text-mid)",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={done}
                    onChange={(e) => setSignOff(item.id, e.target.checked)}
                    disabled={stateLoading || saving}
                    className="h-3 w-3 accent-[var(--status-steady)]"
                  />
                  {ar ? "تم" : "Done"}
                </label>
              </li>
            );
          })}
        </ol>
      </section>

      <div className="flex items-start gap-2 text-[10px]" style={{ color: "var(--text-lo)" }}>
        <Database className="mt-0.5 h-3 w-3 shrink-0" strokeWidth={1.75} />
        {ar
          ? "التوقيعات والأسماء محفوظة على الخادم عبر /api/v1/admin/handover، وكل تغيير يُضاف إلى سلسلة التدقيق."
          : "Sign-offs and names are stored server-side through /api/v1/admin/handover, and every change is appended to the audit chain."}
        {state.updatedAt && (
          <span className="tabular">
            · {ar ? "آخر تحديث" : "last write"} {new Date(state.updatedAt).toLocaleString()}
            {state.updatedBy ? ` (${state.updatedBy})` : ""}
          </span>
        )}
      </div>
    </div>
  );
}
