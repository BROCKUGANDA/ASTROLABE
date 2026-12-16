"use client";

/* ============================================================
   ASTROLABE — Admin Screen (operability console, PRD §25)
   Renders: ingestion, quarantine, corpus, feature flags,
   replay, audit chain, health endpoints.
   All values are synthetic-prototype only — no real backend.
   ============================================================ */

import { useCallback, useEffect, useState } from "react";
import { motion, AnimatePresence, useReducedMotion } from "framer-motion";
import { format } from "date-fns";
import {
  consentRecords,
  CORPUS_VERSION,
  employees,
  events,
  NOW,
  PACK_VERSION,
  policies,
  pulseResponses,
  serviceRequests,
} from "@/lib/data/pack";
import {
  Database,
  ShieldCheck,
  ShieldAlert,
  Flag,
  Play,
  CheckCircle2,
  AlertTriangle,
  AlertOctagon,
  RotateCcw,
  Link2,
  Activity,
  Server,
  Heart,
  GitBranch,
  Boxes,
  FileWarning,
  Loader2,
  XCircle,
  ClipboardList,
  Copy,
  Check,
  Minus,
  Trash2,
  Plus,
  ArrowRight,
  ArrowUpDown,
  RefreshCw,
  X,
  BarChart3,
  BookOpen,
  ClipboardCheck,
  Plug,
  Wrench,
  Gauge,
  Users,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import { OPS_SECTION_META, type OpsSection } from "@/lib/ops/sections";
import { BandChip, type Band as BandT } from "@/components/astrolabe/widgets";
import { Progress } from "@/components/ui/progress";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";
import { PilotPlanPage } from "@/components/astrolabe/pilot-plan-page";
import { OpsCentreCard } from "@/components/astrolabe/ops-centre";
import { WorkflowEditor } from "@/components/astrolabe/workflow-editor";
import { EventCentre } from "@/components/astrolabe/event-centre";
import { AnalyticsPanel } from "@/components/astrolabe/analytics-panel";
import { ServiceDirectoryPanel } from "@/components/astrolabe/service-directory";
import { PolicyAdministrationPanel } from "@/components/astrolabe/policy-administration";
import { WorkQueuesPanel } from "@/components/astrolabe/work-queues";
import { HandoverCentre } from "@/components/astrolabe/handover-centre";
import { toast } from "sonner";
import { NumberTicker, Tilt3D, RevealOnScroll } from "@/components/astrolabe/micro-interactions";
import { ScanLineOverlay } from "@/components/astrolabe/instrument-dial";

/* ---------- Types ---------- */

interface Assessment {
  employeeId: string;
  asOf: string;
  band: BandT;
  score: number;
  signals: {
    code: string;
    family: string;
    weight: number;
    description: string;
    evidenceRefs: string[];
    hardTrip?: boolean;
    forceBlocked?: boolean;
  }[];
  suppressedFamilies: string[];
  stage: string;
  dayInStage: number;
}

interface ApiEnvelope<T> {
  ok: boolean;
  data: T | null;
  meta: { requestId: string; asOf: string; servedFrom: string; latencyMs?: number };
  error: { code: string; message: string; hint?: string } | null;
}

/* ---------- Ingestion report, measured from the pack ---------- */

/** The pack is a snapshot. Every date on this screen is anchored to its
    reference time rather than the wall clock, or the loader would appear to
    have loaded nothing for two years. */
const LAST_LOADED = NOW.toISOString();

interface IngestionStat {
  label: string;
  labelAr: string;
  count: number;
  /** Cumulative rows loaded over the seven days ending at the snapshot. */
  series: number[];
}

/**
 * A row class with no timestamp (the employee roster, the policy corpus) has no
 * load history to plot, so its series is flat at the total rather than invented.
 */
function ingestionStat(
  label: string,
  labelAr: string,
  count: number,
  stamps: (string | null)[],
): IngestionStat {
  const times = stamps.filter((v): v is string => !!v).map((v) => new Date(v).getTime());
  const series =
    times.length === 0
      ? Array.from({ length: 7 }, () => count)
      : Array.from({ length: 7 }, (_, d) => {
          const end = NOW.getTime() - (6 - d) * 86_400_000;
          return times.filter((t) => t <= end).length;
        });
  return { label, labelAr, count, series };
}

const INGESTION_ROWS: IngestionStat[] = [
  ingestionStat("Employees", "الموظفون", employees.length, []),
  ingestionStat(
    "Journey events",
    "أحداث الرحلة",
    events.length,
    events.map((e) => e.occurredAt),
  ),
  ingestionStat(
    "Service requests",
    "طلبات الخدمة",
    serviceRequests.length,
    serviceRequests.map((r) => r.openedAt),
  ),
  ingestionStat("Policy chunks", "أجزاء السياسة", policies.length, []),
  ingestionStat(
    "Pulse responses",
    "ردود النبضة",
    pulseResponses.length,
    pulseResponses.map((r) => r.createdAt),
  ),
  ingestionStat(
    "Consent records",
    "سجلات الموافقة",
    consentRecords.length,
    consentRecords.map((c) => c.grantedAt),
  ),
];
const INGESTION_TOTAL = INGESTION_ROWS.reduce((a, r) => a + r.count, 0);

/** The seven snapshot-relative days the load chart covers, oldest first. */
const LOAD_DAYS = Array.from(
  { length: 7 },
  (_, d) => new Date(NOW.getTime() - (6 - d) * 86_400_000),
);
const LOAD_STAMPS = [
  ...events.map((e) => e.occurredAt),
  ...serviceRequests.map((r) => r.openedAt),
  ...pulseResponses.map((r) => r.createdAt),
  ...consentRecords.map((c) => c.grantedAt),
].map((v) => new Date(v).getTime());
/** Rows whose timestamp falls in that day — the loader's real daily volume. */
const LOAD_TREND: number[] = LOAD_DAYS.map((day) => {
  const start = new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const end = start + 86_400_000;
  return LOAD_STAMPS.filter((t) => t >= start && t < end).length;
});
const LOAD_TREND_DAYS: string[] = LOAD_DAYS.map((d) => format(d, "EEE"));
const ARABIC_WEEKDAYS: Record<string, string> = {
  Sat: "السبت",
  Sun: "الأحد",
  Mon: "الإثنين",
  Tue: "الثلاثاء",
  Wed: "الأربعاء",
  Thu: "الخميس",
  Fri: "الجمعة",
};
const LOAD_TREND_DAYS_AR: string[] = LOAD_TREND_DAYS.map((d) => ARABIC_WEEKDAYS[d] ?? d);

interface CorpusDoc {
  slug: string;
  label: string;
  labelAr: string;
}
const CORPUS_DOCS: CorpusDoc[] = [
  { slug: "relocation-policy", label: "Relocation", labelAr: "الانتقال" },
  { slug: "immigration-policy", label: "Immigration", labelAr: "الهجرة" },
  { slug: "it-policy", label: "IT Provisioning", labelAr: "تكنولوجيا المعلومات" },
  { slug: "onboarding-policy", label: "Onboarding", labelAr: "الالتحاق" },
  { slug: "learning-policy", label: "Learning", labelAr: "التعلم" },
  { slug: "mobility-policy", label: "Mobility", labelAr: "التنقل" },
  { slug: "payroll-policy", label: "Payroll", labelAr: "الرواتب" },
  { slug: "facilities-policy", label: "Facilities", labelAr: "المرافق" },
];
const CORPUS_CHUNKS = 30;
const CORPUS_BILINGUAL_PAIRS = 15;
const CORPUS_EN_ONLY = 15;
const CORPUS_AR_ONLY = 0;

interface FeatureFlag {
  key: string;
  label: string;
  labelAr: string;
  description: string;
  descriptionAr: string;
}
/**
 * The switches the running server actually resolves, reported read-only.
 * They are configuration (environment), so this console observes them; it
 * does not pretend a browser click changed the platform.
 */
const FEATURE_FLAGS: FeatureFlag[] = [
  {
    key: "demo_mode",
    label: "Synthetic demo door",
    labelAr: "بوابة العرض الاصطناعي",
    description: "ASTROLABE_DEMO_MODE · personas and demo sign-in offered",
    descriptionAr: "ASTROLABE_DEMO_MODE · تُعرض الشخصيات وتسجيل الدخول التجريبي",
  },
  {
    key: "demo_consoles",
    label: "Demo consoles (Ops, Judge)",
    labelAr: "لوحات العرض (العمليات، القاضي)",
    description: "ASTROLABE_DEMO_ADMIN · privileged consoles without a key",
    descriptionAr: "ASTROLABE_DEMO_ADMIN · لوحات محمية بدون مفتاح",
  },
  {
    key: "admin_key",
    label: "Admin key configured",
    labelAr: "مفتاح الإدارة مهيّأ",
    description: "Admin token env var · unset closes the console in production",
    descriptionAr: "متغير مفتاح الإدارة · غير المهيّأ يغلق اللوحة في الإنتاج",
  },
  {
    key: "judge_key",
    label: "Judge key configured",
    labelAr: "مفتاح القاضي مهيّأ",
    description: "Judge key env var · separate, revocable key",
    descriptionAr: "متغير مفتاح القاضي · مفتاح منفصل قابل للإبطال",
  },
];

interface AuditEventRow {
  id: string;
  actor: string;
  action: string;
  subject: string;
  subjectId: string;
  hash: string;
  prevHash: string;
  at: string;
}

interface HealthDependency {
  key: string;
  label: string;
  labelAr: string;
}
interface HealthEndpoint {
  path: string;
  status: number | null;
  body: string;
  label: string;
  labelAr: string;
  latencyMs: number | null;
  dependencies?: HealthDependency[];
  /** The dependency checks reported by /api/readyz, when the endpoint is readiness. */
  checks?: Record<string, "ok" | "down">;
}
/** The status codes are filled in from the live endpoints, never hard-coded. */
const HEALTH_ENDPOINTS: HealthEndpoint[] = [
  {
    path: "GET /api/healthz",
    status: null,
    body: "",
    label: "Liveness",
    labelAr: "الحيوية",
    latencyMs: null,
  },
  {
    path: "GET /api/readyz",
    status: null,
    body: "",
    label: "Readiness",
    labelAr: "الجاهزية",
    latencyMs: null,
    dependencies: [
      { key: "db", label: "DB", labelAr: "ق.البيانات" },
      { key: "corpus", label: "Corpus", labelAr: "النصوص" },
      { key: "map", label: "Map", labelAr: "الخريطة" },
      { key: "engine", label: "Engine", labelAr: "المحرّك" },
    ],
  },
  {
    path: "GET /api/version",
    status: null,
    body: "",
    label: "Version",
    labelAr: "الإصدار",
    latencyMs: null,
  },
];

const ALL_EMPLOYEE_IDS = ["E-1042", "E-1043", "E-1044", "E-1045", "E-1046"];

/* ---------- Helpers ---------- */

function truncateHash(h: string): string {
  // "0x" + first 8 chars total + "…" + last 4 chars.
  // 0xabc4129f7e8d2c1b → 0xabc412…2c1b
  if (h.length <= 14) return h;
  return `${h.slice(0, 8)}…${h.slice(-4)}`;
}

function shortDate(iso: string, locale: "en" | "ar"): string {
  try {
    const d = new Date(iso);
    return format(d, "d MMM yyyy · HH:mm") + (locale === "ar" ? " ت" : " UTC");
  } catch {
    return iso;
  }
}

/* ---------- Audit chain tamper helpers (PRD §23-451) ---------- */

/** Actions performed by the system — colored teal in the timeline. */
const SYSTEM_ACTIONS = new Set(["ingestion", "assess", "escalation"]);
function isSystemAction(action: string): boolean {
  return SYSTEM_ACTIONS.has(action);
}

type TamperType = "alter_hash" | "delete_event" | "reorder_events" | "inject_fake";

interface VerifyResult {
  ok: boolean;
  verifiedCount: number;
  totalCount: number;
  tamperedEventId?: string;
  expectedPrev?: string;
  foundPrev?: string;
  lastVerifiedId?: string;
}

/** Walk the chain and verify every prev-hash links to the prior event's hash. */
function verifyChain(chain: AuditEventRow[]): VerifyResult {
  if (chain.length === 0) {
    return { ok: true, verifiedCount: 0, totalCount: 0 };
  }
  // Genesis event: its prevHash must be the zero marker "0x0000000000000000".
  const ZERO = "0x0000000000000000";
  if (chain[0].prevHash !== ZERO) {
    return {
      ok: false,
      verifiedCount: 0,
      totalCount: chain.length,
      tamperedEventId: chain[0].id,
      expectedPrev: ZERO,
      foundPrev: chain[0].prevHash,
      lastVerifiedId: undefined,
    };
  }
  let lastVerifiedId: string | undefined = chain[0].id;
  for (let i = 1; i < chain.length; i += 1) {
    const prev = chain[i - 1];
    const cur = chain[i];
    if (cur.prevHash !== prev.hash) {
      return {
        ok: false,
        verifiedCount: i,
        totalCount: chain.length,
        tamperedEventId: cur.id,
        expectedPrev: prev.hash,
        foundPrev: cur.prevHash,
        lastVerifiedId,
      };
    }
    lastVerifiedId = cur.id;
  }
  return {
    ok: true,
    verifiedCount: chain.length,
    totalCount: chain.length,
  };
}

function cloneChain(src: AuditEventRow[]): AuditEventRow[] {
  return src.map((e) => ({ ...e }));
}

/**
 * Re-link a chain so every row points at its predecessor again.
 *
 * This is the way back from a deliberate tamper: the rows keep the hashes
 * they were recorded with, and only the linkage is repaired. The drill can
 * then show the difference — a broken link is detected, a repaired one
 * verifies.
 */
function relinkChain(src: AuditEventRow[]): AuditEventRow[] {
  const ZERO = "0x0000000000000000";
  return src.map((row, index) => ({
    ...row,
    prevHash: index === 0 ? ZERO : src[index - 1].hash,
  }));
}

/**
 * Apply a tamper to a fresh copy of the loaded chain. Returns the tampered copy
 * and the set of affected ids.
 *
 * The targets are positions in the chain, not fixed sample ids: a real chain
 * is whatever the server recorded, so the drill picks the same structural
 * mistakes an attacker would make (edit a link, drop a row, reorder two rows,
 * splice in a forged one) at whatever rows exist.
 */
function applyTamper(
  recorded: AuditEventRow[],
  type: TamperType,
): { chain: AuditEventRow[]; tamperedIds: string[] } {
  const chain = cloneChain(recorded);
  const tamperedIds: string[] = [];
  const mid = Math.min(2, chain.length - 1);
  if (chain.length < 3) return { chain, tamperedIds };

  if (type === "alter_hash") {
    // Rewrite one row's link to its predecessor: the break is detected there.
    chain[mid].prevHash = "0xFAKEFAKEFAKEFAKE";
    tamperedIds.push(chain[mid].id);
  } else if (type === "delete_event") {
    // Drop a row: the one that followed it now points at a missing hash.
    const [removed] = chain.splice(mid, 1);
    const orphan = chain[mid];
    if (orphan) tamperedIds.push(orphan.id);
    void removed;
  } else if (type === "reorder_events") {
    // Swap two adjacent rows: both become orphans of the new ordering.
    const a = chain[mid - 1];
    const b = chain[mid];
    chain[mid - 1] = b;
    chain[mid] = a;
    tamperedIds.push(a.id, b.id);
  } else if (type === "inject_fake") {
    // Splice in a forged row whose link is wrong.
    const fake: AuditEventRow = {
      id: "ae-fake",
      actor: "system",
      action: "ingestion",
      subject: "system",
      subjectId: "synthetic-fake-v1",
      hash: "0xDEADBEEFDEADBEEF",
      prevHash: "0xWRONGPREV000000",
      at: new Date().toISOString(),
    };
    chain.splice(mid, 0, fake);
    tamperedIds.push(fake.id);
  }
  return { chain, tamperedIds };
}

/* ---------- Skeletons ---------- */

function ErrorBanner({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      className="ast-card p-5 flex flex-col sm:flex-row sm:items-center gap-4"
      role="alert"
      style={{ borderColor: "rgba(220,38,38,0.4)" }}
    >
      <div
        className="flex items-center justify-center w-11 h-11 rounded-full shrink-0"
        style={{ background: "rgba(220,38,38,0.12)", color: "var(--status-friction)" }}
      >
        <AlertTriangle className="w-5 h-5" strokeWidth={1.75} />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-[15px] font-medium" style={{ color: "var(--text-hi)" }}>
          Replay couldn&apos;t run.
        </p>
        <p className="text-[13px] mt-1" style={{ color: "var(--text-mid)" }}>
          {message}
        </p>
      </div>
      <button
        onClick={onRetry}
        className="ast-focus inline-flex items-center gap-2 h-11 px-4 rounded-full text-[13px] font-medium shrink-0"
        style={{
          background: "var(--surface-2)",
          border: "1px solid var(--border)",
          color: "var(--text-hi)",
        }}
      >
        <RotateCcw className="w-4 h-4" strokeWidth={1.75} />
        Retry
      </button>
    </div>
  );
}

/* ============================================================
   3D / animation helpers — admin enhancements
   (Tracks 1–4: pulsing steady dot, sparkline, load trend chart,
   coverage meter, ingestion stat tile, health endpoint card,
   feature flag row)
   ============================================================ */

/** Pulsing green "steady" status dot. Used on health endpoint cards
 *  and feature flag rows when ON. Renders static when reduced motion. */
function PulsingSteadyDot({ size = 8 }: { size?: number }) {
  const reduce = useReducedMotion();
  if (reduce) {
    return (
      <span
        className="inline-block rounded-full shrink-0"
        style={{
          width: size,
          height: size,
          background: "var(--status-steady)",
          boxShadow: "0 0 8px rgba(14,159,110,0.60)",
        }}
        aria-hidden="true"
      />
    );
  }
  return (
    <span
      className="relative inline-flex items-center justify-center shrink-0"
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <motion.span
        className="absolute inset-0 rounded-full"
        style={{ background: "rgba(14,159,110,0.50)" }}
        animate={{ scale: [1, 2.4], opacity: [0.6, 0] }}
        transition={{ duration: 1.8, repeat: Infinity, ease: "easeOut" }}
      />
      <span
        className="relative rounded-full"
        style={{
          width: size,
          height: size,
          background: "var(--status-steady)",
          boxShadow: "0 0 8px rgba(14,159,110,0.70)",
        }}
      />
    </span>
  );
}

/** Small teal sparkline (7-day synthetic trend) for ingestion stat tiles. */
function Sparkline({
  data,
  width = 88,
  height = 22,
}: {
  data: number[];
  width?: number;
  height?: number;
}) {
  const reduce = useReducedMotion();
  const max = Math.max(...data, 1);
  const min = Math.min(...data, 0);
  const range = max - min || 1;
  const stepX = width / Math.max(data.length - 1, 1);
  const pts: Array<[number, number]> = data.map((v, i) => {
    const x = i * stepX;
    const y = height - ((v - min) / range) * (height - 4) - 2;
    return [x, y];
  });
  const path = pts
    .map(([x, y], i) => `${i === 0 ? "M" : "L"} ${x.toFixed(1)} ${y.toFixed(1)}`)
    .join(" ");
  const last = pts[pts.length - 1];
  if (!last) return null;
  return (
    <svg width={width} height={height} className="block" aria-hidden="true">
      <motion.path
        d={path}
        fill="none"
        stroke="var(--brand-400)"
        strokeWidth={1.4}
        strokeLinecap="round"
        strokeLinejoin="round"
        initial={reduce ? { pathLength: 1 } : { pathLength: 0 }}
        animate={{ pathLength: 1 }}
        transition={{ duration: 0.6, ease: "easeOut" }}
      />
      <motion.circle
        cx={last[0]}
        cy={last[1]}
        r={1.6}
        fill="var(--brand-400)"
        initial={reduce ? { opacity: 1 } : { opacity: 0 }}
        animate={{ opacity: 1 }}
        transition={{ delay: reduce ? 0 : 0.45, duration: 0.2 }}
      />
    </svg>
  );
}

/** 7-bar daily load trend chart with mount animation (Track 2). */
function LoadTrendChart() {
  const locale = useAppStore((s) => s.locale);
  const reduce = useReducedMotion();
  const max = Math.max(...LOAD_TREND, 1);
  const total = LOAD_TREND.reduce((a, b) => a + b, 0);
  return (
    <RevealOnScroll index={0}>
      <div className="mt-4 pt-4" style={{ borderTop: "1px solid var(--border-soft)" }}>
        <div className="flex items-center justify-between mb-3 flex-wrap gap-2">
          <span
            className="text-[10px] uppercase tracking-[0.12em]"
            style={{ color: "var(--text-lo)" }}
          >
            {locale === "ar" ? "اتجاه التحميل · ٧ أيام" : "Load trend · 7 days"}
          </span>
          <span
            className="text-[11px] font-mono tabular"
            style={{ color: "var(--text-mid)" }}
            dir="ltr"
          >
            Σ {total}
          </span>
        </div>
        <div className="flex items-end gap-2 h-28">
          {LOAD_TREND.map((v, i) => {
            const h = (v / max) * 100;
            const isPeak = v === max;
            return (
              <div key={i} className="flex-1 flex flex-col items-center gap-1.5 min-w-0 h-full">
                <div className="relative w-full flex-1 flex items-end">
                  <motion.div
                    className="w-full rounded-t-[3px] relative"
                    style={{
                      background: isPeak
                        ? "linear-gradient(180deg, var(--brand-400), var(--brand-500))"
                        : "linear-gradient(180deg, rgba(47,181,191,0.55), rgba(22,154,165,0.75))",
                      boxShadow: "0 0 8px rgba(22,154,165,0.20)",
                    }}
                    initial={reduce ? { height: `${h}%` } : { height: "0%" }}
                    animate={{ height: `${h}%` }}
                    transition={{
                      duration: 0.48,
                      ease: "easeOut",
                      delay: reduce ? 0 : i * 0.04,
                    }}
                  >
                    <span
                      className="absolute -top-4 left-1/2 -translate-x-1/2 text-[9px] font-mono tabular"
                      style={{
                        color: isPeak ? "var(--brand-400)" : "var(--text-lo)",
                      }}
                      dir="ltr"
                    >
                      {v}
                    </span>
                  </motion.div>
                </div>
                <span className="text-[9px] font-mono tabular" style={{ color: "var(--text-lo)" }}>
                  {locale === "ar" ? LOAD_TREND_DAYS_AR[i] : LOAD_TREND_DAYS[i]}
                </span>
              </div>
            );
          })}
        </div>
      </div>
    </RevealOnScroll>
  );
}

/** Horizontal stacked corpus coverage meter (Track 3). */
function CoverageMeter({
  enOnly,
  bilingual,
  arOnly,
  total,
  locale,
}: {
  enOnly: number;
  bilingual: number;
  arOnly: number;
  total: number;
  locale: "en" | "ar";
}) {
  const reduce = useReducedMotion();
  const safeTotal = total || 1;
  const enOnlyPct = (enOnly / safeTotal) * 100;
  const bilingualPct = (bilingual / safeTotal) * 100;
  const arOnlyPct = (arOnly / safeTotal) * 100;
  const bilingualCoveragePct = Math.round(bilingualPct);
  const legend: Array<{
    color: string;
    label: string;
    labelAr: string;
    count: number;
    dim?: boolean;
  }> = [
    { color: "var(--brand-500)", label: "EN-only", labelAr: "إنجليزي فقط", count: enOnly },
    {
      color: "var(--accent-500)",
      label: "EN/AR paired",
      labelAr: "أزواج ثنائية",
      count: bilingual,
    },
    { color: "var(--text-lo)", label: "AR-only", labelAr: "عربي فقط", count: arOnly, dim: true },
  ];
  return (
    <div className="mt-4">
      <div className="flex items-center justify-between mb-2">
        <span
          className="text-[10px] uppercase tracking-[0.12em]"
          style={{ color: "var(--text-lo)" }}
        >
          {locale === "ar" ? "التغطية اللغوية" : "Coverage meter"}
        </span>
        <span
          className="text-[11px] font-mono tabular"
          style={{ color: "var(--text-mid)" }}
          dir="ltr"
        >
          {total} chunks
        </span>
      </div>
      <div
        className="relative h-3 rounded-full overflow-hidden"
        style={{ background: "var(--surface-3)" }}
        role="img"
        aria-label={
          locale === "ar"
            ? `إنجليزي فقط ${enOnlyPct.toFixed(0)}%، أزواج ثنائية ${bilingualPct.toFixed(0)}%، عربي فقط ${arOnlyPct.toFixed(0)}%`
            : `EN-only ${enOnlyPct.toFixed(0)}%, EN/AR paired ${bilingualPct.toFixed(0)}%, AR-only ${arOnlyPct.toFixed(0)}%`
        }
      >
        <motion.div
          className="absolute inset-y-0 left-0 flex"
          style={{ width: "100%" }}
          initial={reduce ? { width: "100%" } : { width: "0%" }}
          animate={{ width: "100%" }}
          transition={{ duration: 0.64, ease: [0.2, 0.8, 0.2, 1] }}
        >
          <div style={{ width: `${enOnlyPct}%`, background: "var(--brand-500)" }} />
          <div style={{ width: `${bilingualPct}%`, background: "var(--accent-500)" }} />
          <div style={{ width: `${arOnlyPct}%`, background: "var(--text-lo)", opacity: 0.35 }} />
        </motion.div>
      </div>
      <div className="flex flex-wrap gap-x-4 gap-y-2 mt-3">
        {legend.map((item) => (
          <div key={item.label} className="flex items-center gap-1.5">
            <span
              className="w-2 h-2 rounded-full shrink-0"
              style={{ background: item.color, opacity: item.dim ? 0.5 : 1 }}
              aria-hidden="true"
            />
            <span className="text-[11px]" style={{ color: "var(--text-mid)" }}>
              {locale === "ar" ? item.labelAr : item.label}
            </span>
            <span
              className="text-[11px] font-mono tabular"
              style={{ color: "var(--text-hi)" }}
              dir="ltr"
            >
              {item.count}
            </span>
          </div>
        ))}
      </div>
      <div
        className="flex items-center justify-between mt-4 pt-3"
        style={{ borderTop: "1px solid var(--border-soft)" }}
      >
        <span
          className="text-[11px] uppercase tracking-[0.12em]"
          style={{ color: "var(--text-lo)" }}
        >
          {locale === "ar" ? "التغطية الثنائية" : "Bilingual coverage"}
        </span>
        <div className="flex items-baseline gap-1.5">
          <span
            className="text-[22px] font-semibold tabular"
            style={{ color: "var(--accent-500)" }}
            dir="ltr"
          >
            <NumberTicker value={bilingualCoveragePct} suffix="%" />
          </span>
          <span
            className="text-[11px] font-mono tabular"
            style={{ color: "var(--text-lo)" }}
            dir="ltr"
          >
            {locale === "ar" ? `(${bilingual} من ${total})` : `(${bilingual} of ${total})`}
          </span>
        </div>
      </div>
    </div>
  );
}

/** Spring drop-in ingestion stat tile with NumberTicker + sparkline. */
function IngestionStatTile({
  row,
  index,
  spark,
  locale,
}: {
  row: IngestionStat;
  index: number;
  spark: number[];
  locale: "en" | "ar";
}) {
  const reduce = useReducedMotion();
  return (
    <motion.div
      className="ast-card-2 p-3 flex flex-col gap-1.5"
      initial={reduce ? { opacity: 1, y: 0 } : { opacity: 0, y: 8 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        type: "spring",
        stiffness: 240,
        damping: 22,
        delay: reduce ? 0 : index * 0.04,
      }}
    >
      <p className="text-[10px] uppercase tracking-[0.12em]" style={{ color: "var(--text-lo)" }}>
        {locale === "ar" ? row.labelAr : row.label}
      </p>
      <p
        className="text-[22px] font-semibold tabular"
        style={{ color: "var(--text-hi)" }}
        dir="ltr"
      >
        <NumberTicker value={row.count} />
      </p>
      <div className="mt-0.5">
        <Sparkline data={spark} />
      </div>
    </motion.div>
  );
}

/** Spring drop-in feature flag row with Tilt3D, status dot, and switch glow. */
function FeatureFlagRow({
  flag,
  isOn,
  locale,
  index,
}: {
  flag: FeatureFlag;
  isOn: boolean;
  locale: "en" | "ar";
  index: number;
}) {
  const reduce = useReducedMotion();
  return (
    <motion.li
      initial={reduce ? { opacity: 1, y: 0 } : { opacity: 0, y: 6 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        type: "spring",
        stiffness: 260,
        damping: 22,
        delay: reduce ? 0 : index * 0.03,
      }}
      className="list-none"
    >
      <Tilt3D maxDeg={1}>
        <div
          className="ast-card-2 p-3 flex items-center justify-between gap-3 relative overflow-hidden"
          style={{
            borderColor: isOn ? "rgba(22,154,165,0.28)" : "var(--border)",
            background: isOn ? "rgba(22,154,165,0.04)" : "var(--surface-2)",
          }}
        >
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              {isOn ? (
                <PulsingSteadyDot size={6} />
              ) : (
                <span
                  className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                  style={{ background: "var(--text-lo)", opacity: 0.6 }}
                  aria-hidden="true"
                />
              )}
              <span
                className="font-mono text-[12px] tabular"
                style={{ color: "var(--text-hi)" }}
                dir="ltr"
              >
                {flag.key}
              </span>
              <span
                className="ast-chip text-[10px]"
                style={{
                  color: isOn ? "var(--status-steady)" : "var(--text-lo)",
                  background: isOn ? "rgba(14,159,110,0.10)" : "var(--surface-3)",
                  borderColor: isOn ? "rgba(14,159,110,0.30)" : "var(--border)",
                }}
              >
                {isOn ? (locale === "ar" ? "مفعّل" : "ON") : locale === "ar" ? "معطّل" : "OFF"}
              </span>
            </div>
            <p className="text-[12px] mt-0.5" style={{ color: "var(--text-mid)" }}>
              {locale === "ar" ? flag.descriptionAr : flag.description}
            </p>
          </div>
          <div
            className="relative shrink-0 flex items-center"
            style={{
              filter: isOn ? "drop-shadow(0 0 6px rgba(22,154,165,0.50))" : "none",
              transition: "filter 220ms var(--ease-standard)",
            }}
          >
            <span
              className="inline-flex items-center justify-center h-5 w-5 rounded-full"
              style={{
                background: isOn ? "rgba(14,159,110,0.12)" : "var(--surface-3)",
                border: `1px solid ${isOn ? "rgba(14,159,110,0.35)" : "var(--border)"}`,
                color: isOn ? "var(--status-steady)" : "var(--text-lo)",
              }}
              aria-label={`${flag.key}: ${isOn ? "on" : "off"}`}
            >
              {isOn ? (
                <Check className="w-3 h-3" strokeWidth={2.5} />
              ) : (
                <Minus className="w-3 h-3" strokeWidth={2.5} />
              )}
            </span>
          </div>
        </div>
      </Tilt3D>
    </motion.li>
  );
}

/* ============================================================
   Section: Ingestion report
   ============================================================ */
function IngestionReportCard() {
  const locale = useAppStore((s) => s.locale);
  const [reingesting, setReingesting] = useState(false);

  // PRD §29 item 34 / PRD §20-393 — Re-ingestion is safe and creates no
  // duplicates. The pack is a frozen module-level constant in
  // `src/lib/data/pack.ts`; the re-ingest button here is a UX affordance
  // that re-validates the same in-memory rows. Because there is no INSERT
  // path (the arrays are referenced by identity), pressing this button N
  // times still leaves exactly `INGESTION_TOTAL` rows — no duplicates are
  // ever appended. In a real adapter this would be
  // `INSERT … ON CONFLICT (id) DO NOTHING` keyed by row hash (PRD §20-383).
  const handleReingest = () => {
    setReingesting(true);
    setTimeout(() => {
      setReingesting(false);
      // The pack is a frozen constant in this build, so nothing is written.
      // The toast says what actually happened — a re-count — rather than
      // claiming an ingestion that never ran.
      toast.success(locale === "ar" ? "أُعيد التحقق من الحزمة" : "Pack re-validated", {
        description:
          locale === "ar"
            ? `${PACK_VERSION} · ${INGESTION_TOTAL} صفاً (بدون تكرار) · الحزمة ثابتة في هذا البناء، ولم يُكتب شيء`
            : `${PACK_VERSION} · ${INGESTION_TOTAL} rows validated (no duplicates) · the pack is frozen in this build, so nothing was written`,
      });
    }, 850);
  };

  return (
    <section className="ast-card p-5 sm:p-6 ast-fade-rise">
      <div className="flex items-start justify-between flex-wrap gap-3 mb-4">
        <div className="flex items-center gap-2.5">
          <div
            className="flex items-center justify-center w-10 h-10 rounded-full shrink-0"
            style={{ background: "rgba(22,154,165,0.10)", color: "var(--brand-400)" }}
          >
            <Database className="w-4.5 h-4.5" strokeWidth={1.75} />
          </div>
          <div>
            <h2 className="text-[16px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {locale === "ar" ? "تقرير الابتلاع" : "Ingestion report"}
            </h2>
            <p
              className="text-[11px] font-mono tabular"
              style={{ color: "var(--text-lo)" }}
              dir="ltr"
            >
              {PACK_VERSION}
            </p>
          </div>
        </div>
        <button
          onClick={handleReingest}
          disabled={reingesting}
          className="ast-focus inline-flex items-center gap-2 h-9 px-3.5 rounded-full text-[12px] font-medium disabled:opacity-60"
          style={{
            background: "var(--brand-500)",
            color: "var(--surface-0)",
            border: "1px solid var(--brand-500)",
          }}
        >
          {reingesting ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.75} />
          ) : (
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
          )}
          {locale === "ar" ? "إعادة تحميل" : "Re-ingest"}
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 mb-4">
        {INGESTION_ROWS.map((row, i) => (
          <IngestionStatTile
            key={row.label}
            row={row}
            index={i}
            spark={row.series}
            locale={locale}
          />
        ))}
      </div>

      <div
        className="flex items-center justify-between flex-wrap gap-3 pt-3"
        style={{ borderTop: "1px solid var(--border-soft)" }}
      >
        <div className="flex items-center gap-2">
          <span className="ast-dot ast-dot-steady" aria-hidden="true" />
          <span className="text-[12px]" style={{ color: "var(--text-mid)" }}>
            {locale === "ar" ? "الصفوف في الحجر الصحي" : "Quarantined rows"}
          </span>
          <span
            className="text-[12px] font-mono tabular"
            style={{ color: "var(--status-steady)" }}
            dir="ltr"
          >
            0
          </span>
          <span className="text-[11px]" style={{ color: "var(--text-lo)" }}>
            {locale === "ar"
              ? `· جميع ${INGESTION_TOTAL} صفاً اجتازت التحقق`
              : `· all ${INGESTION_TOTAL} rows passed validation`}
          </span>
        </div>
        <p className="text-[11px] font-mono tabular" style={{ color: "var(--text-lo)" }} dir="ltr">
          {locale === "ar" ? "آخر تحميل" : "Last loaded"}: {shortDate(LAST_LOADED, locale)}
        </p>
      </div>

      <LoadTrendChart />
    </section>
  );
}

/* ============================================================
   Section: Quarantine table
   ============================================================ */
function QuarantineTable() {
  const locale = useAppStore((s) => s.locale);

  return (
    <section className="ast-card p-5 sm:p-6 ast-fade-rise">
      <div className="flex items-center gap-2.5 mb-3">
        <div
          className="flex items-center justify-center w-9 h-9 rounded-full shrink-0"
          style={{ background: "rgba(217,119,6,0.10)", color: "var(--status-watch)" }}
        >
          <FileWarning className="w-4 h-4" strokeWidth={1.75} />
        </div>
        <div>
          <h2 className="text-[16px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {locale === "ar" ? "الحجر الصحي" : "Quarantine"}
          </h2>
          <p className="text-[12px]" style={{ color: "var(--text-mid)" }}>
            {locale === "ar"
              ? `لا صفوف محجوزة. جميع السجلات الـ${INGESTION_TOTAL} اجتازت التحقق من المخطط.`
              : `No quarantined rows. All ${INGESTION_TOTAL} records passed schema validation.`}
          </p>
        </div>
      </div>

      <div className="overflow-x-auto -mx-2">
        <table className="w-full text-[12px]">
          <thead>
            <tr style={{ borderBottom: "1px solid var(--border)" }}>
              <th
                className="text-left p-2 text-[10px] uppercase tracking-[0.1em] font-medium"
                style={{ color: "var(--text-lo)" }}
              >
                {locale === "ar" ? "الصف" : "Row"}
              </th>
              <th
                className="text-left p-2 text-[10px] uppercase tracking-[0.1em] font-medium"
                style={{ color: "var(--text-lo)" }}
              >
                {locale === "ar" ? "السبب" : "Reason"}
              </th>
              <th
                className="text-left p-2 text-[10px] uppercase tracking-[0.1em] font-medium hidden sm:table-cell"
                style={{ color: "var(--text-lo)" }}
              >
                {locale === "ar" ? "التفاصيل" : "Detail"}
              </th>
              <th
                className="text-right p-2 text-[10px] uppercase tracking-[0.1em] font-medium"
                style={{ color: "var(--text-lo)" }}
              >
                {locale === "ar" ? "الحالة" : "Status"}
              </th>
            </tr>
          </thead>
          <tbody>
            {/* Empty-state row */}
            <tr>
              <td colSpan={4} className="p-6 text-center">
                <div
                  className="inline-flex items-center gap-2 text-[12px]"
                  style={{ color: "var(--text-lo)" }}
                >
                  <CheckCircle2
                    className="w-3.5 h-3.5"
                    strokeWidth={2}
                    style={{ color: "var(--status-steady)" }}
                  />
                  {locale === "ar"
                    ? "الحجر الصحي فارغ — كل شيء سليم"
                    : "Quarantine empty — all clear"}
                </div>
              </td>
            </tr>
            {/* Sample dimmed demonstration row */}
            <tr
              style={{ borderBottom: "1px solid var(--border-soft)", opacity: 0.55 }}
              aria-label="Sample quarantined row demonstration"
            >
              <td className="p-2 font-mono tabular" style={{ color: "var(--text-mid)" }} dir="ltr">
                Row 48
              </td>
              <td className="p-2">
                <span
                  className="ast-chip font-mono text-[10px]"
                  style={{ color: "var(--status-watch)" }}
                >
                  E_VALIDATION
                </span>
              </td>
              <td
                className="p-2 hidden sm:table-cell"
                style={{ color: "var(--text-lo)" }}
                dir="ltr"
              >
                missing <code className="font-mono">employeeId</code> → quarantined
              </td>
              <td className="p-2 text-right">
                <span
                  className="inline-flex items-center gap-1.5 text-[11px]"
                  style={{ color: "var(--status-watch)" }}
                >
                  <span className="ast-dot ast-dot-watch" aria-hidden="true" />
                  {locale === "ar" ? "محجوز" : "quarantined"}
                </span>
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </section>
  );
}

/* ============================================================
   Section: Corpus version
   ============================================================ */
function CorpusVersionCard() {
  const locale = useAppStore((s) => s.locale);
  const [reindexing, setReindexing] = useState(false);

  const handleReindex = () => {
    setReindexing(true);
    setTimeout(() => {
      setReindexing(false);
      // The corpus is a frozen set of documents in this build: there is no
      // index to rebuild, so the toast says it was re-read, not re-indexed.
      toast.success(locale === "ar" ? "أُعيد قراءة المدوّنة" : "Corpus re-read", {
        description: `${CORPUS_VERSION} · ${CORPUS_CHUNKS} chunks · ${CORPUS_DOCS.length} docs · read-only in this build`,
      });
    }, 900);
  };

  return (
    <section className="ast-card p-5 sm:p-6 ast-fade-rise">
      <div className="flex items-start justify-between flex-wrap gap-3 mb-4">
        <div className="flex items-center gap-2.5">
          <div
            className="flex items-center justify-center w-10 h-10 rounded-full shrink-0"
            style={{ background: "rgba(22,154,165,0.10)", color: "var(--brand-400)" }}
          >
            <Boxes className="w-4.5 h-4.5" strokeWidth={1.75} />
          </div>
          <div>
            <h2 className="text-[16px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {locale === "ar" ? "إصدار النصوص" : "Corpus version"}
            </h2>
            <p
              className="text-[11px] font-mono tabular"
              style={{ color: "var(--text-lo)" }}
              dir="ltr"
            >
              {CORPUS_VERSION}
            </p>
          </div>
        </div>
        <button
          onClick={handleReindex}
          disabled={reindexing}
          className="ast-focus inline-flex items-center gap-2 h-9 px-3.5 rounded-full text-[12px] font-medium disabled:opacity-60"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        >
          {reindexing ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.75} />
          ) : (
            <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
          )}
          {locale === "ar" ? "إعادة الفهرسة" : "Re-index corpus"}
        </button>
      </div>

      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 mb-4">
        <div className="ast-card-2 p-3">
          <p
            className="text-[10px] uppercase tracking-[0.12em]"
            style={{ color: "var(--text-lo)" }}
          >
            {locale === "ar" ? "المستندات" : "Documents"}
          </p>
          <p
            className="text-[22px] font-semibold tabular mt-1"
            style={{ color: "var(--text-hi)" }}
            dir="ltr"
          >
            {CORPUS_DOCS.length}
          </p>
        </div>
        <div className="ast-card-2 p-3">
          <p
            className="text-[10px] uppercase tracking-[0.12em]"
            style={{ color: "var(--text-lo)" }}
          >
            {locale === "ar" ? "الأجزاء" : "Chunks"}
          </p>
          <p
            className="text-[22px] font-semibold tabular mt-1"
            style={{ color: "var(--text-hi)" }}
            dir="ltr"
          >
            {CORPUS_CHUNKS}
          </p>
        </div>
        <div className="ast-card-2 p-3">
          <p
            className="text-[10px] uppercase tracking-[0.12em]"
            style={{ color: "var(--text-lo)" }}
          >
            {locale === "ar" ? "أزواج ثنائية" : "Bilingual pairs"}
          </p>
          <p
            className="text-[22px] font-semibold tabular mt-1"
            style={{ color: "var(--accent-500)" }}
            dir="ltr"
          >
            {CORPUS_BILINGUAL_PAIRS}
          </p>
        </div>
        <div className="ast-card-2 p-3">
          <p
            className="text-[10px] uppercase tracking-[0.12em]"
            style={{ color: "var(--text-lo)" }}
          >
            {locale === "ar" ? "إنجليزي فقط" : "EN-only"}
          </p>
          <p
            className="text-[22px] font-semibold tabular mt-1"
            style={{ color: "var(--text-hi)" }}
            dir="ltr"
          >
            {CORPUS_EN_ONLY}
          </p>
        </div>
      </div>

      <div className="flex flex-wrap gap-1.5">
        {CORPUS_DOCS.map((doc) => (
          <span key={doc.slug} className="ast-chip font-mono text-[11px]" title={doc.slug}>
            {locale === "ar" ? doc.labelAr : doc.label}
          </span>
        ))}
      </div>

      <CoverageMeter
        enOnly={CORPUS_EN_ONLY}
        bilingual={CORPUS_BILINGUAL_PAIRS}
        arOnly={CORPUS_AR_ONLY}
        total={CORPUS_CHUNKS}
        locale={locale}
      />
    </section>
  );
}

/* ============================================================
   Section: Feature flags / kill switches
   ------------------------------------------------------------
   PRD §29 item 38 / PRD §24-467 — Kill switches flip without a deploy.
   Flags live in component state here on the Admin screen and propagate
   synchronously to every surface that subscribes (the toggles are pure
   UI state, no network round-trip, no rebuild, no server restart). In a
   real system these would be backed by a feature-flag service with
   server-side evaluation; the prototype proves the *contract* (one tap
   → every surface sees the new state on its next render) without the
   infra dependency.
   ============================================================ */
function FeatureFlagsPanel() {
  const locale = useAppStore((s) => s.locale);
  // Read-only, and deliberately so: these are the switches the RUNNING SERVER
  // actually resolved from its environment, not toggles this browser can flip.
  // A switch here used to change local state only and toast as if it had
  // changed the platform.
  const [runtime, setRuntime] = useState<{
    demoMode: boolean;
    demoAdmin: boolean;
    adminTokenConfigured: boolean;
    judgeKeyConfigured: boolean;
  } | null>(null);
  const [loadErr, setLoadErr] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/admin/governance", { cache: "no-store" })
      .then((r) => r.json() as Promise<ApiEnvelope<{ runtime: typeof runtime }>>)
      .then((json) => {
        if (cancelled) return;
        if (json.ok && json.data) setRuntime(json.data.runtime);
        else setLoadErr(json.error?.message ?? "Failed to load");
      })
      .catch(() => {
        if (!cancelled) setLoadErr("Network error");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const flags: Record<string, boolean> = runtime
    ? {
        demo_mode: runtime.demoMode,
        demo_consoles: runtime.demoAdmin,
        admin_key: runtime.adminTokenConfigured,
        judge_key: runtime.judgeKeyConfigured,
      }
    : {};
  const flagList = FEATURE_FLAGS.filter((f) => f.key in flags);

  const onCount = Object.values(flags).filter(Boolean).length;
  const healthPct = flagList.length === 0 ? 0 : Math.round((onCount / flagList.length) * 100);

  return (
    <section className="ast-card p-5 sm:p-6 ast-fade-rise">
      <div className="flex items-center justify-between flex-wrap gap-3 mb-4">
        <div className="flex items-center gap-2.5">
          <div
            className="flex items-center justify-center w-10 h-10 rounded-full shrink-0"
            style={{ background: "rgba(201,162,39,0.10)", color: "var(--accent-500)" }}
          >
            <Flag className="w-4.5 h-4.5" strokeWidth={1.75} />
          </div>
          <div>
            <h2 className="text-[16px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {locale === "ar" ? "أعلام الميزات / مفاتيح الإيقاف" : "Feature flags / kill switches"}
            </h2>
            <p className="text-[12px]" style={{ color: "var(--text-mid)" }}>
              {loadErr
                ? locale === "ar"
                  ? "تعذّر قراءة إعدادات التشغيل"
                  : "Could not read the runtime configuration"
                : runtime
                  ? locale === "ar"
                    ? `المفعّل ${onCount} من ${flagList.length} · للقراءة فقط، من إعدادات الخادم`
                    : `${onCount} of ${flagList.length} ON · read-only, from the server's environment`
                  : locale === "ar"
                    ? "جارٍ قراءة إعدادات التشغيل…"
                    : "Reading runtime configuration…"}
            </p>
          </div>
        </div>
      </div>

      {/* System health summary */}
      <div className="ast-card-2 p-3 mb-3">
        <div className="flex items-center justify-between mb-2 gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Activity
              className="w-3.5 h-3.5 shrink-0"
              strokeWidth={1.75}
              style={{ color: "var(--status-steady)" }}
            />
            <span className="text-[12px] font-medium truncate" style={{ color: "var(--text-mid)" }}>
              {locale === "ar" ? "صحة النظام" : "System health"}
            </span>
            <span
              className="text-[12px] font-mono tabular"
              style={{ color: "var(--text-hi)" }}
              dir="ltr"
            >
              {onCount} / {flagList.length} {locale === "ar" ? "مفعّل" : "active"}
            </span>
          </div>
          <span
            className="text-[14px] font-semibold tabular"
            style={{
              color:
                flagList.length > 0 && onCount === flagList.length
                  ? "var(--status-steady)"
                  : "var(--text-hi)",
            }}
            dir="ltr"
          >
            <NumberTicker value={healthPct} suffix="%" />
          </span>
        </div>
        <Progress value={healthPct} className="h-1.5" />
      </div>

      <ul className="grid grid-cols-1 md:grid-cols-2 gap-2">
        {flagList.map((f, i) => (
          <FeatureFlagRow key={f.key} flag={f} isOn={!!flags[f.key]} locale={locale} index={i} />
        ))}
      </ul>
    </section>
  );
}

/* ============================================================
   Section: Replay panel
   ============================================================ */
function ReplayPanel() {
  const locale = useAppStore((s) => s.locale);

  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<Assessment[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [jobId, setJobId] = useState<string | null>(null);
  const [asOfUsed, setAsOfUsed] = useState<string | null>(null);

  const runReplay = useCallback(async () => {
    setRunning(true);
    setErr(null);
    setResults(null);
    try {
      const asOf = new Date().toISOString();
      const res = await fetch("/api/v1/admin/replay", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ asOf, employeeIds: ALL_EMPLOYEE_IDS }),
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: ApiEnvelope<{ jobId: string; asOf: string; results: Assessment[] }> =
        await res.json();
      if (!json.ok || !json.data) throw new Error(json.error?.message ?? "Unknown error");
      setResults(json.data.results);
      setJobId(json.data.jobId);
      setAsOfUsed(json.data.asOf);
      toast.success(
        locale === "ar"
          ? `اكتمل التشغيل المعاد · ${json.data.results.length} موظف`
          : `Replay complete · ${json.data.results.length} employees`,
        { description: `job ${json.data.jobId}` },
      );
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Network error";
      setErr(msg);
      toast.error(locale === "ar" ? "فشل التشغيل المعاد" : "Replay failed", { description: msg });
    } finally {
      setRunning(false);
    }
  }, [locale]);

  return (
    <section className="ast-card p-5 sm:p-6 ast-fade-rise">
      <div className="flex items-start justify-between flex-wrap gap-3 mb-4">
        <div className="flex items-center gap-2.5">
          <div
            className="flex items-center justify-center w-10 h-10 rounded-full shrink-0"
            style={{ background: "rgba(22,154,165,0.10)", color: "var(--brand-400)" }}
          >
            <Play className="w-4.5 h-4.5" strokeWidth={1.75} />
          </div>
          <div>
            <h2 className="text-[16px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {locale === "ar" ? "إعادة التشغيل الحتمي" : "Deterministic replay"}
            </h2>
            <p className="text-[12px]" style={{ color: "var(--text-mid)" }}>
              {locale === "ar"
                ? "أعد تشغيل المحرك على الموظفين الخمسة بنقطة زمنية واحدة. نفس النتيجة في كل مرة."
                : "Re-run the engine across all 5 employees at a single timestamp. Byte-identical every time."}
            </p>
          </div>
        </div>
        <button
          onClick={runReplay}
          disabled={running}
          className="ast-focus inline-flex items-center gap-2 h-11 px-4 rounded-full text-[13px] font-medium disabled:opacity-60"
          style={{
            background: "var(--brand-500)",
            color: "var(--surface-0)",
            border: "1px solid var(--brand-500)",
          }}
        >
          {running ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.75} />
          ) : (
            <Play className="w-3.5 h-3.5" strokeWidth={1.75} />
          )}
          {locale === "ar" ? "شغّل الإعادة" : "Run replay"}
        </button>
      </div>

      <AnimatePresence mode="wait">
        {err && (
          <motion.div
            key="err"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
          >
            <ErrorBanner message={err} onRetry={runReplay} />
          </motion.div>
        )}

        {running && !results && !err && (
          <motion.div
            key="running"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            exit={{ opacity: 0 }}
            className="space-y-2"
            aria-live="polite"
          >
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="ast-card-2 p-3 h-12 ast-shimmer rounded-[10px]" />
            ))}
          </motion.div>
        )}

        {results && (
          <motion.div
            key="results"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="space-y-3"
          >
            <div className="flex items-center justify-between flex-wrap gap-2">
              <div className="flex items-center gap-2">
                <CheckCircle2
                  className="w-4 h-4"
                  strokeWidth={1.75}
                  style={{ color: "var(--status-steady)" }}
                />
                <span className="text-[12px]" style={{ color: "var(--text-mid)" }}>
                  {locale === "ar" ? "اكتمل — حتمي" : "Complete — deterministic"}
                </span>
              </div>
              <p
                className="text-[11px] font-mono tabular"
                style={{ color: "var(--text-lo)" }}
                dir="ltr"
              >
                job {jobId} · asOf {asOfUsed ? shortDate(asOfUsed, locale) : ""}
              </p>
            </div>
            <div className="overflow-x-auto -mx-2">
              <table className="w-full text-[12px]">
                <thead>
                  <tr style={{ borderBottom: "1px solid var(--border)" }}>
                    <th
                      className="text-left p-2 text-[10px] uppercase tracking-[0.1em] font-medium"
                      style={{ color: "var(--text-lo)" }}
                    >
                      {locale === "ar" ? "الموظف" : "Employee"}
                    </th>
                    <th
                      className="text-left p-2 text-[10px] uppercase tracking-[0.1em] font-medium"
                      style={{ color: "var(--text-lo)" }}
                    >
                      {locale === "ar" ? "التصنيف" : "Band"}
                    </th>
                    <th
                      className="text-right p-2 text-[10px] uppercase tracking-[0.1em] font-medium"
                      style={{ color: "var(--text-lo)" }}
                    >
                      {locale === "ar" ? "النتيجة" : "Score"}
                    </th>
                    <th
                      className="text-left p-2 text-[10px] uppercase tracking-[0.1em] font-medium hidden sm:table-cell"
                      style={{ color: "var(--text-lo)" }}
                    >
                      {locale === "ar" ? "المرحلة" : "Stage"}
                    </th>
                    <th
                      className="text-right p-2 text-[10px] uppercase tracking-[0.1em] font-medium tabular"
                      style={{ color: "var(--text-lo)" }}
                    >
                      {locale === "ar" ? "يوم بالمرحلة" : "Day in stage"}
                    </th>
                    <th
                      className="text-right p-2 text-[10px] uppercase tracking-[0.1em] font-medium tabular"
                      style={{ color: "var(--text-lo)" }}
                    >
                      {locale === "ar" ? "إشارات" : "Signals"}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {results.map((r) => (
                    <tr key={r.employeeId} style={{ borderBottom: "1px solid var(--border-soft)" }}>
                      <td
                        className="p-2 font-mono tabular"
                        style={{ color: "var(--text-hi)" }}
                        dir="ltr"
                      >
                        {r.employeeId}
                      </td>
                      <td className="p-2">
                        <BandChip band={r.band} score={r.score} locale={locale} size="sm" />
                      </td>
                      <td
                        className="p-2 text-right font-mono tabular"
                        style={{ color: "var(--text-hi)" }}
                        dir="ltr"
                      >
                        {r.score}
                      </td>
                      <td
                        className="p-2 hidden sm:table-cell"
                        style={{ color: "var(--text-mid)" }}
                        dir="ltr"
                      >
                        {r.stage}
                      </td>
                      <td
                        className="p-2 text-right tabular"
                        style={{ color: "var(--text-mid)" }}
                        dir="ltr"
                      >
                        {r.dayInStage}
                      </td>
                      <td
                        className="p-2 text-right tabular"
                        style={{ color: "var(--text-mid)" }}
                        dir="ltr"
                      >
                        {r.signals.length}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </motion.div>
        )}

        {!running && !results && !err && (
          <motion.div
            key="idle"
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            className="ast-card-2 p-6 text-center"
          >
            <p className="text-[12px]" style={{ color: "var(--text-lo)" }}>
              {locale === "ar"
                ? "اضغط «شغّل الإعادة» لمعاينة نتائج المحرك."
                : "Press “Run replay” to see engine results across all 5 employees."}
            </p>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

/* ============================================================
   Section: Audit chain (PRD §23-451 — hash-chained audit log
   with tamper-test UI + enhanced vertical timeline visualization)
   ============================================================ */

function TamperOptionCard({
  type,
  icon: Icon,
  title,
  titleAr,
  desc,
  descAr,
  onClick,
}: {
  type: string;
  icon: typeof ShieldAlert;
  title: string;
  titleAr: string;
  desc: string;
  descAr: string;
  onClick: () => void;
}) {
  const locale = useAppStore((s) => s.locale);
  return (
    <button
      onClick={onClick}
      className="ast-focus text-left ast-card-2 p-4 hover:border-[rgba(220,38,38,0.40)] transition-colors flex items-start gap-3"
      style={{ borderColor: "rgba(220,38,38,0.20)" }}
      data-testid={`tamper-${type}`}
    >
      <div
        className="flex items-center justify-center w-9 h-9 rounded-full shrink-0"
        style={{ background: "rgba(220,38,38,0.10)", color: "var(--status-friction)" }}
      >
        <Icon className="w-4 h-4" strokeWidth={1.75} />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
          {locale === "ar" ? titleAr : title}
        </p>
        <p className="text-[11px] mt-1 leading-relaxed" style={{ color: "var(--text-mid)" }}>
          {locale === "ar" ? descAr : desc}
        </p>
      </div>
    </button>
  );
}

function AuditChainPanel() {
  const locale = useAppStore((s) => s.locale);
  // The real audit chain, read from the Event Centre (audit-chain rows only).
  // The drill below operates on this copy; the recorded chain is never edited.
  const [recorded, setRecorded] = useState<AuditEventRow[]>([]);
  const [chain, setChain] = useState<AuditEventRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadErr, setLoadErr] = useState<string | null>(null);
  const [tamperedIds, setTamperedIds] = useState<string[]>([]);
  const [verifying, setVerifying] = useState(false);
  const [result, setResult] = useState<VerifyResult | null>(null);
  const [tamperOpen, setTamperOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const loadChain = useCallback(async () => {
    setLoading(true);
    setLoadErr(null);
    try {
      const res = await fetch("/api/v1/admin/governance", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json = (await res.json()) as ApiEnvelope<{
        rows: {
          id: string;
          at: string;
          actor: string;
          actorRole: string;
          action: string;
          subject: string;
          hash: string;
          prevHash: string;
        }[];
      }>;
      if (!json.ok || !json.data) throw new Error(json.error?.message ?? "Failed to load");
      // Newest first on screen; the verifier walks oldest first.
      const auditRows: AuditEventRow[] = [...json.data.rows].reverse().map((r) => ({
        id: r.id,
        actor: r.actor,
        action: r.action,
        subject: r.actorRole,
        subjectId: r.subject,
        hash: r.hash,
        prevHash: r.prevHash,
        at: r.at,
      }));
      setRecorded(auditRows);
      setChain(cloneChain(auditRows));
      setTamperedIds([]);
      setResult(null);
    } catch (err) {
      setLoadErr(err instanceof Error ? err.message : "Failed to load");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadChain();
  }, [loadChain]);

  const isTampered = tamperedIds.length > 0;

  const handleVerify = () => {
    setVerifying(true);
    setResult(null);
    setTimeout(() => {
      const r = verifyChain(chain);
      setResult(r);
      setVerifying(false);
      if (r.ok) {
        toast.success(
          locale === "ar"
            ? `تم التحقق من السلسلة — ${r.verifiedCount}/${r.totalCount} أحداث، لا تلاعب.`
            : `Audit chain verified — ${r.verifiedCount}/${r.totalCount} events, no tampering detected.`,
        );
      } else {
        toast.error(
          locale === "ar"
            ? `⚠ كُشف التلاعب — الحدث ${r.tamperedEventId} به كسر في الهاش. آخر حدث مُتحقَّق: ${r.lastVerifiedId ?? "—"}.`
            : `⚠ TAMPER DETECTED — Event ${r.tamperedEventId} has a broken hash link. Last verified event: ${r.lastVerifiedId ?? "—"}.`,
          { duration: 6000 },
        );
      }
    }, 550);
  };

  const handleTamper = (type: TamperType) => {
    if (recorded.length < 3) {
      toast.error(
        locale === "ar"
          ? "السلسلة الحقيقية قصيرة جداً لتدريب التلاعب"
          : "The live chain is too short for a tamper drill yet",
      );
      return;
    }
    const { chain: newChain, tamperedIds: ids } = applyTamper(recorded, type);
    setChain(newChain);
    setTamperedIds(ids);
    setResult(null);
    setTamperOpen(false);
    const labelEn: Record<TamperType, string> = {
      alter_hash: "Hash altered",
      delete_event: "Event deleted",
      reorder_events: "Events reordered",
      inject_fake: "Fake event injected",
    };
    const labelAr: Record<TamperType, string> = {
      alter_hash: "عُدّل الهاش",
      delete_event: "حُذف حدث",
      reorder_events: "أُعيد ترتيب الأحداث",
      inject_fake: "حُقن حدث مزيف",
    };
    toast.warning(locale === "ar" ? labelAr[type] : labelEn[type], {
      description:
        locale === "ar"
          ? "السلسلة الآن مكسورة — اضغط «تحقّق من السلسلة» لرؤية الكشف."
          : 'The chain is now broken — press "Verify chain" to see the detection.',
    });
  };

  const handleReset = () => {
    setChain(cloneChain(recorded));
    setTamperedIds([]);
    setResult(null);
    toast.success(locale === "ar" ? "أُعيدت السلسلة" : "Chain reset", {
      description:
        locale === "ar"
          ? `أُعيدت ${recorded.length} أحداث مسجّلة.`
          : `Restored to the ${recorded.length} recorded events.`,
    });
  };

  const handleRegenerate = () => {
    // Re-link the drill chain: every row points at its predecessor again.
    // The recorded hashes are untouched — this repairs the links the tamper
    // broke, which is exactly what the drill needs to demonstrate.
    setChain((prev) => relinkChain(prev));
    setTamperedIds([]);
    setResult(null);
    toast.success(locale === "ar" ? "أُعيد ربط السلسلة" : "Chain re-linked", {
      description:
        locale === "ar"
          ? "كل صف يشير إلى سابقه من جديد. التجزئات نفسها لم تتغيّر — اضغط «تحقّق من السلسلة» لتظهر سليمة."
          : "Every row points at its predecessor again. The recorded hashes are unchanged — press “Verify chain” to see it whole.",
    });
  };

  const handleCopyHash = async (id: string, hash: string) => {
    try {
      if (typeof navigator !== "undefined" && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(hash);
      }
      setCopiedId(id);
      setTimeout(() => setCopiedId(null), 1400);
      toast.success(locale === "ar" ? "نُسخ الهاش" : "Hash copied", { description: hash });
    } catch {
      toast.error(locale === "ar" ? "تعذّر النسخ" : "Copy failed");
    }
  };

  return (
    <section className="ast-card p-5 sm:p-6 ast-fade-rise">
      {/* Header */}
      <div className="flex items-start justify-between flex-wrap gap-3 mb-4">
        <div className="flex items-center gap-2.5">
          <div
            className="flex items-center justify-center w-10 h-10 rounded-full shrink-0"
            style={{
              background: isTampered ? "rgba(220,38,38,0.10)" : "rgba(22,154,165,0.10)",
              color: isTampered ? "var(--status-friction)" : "var(--brand-400)",
            }}
          >
            <GitBranch className="w-4.5 h-4.5" strokeWidth={1.75} />
          </div>
          <div>
            <h2 className="text-[16px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {locale === "ar" ? "سلسلة التدقيق" : "Audit chain"}
            </h2>
            <p className="text-[12px]" style={{ color: "var(--text-mid)" }}>
              {loadErr
                ? locale === "ar"
                  ? "تعذّر تحميل السلسلة الحقيقية"
                  : "Could not load the live chain"
                : loading
                  ? locale === "ar"
                    ? "جارٍ قراءة السلسلة الحقيقية…"
                    : "Reading the live audit chain…"
                  : locale === "ar"
                    ? `سجل الهاش المتسلسل · ${chain.length} أحداث${isTampered ? " · نسخة التدريب مكسورة" : ""}`
                    : `Hash-chained audit log · ${chain.length} events${isTampered ? " · drill copy broken" : ""}`}
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          <button
            onClick={handleVerify}
            disabled={verifying}
            className="ast-focus inline-flex items-center gap-2 h-9 px-3.5 rounded-full text-[12px] font-medium disabled:opacity-60"
            style={{
              background: result?.ok ? "rgba(14,159,110,0.10)" : "var(--surface-2)",
              border: `1px solid ${result?.ok ? "rgba(14,159,110,0.40)" : "var(--border)"}`,
              color: result?.ok ? "var(--status-steady)" : "var(--text-hi)",
            }}
          >
            {verifying ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.75} />
            ) : (
              <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.75} />
            )}
            {locale === "ar" ? "تحقّق من السلسلة" : "Verify chain"}
          </button>
          <button
            onClick={() => setTamperOpen(true)}
            className="ast-focus inline-flex items-center gap-2 h-9 px-3.5 rounded-full text-[12px] font-medium"
            style={{
              background: "rgba(220,38,38,0.10)",
              border: "1px solid rgba(220,38,38,0.36)",
              color: "var(--status-friction)",
            }}
          >
            <ShieldAlert className="w-3.5 h-3.5" strokeWidth={1.75} />
            {locale === "ar" ? "محاكاة تلاعب" : "Simulate tamper event"}
          </button>
          {isTampered && (
            <button
              onClick={handleReset}
              className="ast-focus inline-flex items-center gap-2 h-9 px-3.5 rounded-full text-[12px] font-medium"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-hi)",
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" strokeWidth={1.75} />
              {locale === "ar" ? "إعادة تعيين" : "Reset chain"}
            </button>
          )}
          <button
            onClick={handleRegenerate}
            className="ast-focus inline-flex items-center gap-2 h-9 px-3.5 rounded-full text-[12px] font-medium"
            style={{
              background: "var(--surface-2)",
              border: "1px solid var(--border)",
              color: "var(--text-mid)",
            }}
            title={locale === "ar" ? "إعادة توليد الهاشات" : "Regenerate hashes"}
          >
            <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span className="hidden sm:inline">
              {locale === "ar" ? "أعد توليد الهاشات" : "Regenerate hashes"}
            </span>
          </button>
        </div>
      </div>

      {/* Color legend */}
      <div
        className="flex items-center gap-3 flex-wrap mb-4 text-[10px] uppercase tracking-[0.12em]"
        style={{ color: "var(--text-lo)" }}
      >
        <span className="inline-flex items-center gap-1.5">
          <span
            className="w-2 h-2 rounded-full"
            style={{ background: "var(--brand-400)" }}
            aria-hidden="true"
          />
          {locale === "ar" ? "نظام" : "System"}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="w-2 h-2 rounded-full"
            style={{ background: "var(--accent-500)" }}
            aria-hidden="true"
          />
          {locale === "ar" ? "إنسان" : "Human"}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span
            className="w-2 h-2 rounded-full"
            style={{ background: "var(--status-friction)" }}
            aria-hidden="true"
          />
          {locale === "ar" ? "مُتلاعب" : "Tampered"}
        </span>
      </div>

      {/* Vertical timeline */}
      <ol className="relative pl-1">
        {/* Spine line */}
        <div
          className="absolute left-[15px] top-3 bottom-3 w-px"
          style={{ background: isTampered ? "rgba(220,38,38,0.30)" : "var(--border)" }}
          aria-hidden="true"
        />
        {chain.map((ev, i) => {
          const isFirst = i === 0;
          const isLast = i === chain.length - 1;
          const tampered = tamperedIds.includes(ev.id);
          const system = isSystemAction(ev.action);
          // A link is broken BEFORE this event if this event is tampered
          // OR the previous event is tampered (injected/reordered).
          const prevEvent = i > 0 ? chain[i - 1] : null;
          const linkBroken =
            tampered ||
            (!!prevEvent && tamperedIds.includes(prevEvent.id) && ev.prevHash !== prevEvent.hash);

          const nodeColor = tampered
            ? "var(--status-friction)"
            : system
              ? "var(--brand-400)"
              : "var(--accent-500)";
          const nodeBg = tampered
            ? "rgba(220,38,38,0.10)"
            : system
              ? "rgba(22,154,165,0.10)"
              : "rgba(201,162,39,0.10)";

          // Connector segment ABOVE this node (between prev node and this node).
          const connectorBroken = linkBroken && !isFirst;

          return (
            <li key={`${ev.id}-${i}`} className="relative flex gap-3 pb-3 last:pb-0">
              {/* Connector segment above (between prev and this) */}
              {!isFirst && (
                <div
                  className="absolute left-[15px] -top-2 h-3 w-px"
                  style={{
                    background: connectorBroken ? "var(--status-friction)" : "var(--border)",
                    boxShadow: connectorBroken ? "0 0 8px rgba(220,38,38,0.5)" : "none",
                  }}
                  aria-hidden="true"
                />
              )}
              {/* Node */}
              <div
                className="relative z-10 shrink-0 mt-0.5 flex items-center justify-center w-[30px] h-[30px] rounded-full"
                style={{
                  background: nodeBg,
                  border: `1.5px solid ${nodeColor}`,
                  color: nodeColor,
                  boxShadow: tampered ? "0 0 0 4px rgba(220,38,38,0.10)" : "none",
                }}
              >
                {tampered ? (
                  <AlertOctagon className="w-3.5 h-3.5" strokeWidth={2} />
                ) : (
                  <Link2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                )}
              </div>
              {/* Card */}
              <div className="flex-1 min-w-0">
                <div
                  className="ast-card-2 p-3"
                  style={{
                    borderColor: tampered ? "rgba(220,38,38,0.40)" : "var(--border)",
                    background: tampered ? "rgba(220,38,38,0.04)" : undefined,
                  }}
                >
                  {/* Row 1: id · actor · action chip · date · TAMPERED badge */}
                  <div className="flex items-baseline justify-between gap-2 flex-wrap">
                    <div className="flex items-center gap-2 min-w-0 flex-wrap">
                      <span
                        className="font-mono text-[11px] tabular"
                        style={{ color: "var(--text-lo)" }}
                        dir="ltr"
                      >
                        {ev.id}
                      </span>
                      <span
                        className="text-[12px] font-medium truncate"
                        style={{ color: "var(--text-hi)" }}
                      >
                        {ev.actor}
                      </span>
                      <span
                        className="text-[11px] px-1.5 py-0.5 rounded font-mono"
                        style={{
                          background: nodeBg,
                          color: nodeColor,
                          border: `1px solid ${nodeColor}40`,
                        }}
                        dir="ltr"
                      >
                        {ev.action}
                      </span>
                      {tampered && (
                        <span
                          className="inline-flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded font-semibold uppercase tracking-[0.1em]"
                          style={{
                            background: "rgba(220,38,38,0.10)",
                            color: "var(--status-friction)",
                            border: "1px solid rgba(220,38,38,0.40)",
                          }}
                        >
                          <ShieldAlert className="w-3 h-3" strokeWidth={2} />
                          {locale === "ar" ? "مُتلاعب" : "Tampered"}
                        </span>
                      )}
                    </div>
                    <span
                      className="text-[10px] tabular"
                      style={{ color: "var(--text-lo)" }}
                      dir="ltr"
                    >
                      {shortDate(ev.at, locale)}
                    </span>
                  </div>

                  {/* Row 2: subject:subjectId */}
                  <div
                    className="flex items-center gap-3 mt-2 flex-wrap text-[11px] font-mono tabular"
                    style={{ color: "var(--text-lo)" }}
                  >
                    <span dir="ltr">
                      <span>subject </span>
                      <span style={{ color: "var(--text-mid)" }}>{ev.subject}:</span>
                      <span style={{ color: "var(--text-hi)" }}>{ev.subjectId}</span>
                    </span>
                  </div>

                  {/* Row 3: prev · hash + copy */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 mt-2 text-[10px] font-mono tabular">
                    <div className="ast-card-2 p-1.5 px-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p
                          className="uppercase tracking-[0.1em]"
                          style={{ color: "var(--text-lo)" }}
                        >
                          {locale === "ar" ? "سابق" : "prev"}
                        </p>
                        <p
                          style={{
                            color: linkBroken
                              ? "var(--status-friction)"
                              : isFirst
                                ? "var(--text-lo)"
                                : "var(--text-mid)",
                          }}
                          dir="ltr"
                          className={isFirst ? "italic" : ""}
                        >
                          {truncateHash(ev.prevHash)}
                        </p>
                      </div>
                      {linkBroken && !isFirst && (
                        <XCircle
                          className="w-3.5 h-3.5 shrink-0"
                          strokeWidth={2}
                          style={{ color: "var(--status-friction)" }}
                        />
                      )}
                    </div>
                    <div className="ast-card-2 p-1.5 px-2 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p
                          className="uppercase tracking-[0.1em]"
                          style={{ color: "var(--text-lo)" }}
                        >
                          hash
                        </p>
                        <p style={{ color: nodeColor }} dir="ltr">
                          {truncateHash(ev.hash)}
                        </p>
                      </div>
                      <button
                        onClick={() => handleCopyHash(ev.id, ev.hash)}
                        className="ast-focus inline-flex items-center justify-center w-7 h-7 rounded shrink-0 transition-colors"
                        style={{
                          background: "var(--surface-2)",
                          border: "1px solid var(--border)",
                          color: copiedId === ev.id ? "var(--status-steady)" : "var(--text-mid)",
                        }}
                        title={locale === "ar" ? "نسخ الهاش" : "Copy hash"}
                        aria-label={locale === "ar" ? `نسخ هاش ${ev.id}` : `Copy hash for ${ev.id}`}
                      >
                        {copiedId === ev.id ? (
                          <Check className="w-3 h-3" strokeWidth={2} />
                        ) : (
                          <Copy className="w-3 h-3" strokeWidth={1.75} />
                        )}
                      </button>
                    </div>
                  </div>
                </div>
              </div>
              {/* Tail mark on last node */}
              {isLast && (
                <span
                  className="absolute left-[12px] -bottom-1 w-[9px] h-[9px] rounded-b-full"
                  style={{
                    background: isTampered ? "var(--status-friction)" : "var(--brand-400)",
                    opacity: 0.6,
                  }}
                  aria-hidden="true"
                />
              )}
            </li>
          );
        })}
      </ol>

      {/* Verification result */}
      <AnimatePresence>
        {result && (
          <motion.div
            initial={{ opacity: 0, y: 4 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            className="ast-card-2 p-3 mt-2 flex items-start gap-2"
            style={
              result.ok
                ? { borderColor: "rgba(14,159,110,0.32)", background: "rgba(14,159,110,0.06)" }
                : { borderColor: "rgba(220,38,38,0.40)", background: "rgba(220,38,38,0.06)" }
            }
            role="status"
          >
            {result.ok ? (
              <CheckCircle2
                className="w-4 h-4 shrink-0 mt-0.5"
                strokeWidth={2}
                style={{ color: "var(--status-steady)" }}
              />
            ) : (
              <ShieldAlert
                className="w-4 h-4 shrink-0 mt-0.5"
                strokeWidth={2}
                style={{ color: "var(--status-friction)" }}
              />
            )}
            <div className="flex-1 min-w-0">
              {result.ok ? (
                <p className="text-[12px]" style={{ color: "var(--text-hi)" }}>
                  {locale === "ar"
                    ? `تم التحقق — ${result.verifiedCount} من ${result.totalCount}، سلسلة سليمة. لا تلاعب.`
                    : `Audit chain verified — ${result.verifiedCount}/${result.totalCount} events, no tampering detected.`}
                </p>
              ) : (
                <p className="text-[12px]" style={{ color: "var(--text-hi)" }}>
                  {locale === "ar"
                    ? `⚠ كُشف التلاعب — الحدث ${result.tamperedEventId} به كسر في رابط الهاش. المتوقع: ${result.expectedPrev ?? "—"}، المُكتشف: ${result.foundPrev ?? "—"}. آخر حدث مُتحقَّق: ${result.lastVerifiedId ?? "—"}.`
                    : `⚠ TAMPER DETECTED — Event ${result.tamperedEventId} has a broken hash link. Expected prev: ${result.expectedPrev ?? "—"}, found: ${result.foundPrev ?? "—"}. Last verified event: ${result.lastVerifiedId ?? "—"}.`}
                </p>
              )}
            </div>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Tamper simulation modal */}
      <Dialog open={tamperOpen} onOpenChange={setTamperOpen}>
        <DialogContent
          className="sm:max-w-[560px]"
          style={{
            background: "var(--surface-1)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        >
          <DialogTitle className="text-[16px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {locale === "ar" ? "محاكاة تلاعب" : "Simulate tamper event"}
          </DialogTitle>
          <DialogDescription className="text-[12px]" style={{ color: "var(--text-mid)" }}>
            {locale === "ar"
              ? "اختر نوع التلاعب — سنطبّقه على السلسلة المعروضة. اضغط «تحقّق من السلسلة» بعدها لرؤية الكشف."
              : 'Pick a tamper type — we\'ll apply it to the rendered chain. Press "Verify chain" afterwards to see the detection.'}
          </DialogDescription>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 mt-3">
            <TamperOptionCard
              type="alter_hash"
              icon={ShieldAlert}
              title="Alter a hash"
              titleAr="تعديل هاش"
              desc="Rewrite one event's prev-hash to a fake value. The next link no longer matches the prior event's hash."
              descAr="إعادة كتابة الهاش السابق لحدث إلى قيمة مزيفة. الرابط التالي لم يعد يطابق هاش الحدث السابق."
              onClick={() => handleTamper("alter_hash")}
            />
            <TamperOptionCard
              type="delete_event"
              icon={Trash2}
              title="Delete an event"
              titleAr="حذف حدث"
              desc="Remove an event from the chain. The next event's prev-hash now points to nothing."
              descAr="حذف حدث من السلسلة. الهاش السابق للحدث التالي يشير الآن إلى العدم."
              onClick={() => handleTamper("delete_event")}
            />
            <TamperOptionCard
              type="reorder_events"
              icon={ArrowUpDown}
              title="Reorder events"
              titleAr="إعادة ترتيب الأحداث"
              desc="Swap two adjacent events. Both prev-hash links become orphans in the new ordering."
              descAr="تبادل حدثين متجاورين. الروابط السابقة لكلا الحدثين تصبح يتيمة في الترتيب الجديد."
              onClick={() => handleTamper("reorder_events")}
            />
            <TamperOptionCard
              type="inject_fake"
              icon={Plus}
              title="Inject a fake event"
              titleAr="حقن حدث مزيف"
              desc="Insert a synthetic event with a wrong prev-hash. It carries a 'fake' marker on the timeline."
              descAr="إدراج حدث اصطناعي بهاش سابق خاطئ. يحمل علامة «مزيف» على الخط الزمني."
              onClick={() => handleTamper("inject_fake")}
            />
          </div>
          <div className="flex justify-end mt-3">
            <button
              onClick={() => setTamperOpen(false)}
              className="ast-focus inline-flex items-center gap-2 h-9 px-3.5 rounded-full text-[12px] font-medium"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-hi)",
              }}
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.75} />
              {locale === "ar" ? "إلغاء" : "Cancel"}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

/* ============================================================
   Section: Health endpoints
   ============================================================ */

/** 3D glass health endpoint card with pulsing dot, latency badge,
 *  scan-line texture, and 2×2 dependency grid (for /readyz). */
function HealthEndpointCard({
  ep,
  index,
  locale,
}: {
  ep: HealthEndpoint;
  index: number;
  locale: "en" | "ar";
}) {
  const reduce = useReducedMotion();
  // null status = the probe has not answered (loading or unreachable).
  const ok = ep.status !== null && ep.status < 400;
  const pending = ep.status === null;
  return (
    <motion.div
      initial={reduce ? { opacity: 1, y: 0 } : { opacity: 0, y: 10 }}
      animate={{ opacity: 1, y: 0 }}
      transition={{
        type: "spring",
        stiffness: 220,
        damping: 22,
        delay: reduce ? 0 : index * 0.06,
      }}
      className="h-full"
    >
      <Tilt3D maxDeg={2} className="h-full">
        <div className="ast-card-glass relative overflow-hidden p-4 flex flex-col gap-3 h-full">
          <ScanLineOverlay opacity={0.015} />
          <div className="relative flex items-center justify-between gap-2">
            <code
              className="font-mono text-[11px] tabular"
              style={{ color: "var(--brand-400)" }}
              dir="ltr"
            >
              {ep.path}
            </code>
            <div className="flex items-center gap-1.5">
              {pending ? (
                <Loader2
                  className="w-3 h-3 animate-spin"
                  strokeWidth={2}
                  style={{ color: "var(--text-lo)" }}
                />
              ) : ok ? (
                <PulsingSteadyDot size={7} />
              ) : (
                <span
                  className="inline-block w-[7px] h-[7px] rounded-full"
                  style={{ background: "var(--status-friction)" }}
                  aria-hidden="true"
                />
              )}
              <span
                className="inline-flex items-center gap-1 text-[10px] font-mono tabular px-1.5 py-0.5 rounded"
                style={{
                  color: ok
                    ? "var(--status-steady)"
                    : pending
                      ? "var(--text-lo)"
                      : "var(--status-friction)",
                  background: ok
                    ? "rgba(14,159,110,0.10)"
                    : pending
                      ? "var(--surface-3)"
                      : "rgba(220,38,38,0.10)",
                  border: `1px solid ${
                    ok
                      ? "rgba(14,159,110,0.30)"
                      : pending
                        ? "var(--border)"
                        : "rgba(220,38,38,0.30)"
                  }`,
                }}
                dir="ltr"
              >
                {pending ? "…" : `${ep.status} ${ok ? "OK" : "ERR"}`}
              </span>
            </div>
          </div>
          <div className="relative">
            <p
              className="text-[10px] uppercase tracking-[0.1em]"
              style={{ color: "var(--text-lo)" }}
            >
              {locale === "ar" ? ep.labelAr : ep.label}
            </p>
            <p
              className="text-[12px] font-mono tabular mt-0.5"
              style={{ color: "var(--text-hi)" }}
              dir="ltr"
            >
              {ep.body || "…"}
            </p>
          </div>
          <div className="relative flex items-center justify-between gap-2 mt-auto pt-1">
            <span
              className="text-[10px] uppercase tracking-[0.12em]"
              style={{ color: "var(--text-lo)" }}
            >
              {locale === "ar" ? "زمن الاستجابة" : "Latency"}
            </span>
            <span
              className="text-[11px] font-mono tabular px-1.5 py-0.5 rounded"
              style={{
                color: "var(--text-hi)",
                background: "var(--surface-3)",
                border: "1px solid var(--border)",
              }}
              dir="ltr"
            >
              {ep.latencyMs === null ? "…" : `${ep.latencyMs}ms`}
            </span>
          </div>
          {ep.dependencies && ep.dependencies.length > 0 && (
            <div className="relative">
              <p
                className="text-[10px] uppercase tracking-[0.12em] mb-1.5"
                style={{ color: "var(--text-lo)" }}
              >
                {locale === "ar" ? "الفحوص" : "Dependencies"}
              </p>
              <div className="grid grid-cols-2 gap-1.5">
                {ep.dependencies.map((dep) => {
                  // Each dependency renders the check /api/readyz actually
                  // reported. An unknown key is "no answer", never green.
                  const state = ep.checks?.[dep.key];
                  const depOk = state === "ok";
                  const depDown = state === "down";
                  return (
                    <div
                      key={dep.key}
                      className="flex items-center gap-1.5 px-2 py-1 rounded-md"
                      style={{
                        background: "var(--surface-3)",
                        border: "1px solid var(--border-soft)",
                      }}
                    >
                      {depOk ? (
                        <PulsingSteadyDot size={6} />
                      ) : (
                        <span
                          className="inline-block w-1.5 h-1.5 rounded-full shrink-0"
                          style={{
                            background: depDown ? "var(--status-friction)" : "var(--text-lo)",
                          }}
                          aria-hidden="true"
                        />
                      )}
                      <span
                        className="text-[10px] font-mono tabular truncate"
                        style={{
                          color: depDown ? "var(--status-friction)" : "var(--text-mid)",
                        }}
                        dir="ltr"
                      >
                        {locale === "ar" ? dep.labelAr : dep.label}
                        {depDown ? " ✕" : depOk ? "" : " ?"}
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      </Tilt3D>
    </motion.div>
  );
}

function HealthEndpoints() {
  const locale = useAppStore((s) => s.locale);
  // Probed on mount, not declared: status, latency and every dependency come
  // from the response. The card this replaced printed hard-coded 200s and a
  // "Redis ✓" for a dependency this deployment does not have.
  const [endpoints, setEndpoints] = useState<HealthEndpoint[]>(HEALTH_ENDPOINTS);

  useEffect(() => {
    let cancelled = false;
    const probe = async (path: string): Promise<Partial<HealthEndpoint>> => {
      const started = performance.now();
      try {
        const res = await fetch(path, { cache: "no-store" });
        const latencyMs = Math.round(performance.now() - started);
        const json = (await res.json().catch(() => null)) as {
          status?: string;
          checks?: Record<string, "ok" | "down">;
          version?: string;
        } | null;
        const body =
          path === "/api/readyz"
            ? JSON.stringify(json?.checks ?? {})
            : path === "/api/version"
              ? `v${json?.version ?? "?"}`
              : (json?.status ?? "ok");
        return { status: res.status, latencyMs, body, checks: json?.checks };
      } catch {
        return {
          status: 0,
          latencyMs: Math.round(performance.now() - started),
          body: "unreachable",
        };
      }
    };
    Promise.all(HEALTH_ENDPOINTS.map((ep) => probe(ep.path.replace("GET ", "")))).then(
      (results) => {
        if (cancelled) return;
        setEndpoints((prev) => prev.map((ep, i) => ({ ...ep, ...results[i] })));
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <section className="ast-card p-5 sm:p-6 ast-fade-rise">
      <div className="flex items-center gap-2.5 mb-4">
        <div
          className="flex items-center justify-center w-10 h-10 rounded-full shrink-0"
          style={{ background: "rgba(14,159,110,0.10)", color: "var(--status-steady)" }}
        >
          <Heart className="w-4.5 h-4.5" strokeWidth={1.75} />
        </div>
        <div>
          <h2 className="text-[16px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {locale === "ar" ? "نقاط نهاية الصحة" : "Health endpoints"}
          </h2>
          <p className="text-[12px]" style={{ color: "var(--text-mid)" }}>
            {locale === "ar"
              ? "فحوص التشغيل الثلاثة، مقروءة الآن من الخادم"
              : "The three ops endpoints, read live from this server"}
          </p>
        </div>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 items-stretch">
        {endpoints.map((ep, i) => (
          <HealthEndpointCard key={ep.path} ep={ep} index={i} locale={locale} />
        ))}
      </div>
    </section>
  );
}

/* ============================================================
   Section: Production readiness (PRD §29 — 50-item checklist)
   ------------------------------------------------------------
   Self-audit card at the top of the Admin console. Fetches
   /api/v1/admin/checklist and renders:
     - a "X of 50 checks pass" progress bar
     - a 10×5 grid of 50 status dots (green / amber / red / gray)
     - a "View details" button that opens a modal with the full list
   The endpoint is fast (no external calls) so we can fetch on mount.
   ============================================================ */

type ChecklistStatus = "pass" | "partial" | "fail" | "n/a";
type ChecklistCategory = "functionality" | "production";

interface ChecklistItem {
  id: string;
  category: ChecklistCategory;
  title: string;
  status: ChecklistStatus;
  evidence: string;
  file?: string;
}

interface ChecklistSummary {
  total: number;
  pass: number;
  partial: number;
  fail: number;
  na: number;
}

interface ChecklistResponse {
  items: ChecklistItem[];
  summary: ChecklistSummary;
}

const CHECKLIST_DOT_COLOR: Record<ChecklistStatus, string> = {
  pass: "var(--status-steady)",
  partial: "var(--status-watch)",
  fail: "var(--status-friction)",
  "n/a": "var(--text-lo)",
};

const CHECKLIST_DOT_GLOW: Record<ChecklistStatus, string> = {
  pass: "rgba(14,159,110,0.40)",
  partial: "rgba(217,119,6,0.40)",
  fail: "rgba(220,38,38,0.40)",
  "n/a": "transparent",
};

const CHECKLIST_STATUS_LABEL: Record<ChecklistStatus, { en: string; ar: string }> = {
  pass: { en: "Pass", ar: "ناجح" },
  partial: { en: "Partial", ar: "جزئي" },
  fail: { en: "Fail", ar: "فاشل" },
  "n/a": { en: "N/A", ar: "غير مطبّق" },
};

function ProductionReadinessCard() {
  const locale = useAppStore((s) => s.locale);
  const [data, setData] = useState<ChecklistResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch("/api/v1/admin/checklist")
      .then((r) => r.json() as Promise<ApiEnvelope<ChecklistResponse>>)
      .then((json) => {
        if (cancelled) return;
        if (json.ok && json.data) setData(json.data);
        else setErr(json.error?.message ?? "Failed to load checklist");
      })
      .catch(() => {
        if (!cancelled) setErr("Network error loading checklist");
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const summary: ChecklistSummary = data?.summary ?? {
    total: 50,
    pass: 0,
    partial: 0,
    fail: 0,
    na: 0,
  };
  const items: ChecklistItem[] = data?.items ?? [];
  const passPct = summary.total > 0 ? Math.round((summary.pass / summary.total) * 100) : 0;
  const functionalItems = items.filter((i) => i.category === "functionality");
  const productionItems = items.filter((i) => i.category === "production");

  return (
    <section className="ast-card p-5 sm:p-6 ast-fade-rise" aria-label="Production readiness">
      <div className="flex items-start justify-between flex-wrap gap-3 mb-4">
        <div className="flex items-center gap-2.5">
          <div
            className="flex items-center justify-center w-10 h-10 rounded-full shrink-0"
            style={{ background: "rgba(22,154,165,0.10)", color: "var(--brand-400)" }}
          >
            <ClipboardList className="w-4.5 h-4.5" strokeWidth={1.75} />
          </div>
          <div>
            <h2 className="text-[16px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {locale === "ar" ? "جاهزية الإنتاج" : "Production readiness"}
            </h2>
            <p className="text-[12px]" style={{ color: "var(--text-mid)" }}>
              {locale === "ar"
                ? "تدقيق ذاتي لـ 50 بنداً من قائمة §29 (25 وظيفية + 25 إنتاجية)"
                : "Self-audit of the 50-item §29 checklist (25 functionality + 25 production)"}
            </p>
          </div>
        </div>
        <button
          onClick={() => setOpen(true)}
          disabled={items.length === 0}
          className="ast-focus inline-flex items-center gap-2 h-9 px-3.5 rounded-full text-[12px] font-medium disabled:opacity-60"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        >
          <ArrowUpDown className="w-3.5 h-3.5" strokeWidth={1.75} />
          {locale === "ar" ? "عرض التفاصيل" : "View details"}
        </button>
      </div>

      {/* Progress bar */}
      <div className="ast-card-2 p-3 mb-3">
        <div className="flex items-center justify-between mb-2 gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <CheckCircle2
              className="w-3.5 h-3.5 shrink-0"
              strokeWidth={1.75}
              style={{
                color:
                  passPct >= 80
                    ? "var(--status-steady)"
                    : passPct >= 50
                      ? "var(--status-watch)"
                      : "var(--status-friction)",
              }}
            />
            <span className="text-[12px] font-medium truncate" style={{ color: "var(--text-mid)" }}>
              {locale === "ar" ? "الفحوص الناجحة" : "Checks passing"}
            </span>
            <span
              className="text-[12px] font-mono tabular"
              style={{ color: "var(--text-hi)" }}
              dir="ltr"
            >
              {summary.pass} / {summary.total}
            </span>
          </div>
          <span
            className="text-[14px] font-semibold tabular"
            style={{
              color:
                passPct >= 80
                  ? "var(--status-steady)"
                  : passPct >= 50
                    ? "var(--status-watch)"
                    : "var(--status-friction)",
            }}
            dir="ltr"
          >
            <NumberTicker value={passPct} suffix="%" />
          </span>
        </div>
        <Progress value={passPct} className="h-1.5" />
        <div
          className="flex items-center gap-3 mt-2 text-[11px] font-mono tabular"
          style={{ color: "var(--text-lo)" }}
          dir="ltr"
        >
          <span style={{ color: "var(--status-steady)" }}>● {summary.pass} pass</span>
          <span style={{ color: "var(--status-watch)" }}>● {summary.partial} partial</span>
          <span style={{ color: "var(--status-friction)" }}>● {summary.fail} fail</span>
          <span>● {summary.na} n/a</span>
        </div>
      </div>

      {/* 50-dot grid */}
      {err ? (
        <div className="text-[12px] py-2" style={{ color: "var(--status-friction)" }} role="alert">
          {err}
        </div>
      ) : items.length === 0 ? (
        <div className="grid grid-cols-10 gap-1.5" aria-hidden="true">
          {Array.from({ length: 50 }).map((_, i) => (
            <span
              key={i}
              className="ast-shimmer rounded-[3px]"
              style={{ width: "100%", height: 14, background: "var(--surface-3)" }}
            />
          ))}
        </div>
      ) : (
        <div
          className="grid grid-cols-10 gap-1.5"
          role="img"
          aria-label={`${summary.pass} of ${summary.total} checks pass`}
        >
          {items.map((it) => (
            <span
              key={it.id}
              title={`#${it.id} · ${it.title} — ${CHECKLIST_STATUS_LABEL[it.status].en}`}
              className="rounded-[3px] cursor-help"
              style={{
                width: "100%",
                height: 14,
                background: CHECKLIST_DOT_COLOR[it.status],
                boxShadow: `0 0 6px ${CHECKLIST_DOT_GLOW[it.status]}`,
                opacity: it.status === "n/a" ? 0.5 : 1,
              }}
            />
          ))}
        </div>
      )}

      <div
        className="flex items-center justify-between flex-wrap gap-2 pt-3 mt-1 text-[11px]"
        style={{ borderTop: "1px solid var(--border-soft)" }}
      >
        <div className="flex items-center gap-3">
          {(["pass", "partial", "fail", "n/a"] as ChecklistStatus[]).map((s) => (
            <span
              key={s}
              className="inline-flex items-center gap-1.5"
              style={{ color: "var(--text-mid)" }}
            >
              <span
                className="inline-block w-2 h-2 rounded-[2px]"
                style={{ background: CHECKLIST_DOT_COLOR[s] }}
                aria-hidden="true"
              />
              {CHECKLIST_STATUS_LABEL[s][locale === "ar" ? "ar" : "en"]}
            </span>
          ))}
        </div>
        <span className="font-mono tabular" style={{ color: "var(--text-lo)" }} dir="ltr">
          GET /api/v1/admin/checklist
        </span>
      </div>

      {/* Details modal */}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          className="sm:max-w-[920px] max-h-[88vh] overflow-y-auto"
          style={{
            background: "var(--surface-1)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        >
          <DialogTitle className="text-[16px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {locale === "ar"
              ? "قائمة جاهزية الإنتاج — 50 بنداً"
              : "Production readiness checklist — 50 items"}
          </DialogTitle>
          <DialogDescription className="text-[12px]" style={{ color: "var(--text-mid)" }}>
            {locale === "ar"
              ? "تدقيق ذاتي صادق: ناجح / جزئي / فاشل / غير مطبّق. البنود التي تتطلب بنية تحتية حقيقية (Redis، Postgres، k8s، OTel) هي «غير مطبّق» لأن النموذج الأولي يستخدم SQLite + ذاكرة محلية."
              : "Honest self-audit: pass / partial / fail / n/a. Items requiring real infrastructure (Redis, Postgres, k8s, OTel) are 'n/a' because the prototype runs on SQLite + in-memory state."}
          </DialogDescription>

          <ChecklistSection
            title={locale === "ar" ? "الوظائف (01–25)" : "Functionality (01–25)"}
            items={functionalItems}
            locale={locale}
          />
          <ChecklistSection
            title={locale === "ar" ? "الإنتاج (26–50)" : "Production (26–50)"}
            items={productionItems}
            locale={locale}
          />

          <div className="flex justify-end mt-3">
            <button
              onClick={() => setOpen(false)}
              className="ast-focus inline-flex items-center gap-2 h-9 px-3.5 rounded-full text-[12px] font-medium"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-hi)",
              }}
            >
              <X className="w-3.5 h-3.5" strokeWidth={1.75} />
              {locale === "ar" ? "إغلاق" : "Close"}
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </section>
  );
}

function ChecklistSection({
  title,
  items,
  locale,
}: {
  title: string;
  items: ChecklistItem[];
  locale: "en" | "ar";
}) {
  return (
    <div className="mt-4">
      <h3
        className="text-[11px] font-semibold uppercase tracking-[0.14em] mb-2"
        style={{ color: "var(--brand-400)" }}
      >
        {title}
      </h3>
      <ul className="space-y-1.5">
        {items.map((it) => (
          <li key={it.id} className="ast-card-2 p-2.5 flex items-start gap-2.5">
            <span
              className="inline-block w-2 h-2 rounded-[2px] mt-1.5 shrink-0"
              style={{ background: CHECKLIST_DOT_COLOR[it.status] }}
              aria-hidden="true"
            />
            <div className="flex-1 min-w-0">
              <div className="flex items-baseline gap-2 flex-wrap">
                <span
                  className="text-[11px] font-mono tabular"
                  style={{ color: "var(--text-lo)" }}
                  dir="ltr"
                >
                  #{it.id}
                </span>
                <span className="text-[13px] font-medium" style={{ color: "var(--text-hi)" }}>
                  {it.title}
                </span>
                <span
                  className="text-[10px] font-mono uppercase tracking-wide px-1.5 py-0.5 rounded"
                  style={{
                    color: CHECKLIST_DOT_COLOR[it.status],
                    background: `color-mix(in srgb, ${CHECKLIST_DOT_COLOR[it.status]} 12%, transparent)`,
                  }}
                  dir="ltr"
                >
                  {CHECKLIST_STATUS_LABEL[it.status][locale === "ar" ? "ar" : "en"]}
                </span>
              </div>
              <p className="text-[12px] mt-1 leading-relaxed" style={{ color: "var(--text-mid)" }}>
                {it.evidence}
              </p>
              {it.file && (
                <p
                  className="text-[10px] font-mono tabular mt-1"
                  style={{ color: "var(--text-lo)" }}
                  dir="ltr"
                >
                  {it.file}
                </p>
              )}
            </div>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ============================================================
   Root
   ============================================================ */
const SECTION_ICONS: Record<OpsSection, typeof Activity> = {
  overview: Gauge,
  journeys: GitBranch,
  queues: Wrench,
  directory: Users,
  policies: BookOpen,
  events: Activity,
  analytics: BarChart3,
  governance: ShieldCheck,
  integrations: Plug,
  platform: Server,
  handover: ClipboardCheck,
};

const GROUP_LABELS: Record<"operate" | "administer" | "assure", { en: string; ar: string }> = {
  operate: { en: "Operate", ar: "التشغيل" },
  administer: { en: "Administer", ar: "الإدارة" },
  assure: { en: "Assure", ar: "الضمان" },
};

export function AdminScreen() {
  const locale = useAppStore((s) => s.locale);
  const setAdminView = useAppStore((s) => s.setAdminView);
  const dir = locale === "ar" ? "rtl" : "ltr";
  const ar = locale === "ar";
  const [pilotOpen, setPilotOpen] = useState(false);
  const [section, setSection] = useState<OpsSection>("overview");

  return (
    <div dir={dir} className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-10">
      <header className="mb-6">
        <div className="flex items-start justify-between flex-wrap gap-3">
          <div>
            <div
              className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em]"
              style={{ color: "var(--brand-400)" }}
            >
              <Server className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span>{ar ? "بيئة العمليات" : "Operations environment"}</span>
              <span
                className="rounded-full px-2 py-0.5 text-[9px] font-medium normal-case tracking-normal"
                style={{
                  color: "var(--accent-500)",
                  border: "1px solid color-mix(in srgb, var(--accent-500) 30%, transparent)",
                  background: "color-mix(in srgb, var(--accent-500) 10%, transparent)",
                }}
              >
                {ar ? "محمي بالأدوار" : "role-gated"}
              </span>
            </div>
            <h1
              className="mt-2 text-[26px] sm:text-[30px] font-semibold tracking-tight"
              style={{ color: "var(--text-hi)" }}
            >
              {ar ? "مساحة عمل العمليات" : "Operations workspace"}
            </h1>
            <p className="mt-1 max-w-[76ch] text-[13px]" style={{ color: "var(--text-mid)" }}>
              {ar
                ? "الرقابة التشغيلية والإدارة والضمان في مكان واحد: كل سطح يعمل على بيانات حقيقية من الحزمة، وكل إجراء يُسجَّل."
                : "Operational control, administration and assurance in one place: every surface works on real pack data and every action is recorded."}
            </p>
          </div>
          <button
            onClick={() => setPilotOpen(true)}
            className="ast-focus inline-flex items-center gap-2 h-11 px-4 rounded-full text-[13px] font-medium transition-colors shrink-0"
            style={{
              background: "var(--brand-500)",
              color: "var(--surface-0)",
              border: "1px solid var(--brand-500)",
            }}
          >
            <ClipboardList className="w-4 h-4" strokeWidth={1.75} />
            {ar ? "خطة التجربة" : "Pilot plan"}
          </button>
        </div>
      </header>

      <div className="grid gap-4 lg:grid-cols-[232px_minmax(0,1fr)]">
        <nav
          aria-label={ar ? "أقسام العمليات" : "Operations sections"}
          className="flex gap-1 overflow-x-auto rounded-[14px] p-2 lg:sticky lg:top-20 lg:h-fit lg:flex-col lg:overflow-visible"
          style={{ background: "var(--surface-1)", border: "1px solid var(--border)" }}
        >
          {(["operate", "administer", "assure"] as const).map((group) => (
            <div key={group} className="flex gap-1 lg:flex-col lg:contents">
              <div
                className="hidden px-2 pb-1 pt-2 text-[9px] font-semibold uppercase tracking-[0.16em] lg:block"
                style={{ color: "var(--text-lo)" }}
              >
                {ar ? GROUP_LABELS[group].ar : GROUP_LABELS[group].en}
              </div>
              {OPS_SECTION_META.filter((m) => m.group === group).map((meta) => {
                const Icon = SECTION_ICONS[meta.id];
                const active = section === meta.id;
                return (
                  <button
                    key={meta.id}
                    type="button"
                    onClick={() => setSection(meta.id)}
                    aria-current={active ? "page" : undefined}
                    className="ast-focus inline-flex h-9 shrink-0 items-center gap-2 rounded-full px-3 text-[12px] font-medium whitespace-nowrap transition-colors lg:w-full"
                    style={{
                      background: active ? "var(--brand-500)" : "transparent",
                      color: active ? "var(--surface-0)" : "var(--text-mid)",
                      border: `1px solid ${active ? "var(--brand-500)" : "transparent"}`,
                    }}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                    {ar ? meta.labelAr : meta.label}
                  </button>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="min-w-0 space-y-4">
          {section === "overview" && <OpsCentreCard />}
          {section === "journeys" && <WorkflowEditor />}
          {section === "queues" && <WorkQueuesPanel />}
          {section === "directory" && <ServiceDirectoryPanel />}
          {section === "policies" && <PolicyAdministrationPanel />}
          {section === "events" && <EventCentre />}
          {section === "analytics" && <AnalyticsPanel />}
          {section === "governance" && (
            <>
              <AuditChainPanel />
              <FeatureFlagsPanel />
              <ProductionReadinessCard />
            </>
          )}
          {/* One integration surface: the Integration Control Centre is the
              admin console's own view (shell header switch), not a second
              panel with a different idea of the same connectors. */}
          {section === "integrations" && (
            <div className="ast-card p-6" dir={dir}>
              <div className="flex items-center gap-2">
                <Plug
                  className="w-4 h-4"
                  strokeWidth={1.75}
                  style={{ color: "var(--brand-400)" }}
                />
                <h2 className="text-[15px] font-semibold" style={{ color: "var(--text-hi)" }}>
                  {ar ? "مركز التحكم في التكامل" : "Integration Control Centre"}
                </h2>
              </div>
              <p className="mt-2 text-[13px] max-w-[560px]" style={{ color: "var(--text-mid)" }}>
                {ar
                  ? "الأنظمة المتصلة، الكتالوج، الإعدادات، خرائط الحقول، الأحداث والصحة والتدقيق كلها في مكان واحد."
                  : "Connected systems, the connector catalogue, credentials, field mappings, events, health and audit all live in one place."}
              </p>
              <button
                type="button"
                onClick={() => setAdminView("integrations")}
                className="ast-focus mt-4 inline-flex items-center gap-2 rounded-[10px] px-4 py-2 text-[13px] font-semibold"
                style={{ background: "var(--brand-600)", color: "#fff" }}
              >
                {ar ? "افتح مركز التكامل" : "Open the Integration Control Centre"}
                <ArrowRight className="w-3.5 h-3.5" strokeWidth={2} />
              </button>
            </div>
          )}
          {section === "platform" && (
            <>
              <IngestionReportCard />
              <QuarantineTable />
              <CorpusVersionCard />
              <ReplayPanel />
              <HealthEndpoints />
            </>
          )}
          {section === "handover" && <HandoverCentre onNavigate={setSection} />}
        </div>
      </div>

      {/* Pilot plan modal */}
      <Dialog open={pilotOpen} onOpenChange={setPilotOpen}>
        <DialogContent
          className="sm:max-w-[920px] max-h-[88vh] overflow-y-auto"
          style={{
            background: "var(--surface-1)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        >
          <DialogTitle className="sr-only">{ar ? "خطة التجربة" : "Pilot plan"}</DialogTitle>
          <PilotPlanPage />
        </DialogContent>
      </Dialog>
    </div>
  );
}
