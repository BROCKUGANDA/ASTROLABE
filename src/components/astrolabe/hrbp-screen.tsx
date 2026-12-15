"use client";

/* ============================================================
   ASTROLABE — HRBP Screen (early-warning console, PRD §10, §14)
   Three sub-views via `hrbpView`:
     · queue    — ranked band-severity list with claim + open-packet
     · employee — escalation packet preview with consent statement
     · stalls   — stage × owner-group heatmap with k≥5 suppression
   HRBP queue never shows free-text comments. Pulse summary only
   shared when employee opted in (server-enforced).
   ============================================================ */

import { useCallback, useEffect, useMemo, useState } from "react";
import { motion, AnimatePresence } from "framer-motion";
import { format } from "date-fns";
import {
  ListOrdered,
  User,
  Grid3X3,
  ChevronRight,
  AlertTriangle,
  RotateCcw,
  Clock,
  Hand,
  Send,
  Edit3,
  UserCog,
  ShieldCheck,
  Lock,
  CheckCircle2,
  ArrowLeft,
  Info,
  Hourglass,
  Filter,
  RefreshCw,
  Mail,
  Activity,
  ListChecks,
  CalendarClock,
  GitBranch,
  Inbox,
  Gavel,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import {
  BandChip,
  SignalBadge,
  StatusChip,
  type Band as BandT,
} from "@/components/astrolabe/widgets";
import { HrbpDigestModal } from "@/components/astrolabe/hrbp-digest-modal";
import { MobilityWorkbench } from "@/components/astrolabe/mobility-workbench";
import { Tilt3D, NumberTicker, RevealOnScroll } from "@/components/astrolabe/micro-interactions";
import { SignalWeightBar } from "@/components/astrolabe/signal-weight-bar";
import { TimelineSparkline } from "@/components/astrolabe/timeline-sparkline";
import { InstrumentDial, ScanLineOverlay } from "@/components/astrolabe/instrument-dial";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogClose,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "sonner";
import { cn } from "@/lib/utils";
import { hrbps as ALL_HRBPS } from "@/lib/data/pack";

/* ---------- Types ---------- */

type Purpose =
  | "journey_assistance"
  | "pulse_capture"
  | "share_pulse_summary"
  | "comment_retention"
  | "aggregate_analytics"
  | "manager_visibility";

interface QueueItem {
  employeeId: string;
  employeeName: string;
  journeyType: "onboarding" | "mobility";
  stage: string;
  band: BandT;
  score: number;
  topSignals: { code: string; weight: number; description: string }[];
  /** Last 10 events for the hover-expand preview sparkline. */
  recentEvents?: { occurredAt: string; type: string }[];
  leadTimeHours: number;
  suggestedOwner: { id: string; name: string; role: string; email: string } | null;
}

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
    descriptionAr: string;
    evidenceRefs: string[];
    hardTrip?: boolean;
    forceBlocked?: boolean;
  }[];
  suppressedFamilies: string[];
  stage: string;
  dayInStage: number;
}

interface EngineTrace {
  stageInference: { stage: string; reason: string };
  signalsFired: { code: string; weight: number; family: string; evidence: string[] }[];
  signalsSuppressed: { family: string; reason: string }[];
  band: { score: number; band: BandT; hardTrips: string[]; forcedBlocked: boolean };
  nextBestStep: { stepKey: string; reason: string } | null;
  servedFrom: string;
  degraded: string[];
}

interface EscalationPacket {
  id: string;
  employeeId: string;
  employeeName: string;
  journeyType: string;
  stage: string;
  dayInStage: number;
  locale: string;
  band: string;
  score: number;
  topSignals: { code: string; weight: number; description: string; evidenceRefs: string[] }[];
  timeline: { occurredAt: string; stepKey: string; type: string; targetVsActual?: string }[];
  blockedDownstream: string[];
  openRequests: {
    ref: string;
    type: string;
    ownerGroup: string;
    ageHours: number;
    reassignCount: number;
  }[];
  decisionRequested: string;
  namedOwner: { id: string; name: string; role: string; email: string };
  backupOwner?: { id: string; name: string; role: string; email: string };
  consentStatement: {
    sharedWithHrbp: string[];
    withheld: string[];
    freeTextExcluded: boolean;
  };
  createdAt: string;
}

interface StallsCell {
  stage: string;
  ownerGroup: string;
  suppressed: boolean;
  reason?: string;
  n?: number;
  employeeCount?: number;
  /** Fraction of the open steps that are blocked or waiting on someone. */
  stalledShare?: number;
  /** Null when no step in the cell has a recorded start — unknown, not zero. */
  medianDaysOpen?: number | null;
  breachRate?: number | null;
  reassignmentRate?: number;
}

interface ApiEnvelope<T> {
  ok: boolean;
  data: T | null;
  meta: { requestId: string; asOf: string; servedFrom: string };
  error: { code: string; message: string; hint?: string } | null;
}

/* ---------- Stage labels ---------- */
const STAGE_LABELS: Record<string, { en: string; ar: string }> = {
  pre_boarding: { en: "Pre-boarding", ar: "ما قبل الالتحاق" },
  visa_processing: { en: "Visa Processing", ar: "معالجة التأشيرة" },
  first_day: { en: "First Day", ar: "اليوم الأول" },
  first_week: { en: "First Week", ar: "الأسبوع الأول" },
  first_90: { en: "First 90 Days", ar: "أول 90 يوماً" },
  transfer_approved: { en: "Transfer Approved", ar: "تمت الموافقة على النقل" },
  handover: { en: "Handover", ar: "التسليم" },
  effective_date: { en: "Effective Date", ar: "تاريخ السريان" },
  settle_new_role: { en: "Settling In", ar: "الاستقرار" },
};

function stageLabel(key: string, locale: "en" | "ar"): string {
  const e = STAGE_LABELS[key];
  if (!e) return key;
  return locale === "ar" ? e.ar : e.en;
}

function bandSortIndex(b: BandT): number {
  return { steady: 0, watch: 1, friction: 2, blocked: 3 }[b];
}

/* ============================================================
   Skeleton
   ============================================================ */
function QueueSkeleton() {
  return (
    <div className="space-y-3" aria-hidden="true">
      {Array.from({ length: 4 }).map((_, i) => (
        <div key={i} className="ast-card p-4 h-24 ast-shimmer rounded-[12px]" />
      ))}
    </div>
  );
}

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
          The queue can&apos;t be loaded right now.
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
   Sub-view tabs
   ============================================================ */
function HrbpTabs() {
  const locale = useAppStore((s) => s.locale);
  const view = useAppStore((s) => s.hrbpView);
  const setView = useAppStore((s) => s.setHrbpView);
  const TABS: { id: typeof view; label: string; labelAr: string; Icon: typeof ListOrdered }[] = [
    { id: "queue", label: "Queue", labelAr: "القائمة", Icon: ListOrdered },
    { id: "employee", label: "Packet", labelAr: "الطرد", Icon: User },
    { id: "stalls", label: "Stalls", labelAr: "الاختناقات", Icon: Grid3X3 },
    { id: "mobility", label: "Mobility", labelAr: "الانتقال", Icon: GitBranch },
  ];
  return (
    <div
      className="inline-flex items-center gap-1 p-1 rounded-full"
      style={{ background: "var(--surface-2)", border: "1px solid var(--border)" }}
      role="tablist"
    >
      {TABS.map((t) => {
        const Icon = t.Icon;
        const isActive = view === t.id;
        return (
          <button
            key={t.id}
            onClick={() => setView(t.id)}
            aria-selected={isActive}
            role="tab"
            className="ast-focus inline-flex items-center gap-1.5 h-9 px-3 sm:px-4 rounded-full text-[12px] font-medium transition-colors"
            style={{
              background: isActive ? "var(--brand-500)" : "transparent",
              color: isActive ? "var(--surface-0)" : "var(--text-mid)",
            }}
          >
            <Icon className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span className="hidden sm:inline">{locale === "ar" ? t.labelAr : t.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/* ============================================================
   Queue view
   ============================================================ */
function QueueView({ onOpenPacket }: { onOpenPacket: (employeeId: string) => void }) {
  const locale = useAppStore((s) => s.locale);
  const [items, setItems] = useState<QueueItem[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [claiming, setClaiming] = useState<string | null>(null);
  /**
   * Claims made in this session. The claim itself is durable (it is in the
   * audit chain and the employee was notified through the real notification
   * store); the badge on the card is per-session, because the queue is
   * rebuilt from the pack on every load. The toast says both.
   */
  const [claimed, setClaimed] = useState<
    Record<string, { by: string; at: string; notified: boolean; reasons: string[] }>
  >({});

  const fetchQ = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      // The queue is pulse-derived, so the server requires a declared purpose
      // on the read and writes it into the audit chain. This screen is the
      // early-warning surface, which is exactly that purpose.
      const res = await fetch("/api/v1/hrbp/queue", {
        cache: "no-store",
        headers: { "X-Purpose": "early_warning" },
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: ApiEnvelope<{ items: QueueItem[] }> = await res.json();
      if (!json.ok || !json.data) throw new Error(json.error?.message ?? "Unknown error");
      setItems(json.data.items);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Network error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchQ();
  }, [fetchQ]);

  const handleClaim = useCallback(
    async (item: QueueItem) => {
      setClaiming(item.employeeId);
      try {
        // A real claim: the server writes it to the audit chain and puts a
        // notification through the delivery policy, then tells us what it did.
        const res = await fetch("/api/v1/hrbp/queue/claim", {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Purpose": "early_warning" },
          body: JSON.stringify({ employeeId: item.employeeId }),
        });
        const json = (await res.json().catch(() => null)) as {
          ok: boolean;
          data?: {
            claimedByName?: string;
            claimedAt?: string;
            notification?: { status: string; reasons: string[]; id: string | null };
          };
          error?: { message?: string };
        } | null;
        if (!res.ok || !json?.ok || !json.data) {
          throw new Error(json?.error?.message ?? `HTTP ${res.status}`);
        }
        const notification = json.data.notification;
        setClaimed((prev) => ({
          ...prev,
          [item.employeeId]: {
            by: json.data?.claimedByName ?? "you",
            at: json.data?.claimedAt ?? new Date().toISOString(),
            notified: notification?.status === "delivered",
            reasons: notification?.reasons ?? [],
          },
        }));
        const who = json.data?.claimedByName ?? "You";
        if (notification?.status === "delivered") {
          toast.success(locale === "ar" ? "تولّيت الحالة" : "Case claimed", {
            description: `${item.employeeName} · ${item.employeeId} · ${
              locale === "ar" ? "أُبلغ الموظف" : "the employee was notified"
            }`,
          });
        } else {
          // The claim is recorded either way, but the message was held back by
          // policy — say which policy, rather than claiming a notification
          // that never left the server.
          toast.success(locale === "ar" ? "تولّيت الحالة" : "Case claimed", {
            description: `${item.employeeName} · ${item.employeeId} · ${
              locale === "ar"
                ? `لم يُبلَّغ الموظف (${notification?.reasons.join(", ") || "policy"})`
                : `the employee was not notified (${notification?.reasons.join(", ") || "policy"})`
            }`,
          });
        }
      } catch (e) {
        toast.error(locale === "ar" ? "تعذّر تولّي الحالة" : "Couldn't claim the case", {
          description: e instanceof Error ? e.message : undefined,
        });
      } finally {
        setClaiming(null);
      }
    },
    [locale],
  );

  if (loading) return <QueueSkeleton />;
  if (err) return <ErrorBanner message={err} onRetry={fetchQ} />;
  if (!items) return null;

  const active = items.filter((i) => bandSortIndex(i.band) >= 2); // friction + blocked
  const rest = items.filter((i) => bandSortIndex(i.band) < 2);

  return (
    <div>
      <div className="flex items-center justify-between mb-4 flex-wrap gap-3">
        <div>
          <h2 className="text-[17px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {locale === "ar" ? "قائمة أول من يحتاج مساعدة" : "Who needs help first"}
          </h2>
          <p className="text-[13px] mt-1" style={{ color: "var(--text-mid)" }}>
            {locale === "ar"
              ? `${active.length} موظف في احتكاك أو أعلى اليوم.`
              : `${active.length} employee${active.length === 1 ? "" : "s"} in Friction or above today.`}
          </p>
        </div>
        <button
          onClick={fetchQ}
          className="ast-focus inline-flex items-center gap-2 h-9 px-3 rounded-full text-[12px] font-medium"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-mid)",
          }}
        >
          <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.75} />
          {locale === "ar" ? "تحديث" : "Refresh"}
        </button>
      </div>

      {active.length === 0 ? (
        <div className="ast-card p-10 flex flex-col items-center text-center">
          <div
            className="flex items-center justify-center w-14 h-14 rounded-full mb-4"
            style={{ background: "rgba(14,159,110,0.10)", color: "var(--status-steady)" }}
          >
            <CheckCircle2 className="w-6 h-6" strokeWidth={1.75} />
          </div>
          <p className="text-[15px] font-medium" style={{ color: "var(--text-hi)" }}>
            {locale === "ar"
              ? "لا أحد في احتكاك أو أعلى اليوم."
              : "No one in Friction or above today."}
          </p>
          <p className="text-[13px] mt-1" style={{ color: "var(--text-mid)" }}>
            {locale === "ar"
              ? "تحقق لاحقاً، أو تصفّح بقية القائمة أدناه."
              : "Check back later, or browse the watch list below."}
          </p>
        </div>
      ) : (
        <ul className="space-y-3 mb-8">
          {active.map((item, i) => (
            <QueueRow
              key={item.employeeId}
              item={item}
              rank={i + 1}
              index={i}
              claiming={claiming === item.employeeId}
              claim={claimed[item.employeeId]}
              onClaim={() => handleClaim(item)}
              onOpen={() => onOpenPacket(item.employeeId)}
            />
          ))}
        </ul>
      )}

      {/* Watch + steady (collapsed by default-ish) */}
      {rest.length > 0 && (
        <details className="ast-card p-4" style={{ borderColor: "var(--border-soft)" }}>
          <summary
            className="cursor-pointer text-[13px] font-medium flex items-center gap-2"
            style={{ color: "var(--text-mid)" }}
          >
            <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.75} />
            {locale === "ar"
              ? `${rest.length} موظف تحت المراقبة أو مستقر`
              : `${rest.length} on watch or steady`}
          </summary>
          <ul className="mt-3 space-y-2">
            {rest.map((item, i) => (
              <QueueRow
                key={item.employeeId}
                item={item}
                rank={active.length + i + 1}
                index={i}
                claiming={claiming === item.employeeId}
                claim={claimed[item.employeeId]}
                onClaim={() => handleClaim(item)}
                onOpen={() => onOpenPacket(item.employeeId)}
                compact
              />
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

function QueueRow({
  item,
  rank,
  index,
  claiming,
  claim,
  onClaim,
  onOpen,
  compact = false,
}: {
  item: QueueItem;
  rank: number;
  index: number;
  claiming: boolean;
  claim?: { by: string; at: string; notified: boolean; reasons: string[] };
  onClaim: () => void;
  onOpen: () => void;
  compact?: boolean;
}) {
  const locale = useAppStore((s) => s.locale);
  const reducedMotion = useAppStore((s) => s.reducedMotion);
  const leadDays = Math.max(0, Math.round(item.leadTimeHours / 24));

  // Hover-expand state.
  // Desktop (pointer: fine) → hover reveals preview.
  // Mobile  (pointer: coarse) → tap chevron toggles preview.
  const [isHover, setIsHover] = useState(false);
  const [isTapped, setIsTapped] = useState(false);

  // Band → accent colour (left bar + glow).
  const bandAccent: Record<BandT, string> = {
    steady: "var(--status-steady)",
    watch: "var(--status-watch)",
    friction: "var(--status-friction)",
    blocked: "var(--status-blocked)",
  };
  const accent = bandAccent[item.band];

  // Spring drop-in stagger (40ms per item, capped at 0.3s = ~8 items).
  const springDelay = reducedMotion ? 0 : Math.min(index * 0.04, 0.3);

  const isPreviewOpen = isHover || isTapped;

  return (
    <motion.li
      initial={reducedMotion ? false : { opacity: 0, y: 12 }}
      animate={{ opacity: 1, y: 0 }}
      transition={
        reducedMotion
          ? { duration: 0 }
          : { type: "spring", stiffness: 220, damping: 26, delay: springDelay }
      }
    >
      <Tilt3D maxDeg={2}>
        <div
          className={cn("relative ast-card", compact ? "p-3" : "p-4 sm:p-5")}
          style={{
            // Depth shadow on hover / preview-open (180ms).
            boxShadow: isPreviewOpen ? "var(--e3)" : "var(--e2)",
            borderColor: isPreviewOpen ? "rgba(22,154,165,0.35)" : undefined,
            transition:
              "box-shadow 180ms var(--ease-standard), border-color 180ms var(--ease-standard)",
          }}
          onMouseEnter={() => setIsHover(true)}
          onMouseLeave={() => {
            setIsHover(false);
          }}
        >
          {/* Band-coloured left accent bar — at-a-glance scanning */}
          <div
            aria-hidden="true"
            className="absolute left-0 top-0 bottom-0 rounded-l-[14px] pointer-events-none"
            style={{
              width: 3,
              background: accent,
              boxShadow: `0 0 10px ${accent}55`,
            }}
          />

          <div className="flex items-start gap-3 sm:gap-4 flex-wrap pl-1">
            {/* Rank + band + score */}
            <div className="flex items-center gap-3 shrink-0">
              <span className="text-[12px] tabular font-mono" style={{ color: "var(--text-lo)" }}>
                #{rank}
              </span>
              <BandChip band={item.band} score={item.score} locale={locale} size="lg" />
            </div>

            {/* Name + stage */}
            <div className="flex-1 min-w-0">
              <p className="text-[15px] font-medium truncate" style={{ color: "var(--text-hi)" }}>
                {item.employeeName}
              </p>
              <p className="text-[12px] mt-0.5" style={{ color: "var(--text-mid)" }}>
                {stageLabel(item.stage, locale)}
                <span className="mx-1.5">·</span>
                <span className="tabular">
                  {locale === "ar"
                    ? `أول إشارة قبل ${leadDays} يوم`
                    : `first signal ${leadDays} day${leadDays === 1 ? "" : "s"} ago`}
                </span>
                <span className="mx-1.5">·</span>
                <span className="tabular" style={{ color: "var(--text-lo)" }}>
                  {locale === "ar" ? "النتيجة " : "score "}
                  <NumberTicker value={item.score} />
                </span>
              </p>

              {/* Top signals */}
              {item.topSignals.length > 0 && (
                <div className="flex items-center gap-1.5 mt-2 flex-wrap">
                  {item.topSignals.map((s, i) => (
                    <SignalBadge
                      key={`${s.code}-${i}`}
                      code={s.code}
                      weight={s.weight}
                      hardTrip={s.code.startsWith("DP") || s.code.startsWith("MB")}
                    />
                  ))}
                </div>
              )}
            </div>

            {/* Suggested owner + actions */}
            <div className="flex items-center gap-2 shrink-0 ml-auto">
              {item.suggestedOwner && (
                <div className="hidden md:flex flex-col items-end text-right">
                  <span
                    className="text-[11px] uppercase tracking-[0.1em]"
                    style={{ color: "var(--text-lo)" }}
                  >
                    {locale === "ar" ? "المقترح" : "Suggested"}
                  </span>
                  <span className="text-[12px] font-medium" style={{ color: "var(--text-hi)" }}>
                    {item.suggestedOwner.name}
                  </span>
                </div>
              )}
              {/* Mobile-only tap-to-expand chevron (coarse pointer) */}
              <button
                onClick={() => setIsTapped((v) => !v)}
                aria-expanded={isTapped}
                aria-label={
                  isTapped
                    ? locale === "ar"
                      ? "إخفاء المعاينة"
                      : "Hide preview"
                    : locale === "ar"
                      ? "إظهار المعاينة"
                      : "Show preview"
                }
                className="ast-focus md:hidden inline-flex items-center justify-center w-9 h-9 rounded-full"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  color: "var(--text-mid)",
                }}
              >
                <ChevronRight
                  className="w-4 h-4 transition-transform"
                  strokeWidth={1.75}
                  style={{
                    transform: isTapped ? "rotate(90deg)" : "rotate(0deg)",
                  }}
                />
              </button>
              {claim ? (
                // Claimed in this session: the claim is in the audit chain,
                // and the badge says whether the employee was told.
                <span
                  className="inline-flex items-center gap-1.5 h-9 px-3 rounded-full text-[12px] font-medium"
                  style={{
                    background: "rgba(22,154,165,0.10)",
                    border: "1px solid rgba(22,154,165,0.30)",
                    color: "var(--brand-400)",
                  }}
                >
                  <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                  {locale === "ar" ? "تولّيتها" : "Claimed"}
                </span>
              ) : (
                <button
                  onClick={onClaim}
                  disabled={claiming}
                  className="ast-focus inline-flex items-center gap-1.5 h-9 px-3 rounded-full text-[12px] font-medium transition-colors disabled:opacity-50"
                  style={{
                    background: "var(--surface-2)",
                    border: "1px solid var(--border)",
                    color: "var(--text-hi)",
                  }}
                >
                  <Hand className="w-3.5 h-3.5" strokeWidth={1.75} />
                  {claiming
                    ? locale === "ar"
                      ? "..."
                      : "Claiming…"
                    : locale === "ar"
                      ? "تولّى"
                      : "Claim"}
                </button>
              )}
              <button
                onClick={onOpen}
                className="ast-focus inline-flex items-center gap-1.5 h-9 px-3 rounded-full text-[12px] font-medium transition-colors"
                style={{
                  background: "var(--brand-500)",
                  color: "var(--surface-0)",
                  border: "1px solid var(--brand-500)",
                }}
              >
                {locale === "ar" ? "افتح الطرد" : "Open packet"}
                <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.75} />
              </button>
            </div>
          </div>

          {/* Hover-expand preview panel (desktop hover / mobile tap). */}
          <AnimatePresence initial={false}>
            {isPreviewOpen && (
              <motion.div
                key="preview"
                initial={reducedMotion ? false : { height: 0, opacity: 0 }}
                animate={{ height: "auto", opacity: 1 }}
                exit={reducedMotion ? { opacity: 0 } : { height: 0, opacity: 0 }}
                transition={
                  reducedMotion
                    ? { duration: 0 }
                    : {
                        type: "spring",
                        stiffness: 240,
                        damping: 28,
                        duration: 0.24,
                      }
                }
                className="overflow-hidden"
              >
                <div className="ast-card-glass p-4 mt-3 ml-1 space-y-3">
                  {/* Top 3 signals with weight bars */}
                  <div>
                    <h5
                      className="text-[10px] uppercase tracking-[0.14em] font-medium mb-2"
                      style={{ color: "var(--text-lo)" }}
                    >
                      {locale === "ar" ? "أبرز الإشارات" : "Top signals"}
                    </h5>
                    <ul className="space-y-2.5">
                      {item.topSignals.length === 0 && (
                        <li className="text-[12px]" style={{ color: "var(--text-mid)" }}>
                          {locale === "ar" ? "لا إشارات." : "No signals."}
                        </li>
                      )}
                      {item.topSignals.map((s, i) => (
                        <li key={`${s.code}-${i}`}>
                          <SignalWeightBar
                            code={s.code}
                            weight={s.weight}
                            family={s.code.split("-")[0]}
                            hardTrip={s.code.startsWith("DP") || s.code.startsWith("MB")}
                            variant="detailed"
                            description={s.description}
                            locale={locale}
                          />
                        </li>
                      ))}
                    </ul>
                  </div>

                  {/* Timeline sparkline */}
                  <div>
                    <h5
                      className="text-[10px] uppercase tracking-[0.14em] font-medium mb-2"
                      style={{ color: "var(--text-lo)" }}
                    >
                      {locale === "ar" ? "آخر 10 أحداث" : "Recent activity"}
                    </h5>
                    <TimelineSparkline events={item.recentEvents ?? []} locale={locale} />
                  </div>

                  {/* Open full packet */}
                  <div className="pt-1">
                    <button
                      onClick={onOpen}
                      className="ast-focus inline-flex items-center gap-1.5 h-9 px-3 rounded-full text-[12px] font-medium transition-colors"
                      style={{
                        background: "rgba(22,154,165,0.10)",
                        color: "var(--brand-400)",
                        border: "1px solid rgba(22,154,165,0.30)",
                      }}
                    >
                      {locale === "ar" ? "افتح الطرد الكامل" : "Open full packet"}
                      <ChevronRight className="w-3.5 h-3.5" strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              </motion.div>
            )}
          </AnimatePresence>
        </div>
      </Tilt3D>
    </motion.li>
  );
}

/* ============================================================
   Packet-preview helpers — Track 2 (LeadTimeBar),
   Track 3 (SectionDivider), Track 4 (event color map)
   ============================================================ */

/**
 * Parses `elapsed:Xh` from a signal's evidenceRefs (written by the
 * engine at lib/engine/engine.ts) and returns the hours elapsed since
 * the underlying step started. Used to drive the lead-time bar so the
 * HRBP gets a visual sense of "how long has this been brewing".
 */
function parseElapsedHours(evidenceRefs: string[]): number | null {
  for (const ref of evidenceRefs) {
    const m = ref.match(/^elapsed:([\d.]+)h$/);
    if (m) return parseFloat(m[1]);
  }
  return null;
}

/** Bar fill colour by lead-time bucket (Track 2 spec). */
function leadTimeColor(days: number): string {
  if (days < 3) return "var(--brand-500)"; // teal — fresh
  if (days <= 7) return "var(--status-watch)"; // amber — brewing
  return "var(--status-friction)"; // red — stale
}

/* LeadTimeBar — horizontal bar showing how long ago the signal fired
   relative to NOW. Animated fill on mount (480ms ease-out). Respects
   prefers-reduced-motion via the store's `reducedMotion` flag. */
function LeadTimeBar({ evidenceRefs, locale }: { evidenceRefs: string[]; locale: "en" | "ar" }) {
  const reducedMotion = useAppStore((s) => s.reducedMotion);
  const elapsedHours = useMemo(() => parseElapsedHours(evidenceRefs), [evidenceRefs]);

  const [animateW, setAnimateW] = useState<number | null>(null);
  useEffect(() => {
    if (reducedMotion) return;
    if (elapsedHours === null) return;
    const id = window.setTimeout(() => setAnimateW(1), 16);
    return () => window.clearTimeout(id);
  }, [elapsedHours, reducedMotion]);

  if (elapsedHours === null) return null;

  const MAX_DAYS = 14; // bar caps at 14 days
  const days = elapsedHours / 24;
  const daysAgo = Math.max(0, Math.round(days));
  const frac = Math.min(1, days / MAX_DAYS);
  const color = leadTimeColor(days);
  const shown = reducedMotion || animateW !== null ? frac : 0;

  const label =
    daysAgo === 0
      ? locale === "ar"
        ? "اليوم"
        : "today"
      : locale === "ar"
        ? `قبل ${daysAgo} يوم`
        : `${daysAgo} day${daysAgo === 1 ? "" : "s"} ago`;

  return (
    <div className="mt-2.5">
      <div className="flex items-center gap-2">
        <div
          className="flex-1 min-w-0 rounded-full overflow-hidden relative"
          style={{
            height: 6,
            background: "var(--surface-3)",
            border: `1px solid ${color}22`,
          }}
          role="meter"
          aria-valuetext={`${daysAgo} days ago`}
          aria-valuemin={0}
          aria-valuemax={MAX_DAYS}
          aria-valuenow={daysAgo}
        >
          <motion.div
            className="h-full rounded-full"
            style={{
              background: `linear-gradient(90deg, ${color}, ${color}cc)`,
              boxShadow: `0 0 6px ${color}55`,
            }}
            initial={false}
            animate={{ width: `${shown * 100}%` }}
            transition={reducedMotion ? { duration: 0 } : { duration: 0.48, ease: [0, 0, 0.2, 1] }}
          />
        </div>
        <span
          className="font-mono text-[10px] font-semibold tabular shrink-0"
          style={{ color, minWidth: 92, textAlign: "right" }}
          dir="ltr"
        >
          {label}
        </span>
      </div>
    </div>
  );
}

/* SectionDivider — teal hairline divider with a small section icon.
   Used to separate each packet-preview section (Track 3 spec). */
function SectionDivider({ icon: Icon, label }: { icon: typeof Activity; label: string }) {
  return (
    <div className="flex items-center gap-2 mb-3">
      <div
        className="flex items-center justify-center w-6 h-6 rounded-full shrink-0"
        style={{
          background: "rgba(22,154,165,0.10)",
          border: "1px solid rgba(22,154,165,0.28)",
        }}
        aria-hidden="true"
      >
        <Icon className="w-3 h-3" strokeWidth={1.75} style={{ color: "var(--brand-400)" }} />
      </div>
      <h4
        className="text-[11px] uppercase tracking-[0.12em] font-medium shrink-0"
        style={{ color: "var(--text-lo)" }}
      >
        {label}
      </h4>
      <div
        className="flex-1 h-px min-w-[20px]"
        style={{
          background: "linear-gradient(90deg, rgba(22,154,165,0.28), rgba(22,154,165,0))",
        }}
        aria-hidden="true"
      />
    </div>
  );
}

/**
 * Event-type → colour map, kept in sync with TimelineSparkline's
 * internal palette (timeline-sparkline.tsx) so the timeline list dots
 * match the sparkline dots exactly.
 */
const EVENT_TYPE_COLOR: Record<string, string> = {
  completed: "var(--status-steady)",
  started: "var(--brand-400)",
  blocked: "var(--status-friction)",
  waiting_employee: "var(--accent-500)",
  waiting_owner: "var(--status-watch)",
  done: "var(--status-steady)",
  acknowledged: "var(--brand-400)",
  submitted: "var(--brand-400)",
  resolved: "var(--status-steady)",
  skipped: "var(--text-lo)",
};

function eventColor(type: string): string {
  return EVENT_TYPE_COLOR[type] ?? "var(--text-lo)";
}

/* ============================================================
   Employee (escalation packet) view
   ============================================================ */
function EmployeeView({ employeeId, onBack }: { employeeId: string; onBack: () => void }) {
  const locale = useAppStore((s) => s.locale);
  const reducedMotion = useAppStore((s) => s.reducedMotion);
  const [assessment, setAssessment] = useState<Assessment | null>(null);
  const [trace, setTrace] = useState<EngineTrace | null>(null);
  const [packet, setPacket] = useState<EscalationPacket | null>(null);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [decision, setDecision] = useState("");
  const [sharePulse, setSharePulse] = useState(false);
  const [namedOwnerId, setNamedOwnerId] = useState<string>("HRBP-1");
  const [editMode, setEditMode] = useState(false);
  const [building, setBuilding] = useState(false);
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState(false);
  const [confirmOpen, setConfirmOpen] = useState(false);
  /**
   * The notification the employee actually received when the packet was
   * built. The server delivers it through the real notification store, and
   * it may be held back by policy — so the handover toast reports what
   * happened rather than announcing a message that was never sent.
   */
  const [packetNotificationId, setPacketNotificationId] = useState<string | null>(null);

  const fetchAssessment = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetch(`/api/v1/journey/${encodeURIComponent(employeeId)}/assessment`, {
        cache: "no-store",
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: ApiEnvelope<{ assessment: Assessment; trace: EngineTrace }> = await res.json();
      if (!json.ok || !json.data) throw new Error(json.error?.message ?? "Unknown error");
      setAssessment(json.data.assessment);
      setTrace(json.data.trace);
      // Default decision text
      const a = json.data.assessment;
      const top = a.signals.sort((x, y) => y.weight - x.weight)[0];
      setDecision(
        locale === "ar"
          ? `يرجى مراجعة ${top?.code ?? "الوضع"} لموظف في ${stageLabel(a.stage, "ar")} — التصنيف ${a.band}.`
          : `Please review ${top?.code ?? "the situation"} for an employee in ${stageLabel(a.stage, "en")} — band ${a.band}.`,
      );
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Network error");
    } finally {
      setLoading(false);
    }
  }, [employeeId, locale]);

  useEffect(() => {
    fetchAssessment();
  }, [fetchAssessment]);

  // Pulse-suppressed banner
  const pulseSuppressed = useMemo(() => {
    if (!trace) return false;
    return trace.signalsSuppressed.some((s) => s.family === "PS");
  }, [trace]);

  const buildPacket = useCallback(async () => {
    setBuilding(true);
    setErr(null);
    try {
      const res = await fetch("/api/v1/escalations", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          employeeId,
          decisionRequested: decision,
          sharePulseSummary: sharePulse,
          namedOwnerId,
        }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: ApiEnvelope<EscalationPacket & { notificationId?: string | null }> =
        await res.json();
      if (!json.ok || !json.data) throw new Error(json.error?.message ?? "Unknown error");
      setPacket(json.data);
      setPacketNotificationId(json.data.notificationId ?? null);
      setEditMode(false);
      toast.success("Packet built", { description: json.data.id });
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Network error");
      toast.error("Could not build packet");
    } finally {
      setBuilding(false);
    }
  }, [decision, employeeId, namedOwnerId, sharePulse]);

  const handleSend = useCallback(async () => {
    setSending(true);
    await new Promise((r) => setTimeout(r, 420));
    setSending(false);
    setSent(true);
    setConfirmOpen(false);
    // The packet was filed by the build call; this closes the review. The
    // employee was notified (or not) when it was filed, through the real
    // notification store, so the toast reports that outcome and names the
    // owner who actually holds it — never a quoted message it cannot verify.
    const owner = packet?.namedOwner.name;
    if (packetNotificationId) {
      toast.success("Packet sent", {
        description: `The employee was notified (${packetNotificationId}). ${owner ?? "The named owner"} has the packet.`,
      });
    } else {
      toast.success("Packet sent", {
        description:
          "The packet is filed and the named owner has it. The employee notification was held back by the delivery policy, so nothing was sent to their inbox.",
      });
    }
  }, [packetNotificationId, packet]);

  if (loading) {
    return (
      <div className="space-y-4" aria-hidden="true">
        <div className="h-10 ast-shimmer rounded-full" />
        <div className="ast-card p-6 h-40 ast-shimmer rounded-[14px]" />
        <div className="ast-card p-6 h-72 ast-shimmer rounded-[14px]" />
      </div>
    );
  }
  if (err) return <ErrorBanner message={err} onRetry={fetchAssessment} />;

  return (
    <div>
      {/* Back + heading */}
      <div className="flex items-center gap-3 mb-4">
        <button
          onClick={onBack}
          className="ast-focus inline-flex items-center gap-1.5 h-9 px-3 rounded-full text-[12px] font-medium"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-mid)",
          }}
        >
          <ArrowLeft className="w-3.5 h-3.5" strokeWidth={1.75} />
          {locale === "ar" ? "القائمة" : "Queue"}
        </button>
        <h2 className="text-[17px] font-semibold" style={{ color: "var(--text-hi)" }}>
          {locale === "ar" ? "طرد التصعيد" : "Escalation packet"}
        </h2>
        {assessment && (
          <BandChip band={assessment.band} score={assessment.score} locale={locale} size="md" />
        )}
      </div>

      {/* Consent-limited notice */}
      {pulseSuppressed && (
        <div
          className="ast-card-2 p-3 mb-4 flex items-start gap-3"
          style={{ borderColor: "rgba(217,119,6,0.32)", background: "rgba(217,119,6,0.06)" }}
        >
          <Lock
            className="w-4 h-4 mt-0.5 shrink-0"
            strokeWidth={1.75}
            style={{ color: "var(--status-watch)" }}
          />
          <p className="text-[13px]" style={{ color: "var(--text-mid)" }}>
            {locale === "ar"
              ? "نبضة مكتومة — يستخدم هذا العرض بيانات الرحلة والطلبات فقط."
              : "Pulse signals are suppressed — this view uses journey and request data only."}
          </p>
        </div>
      )}

      {/* Sent success state */}
      {sent && packet ? (
        <motion.div
          initial={reducedMotion ? false : { opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.32 }}
          className="ast-card p-6 mb-4"
          style={{ borderColor: "rgba(14,159,110,0.32)" }}
        >
          <div className="flex items-start gap-4">
            <div
              className="flex items-center justify-center w-12 h-12 rounded-full shrink-0"
              style={{ background: "rgba(14,159,110,0.12)", color: "var(--status-steady)" }}
            >
              <CheckCircle2 className="w-6 h-6" strokeWidth={1.75} />
            </div>
            <div className="flex-1">
              <p className="text-[15px] font-medium" style={{ color: "var(--text-hi)" }}>
                {locale === "ar" ? "تم إرسال الطرد" : "Packet sent"}
              </p>
              <p className="text-[13px] mt-1" style={{ color: "var(--text-mid)" }}>
                {packetNotificationId
                  ? locale === "ar"
                    ? `أُرسل إشعار للموظف (${packetNotificationId}).`
                    : `The employee was notified (${packetNotificationId}).`
                  : locale === "ar"
                    ? "حُفظ الطرد لدى المالك المسمّى. لم يُرسل إشعار للموظف — أوقفته سياسة التوصيل."
                    : "The packet is with the named owner. The employee was not notified — the delivery policy held the message."}
              </p>
              <p className="text-[12px] mt-2 font-mono tabular" style={{ color: "var(--text-lo)" }}>
                {packet.id} · {packet.namedOwner.name}
              </p>
            </div>
          </div>
        </motion.div>
      ) : null}

      {/* Decision editor */}
      <section className="ast-card p-5 sm:p-6 mb-4">
        <div className="flex items-center gap-2 mb-3">
          <Edit3 className="w-4 h-4" strokeWidth={1.75} style={{ color: "var(--brand-400)" }} />
          <h3 className="text-[14px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {locale === "ar" ? "ما القرار المطلوب" : "Decision requested"}
          </h3>
        </div>
        <Textarea
          value={decision}
          onChange={(e) => setDecision(e.target.value)}
          disabled={!editMode && !!packet}
          rows={3}
          className="ast-focus w-full text-[13px] resize-y"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 mt-4">
          {/* Named owner selector */}
          <div>
            <label
              className="text-[11px] uppercase tracking-[0.12em] font-medium"
              style={{ color: "var(--text-lo)" }}
            >
              {locale === "ar" ? "المسؤول المُسمّى" : "Named owner"}
            </label>
            <Select
              value={namedOwnerId}
              onValueChange={setNamedOwnerId}
              disabled={!!packet && !editMode}
            >
              <SelectTrigger
                id="packet-owner-select"
                className="ast-focus h-11 mt-1.5"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  color: "var(--text-hi)",
                }}
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent
                style={{
                  background: "var(--surface-1)",
                  border: "1px solid var(--border)",
                  color: "var(--text-hi)",
                }}
              >
                {ALL_HRBPS.map((h) => (
                  <SelectItem key={h.id} value={h.id}>
                    {h.name} · {h.role}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          {/* Share pulse toggle */}
          <div>
            <label
              className="text-[11px] uppercase tracking-[0.12em] font-medium"
              style={{ color: "var(--text-lo)" }}
            >
              {locale === "ar" ? "مشاركة ملخص النبضة" : "Share pulse summary"}
            </label>
            <button
              onClick={() => (!packet || editMode ? setSharePulse((v) => !v) : null)}
              disabled={(!!packet && !editMode) || pulseSuppressed}
              className="ast-focus w-full h-11 mt-1.5 px-3 rounded-full text-[13px] font-medium flex items-center justify-between disabled:opacity-60"
              style={{
                background: sharePulse ? "rgba(22,154,165,0.10)" : "var(--surface-2)",
                border: `1px solid ${sharePulse ? "rgba(22,154,165,0.32)" : "var(--border)"}`,
                color: sharePulse ? "var(--brand-400)" : "var(--text-mid)",
              }}
            >
              <span className="flex items-center gap-2">
                <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.75} />
                {sharePulse
                  ? locale === "ar"
                    ? "يُشارك الملخص (1–5)"
                    : "Share summary (1–5)"
                  : locale === "ar"
                    ? "لا تُشارك الملخص"
                    : "Don't share summary"}
              </span>
              {pulseSuppressed && (
                <Lock className="w-3 h-3" strokeWidth={1.75} style={{ color: "var(--text-lo)" }} />
              )}
            </button>
          </div>
        </div>

        <div className="flex items-center gap-2 mt-4 flex-wrap">
          {!packet || editMode ? (
            <button
              onClick={buildPacket}
              disabled={building || !decision.trim()}
              className="ast-focus inline-flex items-center gap-2 h-11 px-4 rounded-full text-[13px] font-medium transition-colors disabled:opacity-50"
              style={{
                background: "var(--brand-500)",
                color: "var(--surface-0)",
                border: "1px solid var(--brand-500)",
              }}
            >
              <UserCog className="w-4 h-4" strokeWidth={1.75} />
              {building
                ? locale === "ar"
                  ? "جارٍ البناء..."
                  : "Building…"
                : packet
                  ? locale === "ar"
                    ? "أعد بناء الطرد"
                    : "Rebuild packet"
                  : locale === "ar"
                    ? "ابنِ الطرد"
                    : "Build packet"}
            </button>
          ) : (
            <>
              <button
                onClick={() => setEditMode(true)}
                className="ast-focus inline-flex items-center gap-2 h-11 px-4 rounded-full text-[13px] font-medium"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  color: "var(--text-hi)",
                }}
              >
                <Edit3 className="w-4 h-4" strokeWidth={1.75} />
                {locale === "ar" ? "تحرير الملخص" : "Edit summary"}
              </button>
              <button
                onClick={() => {
                  // The owner is chosen in the editor, so this opens it and
                  // takes the person straight to the owner field rather than
                  // claiming to have assigned anything.
                  setEditMode(true);
                  requestAnimationFrame(() => {
                    document.getElementById("packet-owner-select")?.focus();
                  });
                }}
                className="ast-focus inline-flex items-center gap-2 h-11 px-4 rounded-full text-[13px] font-medium"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  color: "var(--text-hi)",
                }}
              >
                <UserCog className="w-4 h-4" strokeWidth={1.75} />
                {locale === "ar" ? "اختر مالك الخدمة" : "Choose the service owner"}
              </button>
              <button
                onClick={() => setConfirmOpen(true)}
                className="ast-focus inline-flex items-center gap-2 h-11 px-4 rounded-full text-[13px] font-medium transition-colors"
                style={{
                  background: "var(--accent-500)",
                  color: "var(--surface-0)",
                  border: "1px solid var(--accent-500)",
                }}
              >
                <Send className="w-4 h-4" strokeWidth={1.75} />
                {locale === "ar" ? "أرسل الطرد" : "Send packet"}
              </button>
            </>
          )}
        </div>
      </section>

      {/* Packet preview — Track 3 enhanced:
          · ast-card-glass background + scan-line texture
          · InstrumentDial 160px on header (Track 1)
          · Lead-time bars per top signal (Track 2)
          · Section dividers + RevealOnScroll stagger
          · Decision section with sand-gold left border
          · Timeline sparkline + colored dots (Track 4) */}
      <AnimatePresence>
        {packet && (
          <motion.section
            initial={reducedMotion ? false : { opacity: 0, y: 12 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0 }}
            transition={{ duration: 0.28 }}
            className="ast-card-glass p-5 sm:p-6 space-y-5"
          >
            {/* Scan-line instrument texture (Track 3) */}
            <ScanLineOverlay opacity={0.015} />

            {/* ===== Header ===== Track 1: InstrumentDial 160px on the right */}
            <div className="flex items-start justify-between gap-4 flex-wrap relative">
              <div className="flex-1 min-w-[200px]">
                <p
                  className="text-[11px] uppercase tracking-[0.16em] font-mono"
                  style={{ color: "var(--text-lo)" }}
                >
                  {packet.id}
                </p>
                <h3 className="text-[18px] font-semibold mt-1" style={{ color: "var(--text-hi)" }}>
                  {packet.employeeName}
                </h3>
                <p className="text-[12px] mt-0.5" style={{ color: "var(--text-mid)" }}>
                  {stageLabel(packet.stage, locale)}
                  <span className="mx-1.5">·</span>
                  <span className="tabular">
                    {locale === "ar" ? `يوم ${packet.dayInStage}` : `Day ${packet.dayInStage}`}
                  </span>
                  <span className="mx-1.5">·</span>
                  <span>
                    {packet.journeyType === "onboarding"
                      ? locale === "ar"
                        ? "التحاق"
                        : "Onboarding"
                      : locale === "ar"
                        ? "تنقل"
                        : "Mobility"}
                  </span>
                </p>
              </div>

              {/* 3D band ring — spring drop-in on mount (Track 1) */}
              <motion.div
                initial={reducedMotion ? false : { opacity: 0, scale: 0.85, y: -8 }}
                animate={{ opacity: 1, scale: 1, y: 0 }}
                transition={
                  reducedMotion
                    ? { duration: 0 }
                    : { type: "spring", stiffness: 220, damping: 22, delay: 0.08 }
                }
                className="flex flex-col items-center gap-2 shrink-0"
                aria-label={
                  locale === "ar"
                    ? `التصنيف ${packet.band}، النتيجة ${packet.score}`
                    : `Band ${packet.band}, score ${packet.score}`
                }
              >
                <InstrumentDial
                  band={packet.band as BandT}
                  score={packet.score}
                  maxScore={30}
                  size={160}
                />
                <BandChip
                  band={packet.band as BandT}
                  score={packet.score}
                  locale={locale}
                  size="sm"
                />
              </motion.div>
            </div>

            {/* ===== Situation ===== */}
            <RevealOnScroll index={0} className="relative">
              <SectionDivider icon={Activity} label={locale === "ar" ? "الوضع" : "Situation"} />
              <p className="text-[14px] leading-relaxed" style={{ color: "var(--text-hi)" }}>
                {locale === "ar"
                  ? `${packet.employeeName} في ${stageLabel(packet.stage, "ar")}، يوم ${packet.dayInStage}. التصنيف ${packet.band} (${packet.score}). أبرز إشارة: ${packet.topSignals[0]?.code ?? "—"}.`
                  : `${packet.employeeName} is in ${stageLabel(packet.stage, "en")}, day ${packet.dayInStage}. Band ${packet.band} (score ${packet.score}). Top signal: ${packet.topSignals[0]?.code ?? "—"}.`}
              </p>
            </RevealOnScroll>

            {/* ===== Evidence — Track 2: lead-time bar per top signal ===== */}
            <RevealOnScroll index={1} className="relative">
              <SectionDivider icon={ListChecks} label={locale === "ar" ? "الأدلة" : "Evidence"} />
              <ul className="space-y-2">
                {packet.topSignals.map((s, i) => (
                  <li key={`${s.code}-${i}`} className="ast-card-2 p-3 flex items-start gap-3">
                    <SignalBadge
                      code={s.code}
                      weight={s.weight}
                      hardTrip={s.code.startsWith("DP") || s.code.startsWith("MB")}
                    />
                    <div className="flex-1 min-w-0">
                      <p className="text-[12px]" style={{ color: "var(--text-hi)" }}>
                        {s.description}
                      </p>
                      {s.evidenceRefs.length > 0 && (
                        <p
                          className="text-[11px] font-mono mt-1 tabular"
                          style={{ color: "var(--text-lo)" }}
                          dir="ltr"
                        >
                          {s.evidenceRefs.join(" · ")}
                        </p>
                      )}
                      <div className="mt-2">
                        <SignalWeightBar
                          code={s.code}
                          weight={s.weight}
                          family={s.code.split("-")[0]}
                          hardTrip={s.code.startsWith("DP") || s.code.startsWith("MB")}
                          variant="compact"
                          locale={locale}
                        />
                      </div>
                      {/* Track 2: animated lead-time bar — "how long has this been brewing" */}
                      <LeadTimeBar evidenceRefs={s.evidenceRefs} locale={locale} />
                    </div>
                  </li>
                ))}
              </ul>
            </RevealOnScroll>

            {/* ===== Timeline — Track 4: sparkline + colored dots + targetVsActual ===== */}
            <RevealOnScroll index={2} className="relative">
              <SectionDivider
                icon={CalendarClock}
                label={locale === "ar" ? "آخر 10 أحداث" : "Timeline (last 10 events)"}
              />
              <div className="mb-3 flex items-center gap-3">
                <TimelineSparkline events={packet.timeline} locale={locale} />
                <span
                  className="text-[10px] font-mono tabular"
                  style={{ color: "var(--text-lo)" }}
                  dir="ltr"
                >
                  {packet.timeline.length}
                  {locale === "ar" ? " حدث" : " events"}
                </span>
              </div>
              <ol className="space-y-1.5 max-h-96 overflow-y-auto pr-1">
                {packet.timeline.map((e, i) => {
                  const color = eventColor(e.type);
                  return (
                    <li
                      key={i}
                      className="text-[12px] flex items-center gap-2 tabular flex-wrap"
                      style={{ color: "var(--text-mid)" }}
                    >
                      <span
                        className="block w-2 h-2 rounded-full shrink-0"
                        style={{
                          background: color,
                          boxShadow: `0 0 6px ${color}55`,
                        }}
                        aria-hidden="true"
                      />
                      <span
                        className="font-mono text-[11px]"
                        style={{ color: "var(--text-lo)" }}
                        dir="ltr"
                      >
                        {format(new Date(e.occurredAt), "d MMM HH:mm")}
                      </span>
                      <span style={{ color: "var(--text-lo)" }}>·</span>
                      <span
                        className="font-mono text-[11px]"
                        style={{ color: "var(--brand-400)" }}
                        dir="ltr"
                      >
                        {e.stepKey}
                      </span>
                      <span style={{ color: "var(--text-lo)" }}>·</span>
                      <span>{e.type.replace(/_/g, " ")}</span>
                      {e.targetVsActual && (
                        <>
                          <span style={{ color: "var(--text-lo)" }}>·</span>
                          <span
                            className="text-[11px]"
                            style={{ color: "var(--status-watch)" }}
                            dir="ltr"
                          >
                            {e.targetVsActual}
                          </span>
                        </>
                      )}
                    </li>
                  );
                })}
              </ol>
            </RevealOnScroll>

            {/* ===== Blocked downstream ===== */}
            {packet.blockedDownstream.length > 0 && (
              <RevealOnScroll index={3} className="relative">
                <SectionDivider
                  icon={GitBranch}
                  label={locale === "ar" ? "محظور في اتجاه التيار" : "Blocked downstream"}
                />
                <div className="flex flex-wrap gap-1.5">
                  {packet.blockedDownstream.map((k) => (
                    <span
                      key={k}
                      className="ast-chip font-mono text-[11px]"
                      style={{ color: "var(--status-friction)" }}
                    >
                      {k}
                    </span>
                  ))}
                </div>
              </RevealOnScroll>
            )}

            {/* ===== Open requests ===== */}
            {packet.openRequests.length > 0 && (
              <RevealOnScroll index={4} className="relative">
                <SectionDivider
                  icon={Inbox}
                  label={locale === "ar" ? "الطلبات المفتوحة" : "Open requests"}
                />
                <ul className="space-y-1.5">
                  {packet.openRequests.map((r) => {
                    const ageDays = Math.max(0, Math.round(r.ageHours / 24));
                    return (
                      <li key={r.ref} className="ast-card-2 p-3 flex items-center gap-3 flex-wrap">
                        <span
                          className="font-mono text-[11px] tabular"
                          style={{ color: "var(--brand-400)" }}
                          dir="ltr"
                        >
                          {r.ref}
                        </span>
                        <span className="text-[12px]" style={{ color: "var(--text-mid)" }}>
                          {r.type.replace(/_/g, " ")}
                        </span>
                        <span className="text-[11px] tabular" style={{ color: "var(--text-lo)" }}>
                          {locale === "ar" ? `العمر ${ageDays} يوم` : `age ${ageDays}d`}
                        </span>
                        {r.reassignCount > 0 && (
                          <span
                            className="ast-chip text-[10px]"
                            style={{ color: "var(--status-watch)" }}
                          >
                            {locale === "ar"
                              ? `أُعيد تعيينها ${r.reassignCount}×`
                              : `reassigned ${r.reassignCount}×`}
                          </span>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </RevealOnScroll>
            )}

            {/* ===== Decision requested — Track 3 sand-gold accent (your next move) ===== */}
            <RevealOnScroll index={5} className="relative">
              <SectionDivider
                icon={Gavel}
                label={locale === "ar" ? "القرار المطلوب" : "Decision requested"}
              />
              <div
                className="p-4 rounded-[10px]"
                style={{
                  background: "rgba(201,162,39,0.04)",
                  border: "1px solid rgba(201,162,39,0.20)",
                  borderLeft: "3px solid var(--accent-500)",
                }}
              >
                <p className="text-[14px] leading-relaxed" style={{ color: "var(--text-hi)" }}>
                  {packet.decisionRequested}
                </p>
              </div>
            </RevealOnScroll>

            {/* ===== Owner ===== */}
            <RevealOnScroll index={6} className="relative">
              <SectionDivider icon={UserCog} label={locale === "ar" ? "المالك" : "Owner"} />
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="ast-card-2 p-3">
                  <p
                    className="text-[11px] uppercase tracking-[0.12em]"
                    style={{ color: "var(--text-lo)" }}
                  >
                    {locale === "ar" ? "المسؤول المُسمّى" : "Named owner"}
                  </p>
                  <p className="text-[14px] font-medium mt-1" style={{ color: "var(--text-hi)" }}>
                    {packet.namedOwner.name}
                  </p>
                  <p className="text-[12px]" style={{ color: "var(--text-mid)" }}>
                    {packet.namedOwner.role}
                  </p>
                  <p
                    className="text-[11px] font-mono mt-1 tabular"
                    style={{ color: "var(--brand-400)" }}
                    dir="ltr"
                  >
                    {packet.namedOwner.email}
                  </p>
                </div>
                {packet.backupOwner && (
                  <div className="ast-card-2 p-3">
                    <p
                      className="text-[11px] uppercase tracking-[0.12em]"
                      style={{ color: "var(--text-lo)" }}
                    >
                      {locale === "ar" ? "البديل" : "Backup"}
                    </p>
                    <p className="text-[14px] font-medium mt-1" style={{ color: "var(--text-hi)" }}>
                      {packet.backupOwner.name}
                    </p>
                    <p className="text-[12px]" style={{ color: "var(--text-mid)" }}>
                      {packet.backupOwner.role}
                    </p>
                    <p
                      className="text-[11px] font-mono mt-1 tabular"
                      style={{ color: "var(--brand-400)" }}
                      dir="ltr"
                    >
                      {packet.backupOwner.email}
                    </p>
                  </div>
                )}
              </div>
            </RevealOnScroll>

            {/* ===== Consent statement — Track 3: lock icon + teal tint ===== */}
            <RevealOnScroll index={7} className="relative">
              <SectionDivider
                icon={Lock}
                label={locale === "ar" ? "بيان الموافقة" : "Consent statement"}
              />
              <div
                className="p-4 rounded-[10px] flex items-start gap-3"
                style={{
                  background: "rgba(22,154,165,0.06)",
                  border: "1px solid rgba(22,154,165,0.22)",
                }}
              >
                <Lock
                  className="w-4 h-4 mt-0.5 shrink-0"
                  strokeWidth={1.75}
                  style={{ color: "var(--brand-400)" }}
                />
                <p
                  className="text-[12px] leading-relaxed flex-1 min-w-0"
                  style={{ color: "var(--text-mid)" }}
                >
                  <span className="font-medium" style={{ color: "var(--text-hi)" }}>
                    {locale === "ar" ? "مُشارك مع شريك الموارد البشرية: " : "Shared with HRBP: "}
                  </span>
                  {packet.consentStatement.sharedWithHrbp.join(", ").replace(/_/g, " ")}
                  <br />
                  <span className="font-medium" style={{ color: "var(--text-hi)" }}>
                    {locale === "ar" ? "مكتوم: " : "Withheld: "}
                  </span>
                  {packet.consentStatement.withheld.join(", ").replace(/_/g, " ") ||
                    (locale === "ar" ? "—" : "none")}
                  <br />
                  <span className="font-medium" style={{ color: "var(--text-hi)" }}>
                    {locale === "ar"
                      ? "النص الحر مستثنى افتراضياً."
                      : "Free-text excluded by default."}
                  </span>
                </p>
              </div>
            </RevealOnScroll>
          </motion.section>
        )}
      </AnimatePresence>

      {/* Send-packet confirmation */}
      <Dialog open={confirmOpen} onOpenChange={setConfirmOpen}>
        <DialogContent
          style={{
            background: "var(--surface-1)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        >
          <DialogHeader>
            <DialogTitle style={{ color: "var(--text-hi)" }}>
              {locale === "ar" ? "إرسال الطرد؟" : "Send packet?"}
            </DialogTitle>
            <DialogDescription style={{ color: "var(--text-mid)" }}>
              {locale === "ar"
                ? "سيُشعَر الموظف باسم المسؤول المُسمّى. سيُقال لهم: «طلبتُ من فاطمة في الموارد البشرية التدخّل. ستردّ اليوم.»"
                : "The employee will be notified with the named owner. They'll hear: \"I've asked Fatima in HR to step in. She'll reply today.\""}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <DialogClose asChild>
              <button
                className="ast-focus inline-flex items-center h-11 px-4 rounded-full text-[13px] font-medium"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  color: "var(--text-hi)",
                }}
              >
                {locale === "ar" ? "تراجع" : "Cancel"}
              </button>
            </DialogClose>
            <button
              onClick={handleSend}
              disabled={sending}
              className="ast-focus inline-flex items-center gap-2 h-11 px-4 rounded-full text-[13px] font-medium"
              style={{
                background: "var(--accent-500)",
                color: "var(--surface-0)",
                border: "1px solid var(--accent-500)",
              }}
            >
              <Send className="w-4 h-4" strokeWidth={1.75} />
              {sending
                ? locale === "ar"
                  ? "جارٍ الإرسال..."
                  : "Sending…"
                : locale === "ar"
                  ? "أرسل"
                  : "Send"}
            </button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ============================================================
   Stalls view (heatmap)
   ============================================================ */
function StallsView() {
  const locale = useAppStore((s) => s.locale);
  const [cells, setCells] = useState<StallsCell[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const fetchCells = useCallback(async () => {
    setLoading(true);
    setErr(null);
    try {
      const res = await fetch("/api/v1/insights/stalls", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const json: ApiEnvelope<{ cells: StallsCell[] }> = await res.json();
      if (!json.ok || !json.data) throw new Error(json.error?.message ?? "Unknown error");
      setCells(json.data.cells);
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Network error");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchCells();
  }, [fetchCells]);

  // Build matrix
  const matrix = useMemo(() => {
    if (!cells) return { stages: [], groups: [], map: new Map<string, StallsCell>() };
    const stageSet = new Set<string>();
    const groupSet = new Set<string>();
    const map = new Map<string, StallsCell>();
    for (const c of cells) {
      stageSet.add(c.stage);
      groupSet.add(c.ownerGroup);
      map.set(`${c.stage}|${c.ownerGroup}`, c);
    }
    // Preserve stage order via STAGE_LABELS insertion
    const stageOrder = Object.keys(STAGE_LABELS);
    const stages = Array.from(stageSet).sort(
      (a, b) => stageOrder.indexOf(a) - stageOrder.indexOf(b),
    );
    const groups = Array.from(groupSet).sort();
    return { stages, groups, map };
  }, [cells]);

  // Colour scale: how much of the cell is blocked or waiting on someone.
  const STALL_BANDS = [0.25, 0.5, 0.75] as const;
  function cellColor(c: StallsCell | undefined): string {
    if (!c || c.suppressed) return "var(--surface-2)";
    const s = c.stalledShare ?? 0;
    if (s <= STALL_BANDS[0]) return "rgba(22,154,165,0.18)";
    if (s <= STALL_BANDS[1]) return "rgba(201,162,39,0.18)";
    if (s <= STALL_BANDS[2]) return "rgba(217,119,6,0.20)";
    return "rgba(220,38,38,0.20)";
  }
  function cellBorder(c: StallsCell | undefined): string {
    if (!c || c.suppressed) return "var(--border)";
    const s = c.stalledShare ?? 0;
    if (s <= STALL_BANDS[0]) return "rgba(22,154,165,0.36)";
    if (s <= STALL_BANDS[1]) return "rgba(201,162,39,0.36)";
    if (s <= STALL_BANDS[2]) return "rgba(217,119,6,0.36)";
    return "rgba(220,38,38,0.36)";
  }

  if (loading) {
    return (
      <div className="space-y-3" aria-hidden="true">
        <div className="h-10 ast-shimmer rounded-full" />
        <div className="ast-card p-6 h-72 ast-shimmer rounded-[14px]" />
      </div>
    );
  }
  if (err) return <ErrorBanner message={err} onRetry={fetchCells} />;

  return (
    <div>
      <div className="flex items-baseline justify-between mb-4 flex-wrap gap-3">
        <div>
          <h2 className="text-[17px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {locale === "ar" ? "خريطة الاختناقات" : "Stall heatmap"}
          </h2>
          <p className="text-[13px] mt-1" style={{ color: "var(--text-mid)" }}>
            {locale === "ar"
              ? "الخطوات المفتوحة والنسبة المتوقفة لكل (مرحلة × مالك). الخلايا أقل من 5 مكتومة."
              : "Open steps and the share blocked, per stage × owner. Cells below k=5 are suppressed."}
          </p>
        </div>
      </div>

      {/* Heatmap */}
      <div className="ast-card p-4 sm:p-5 overflow-x-auto">
        <table className="w-full border-collapse min-w-[640px]">
          <thead>
            <tr>
              <th
                className="text-left p-2 text-[11px] uppercase tracking-[0.12em] font-medium"
                style={{ color: "var(--text-lo)" }}
              >
                {locale === "ar" ? "المرحلة / المالك" : "Stage / Owner"}
              </th>
              {matrix.groups.map((g) => (
                <th
                  key={g}
                  className="p-2 text-center text-[11px] uppercase tracking-[0.08em] font-medium"
                  style={{ color: "var(--text-lo)" }}
                >
                  {g}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {matrix.stages.map((s) => (
              <tr key={s}>
                <td className="p-2 text-[12px] font-medium" style={{ color: "var(--text-hi)" }}>
                  {stageLabel(s, locale)}
                </td>
                {matrix.groups.map((g) => {
                  const c = matrix.map.get(`${s}|${g}`);
                  const suppressed = !c || c.suppressed;
                  return (
                    <td key={g} className="p-1.5 align-top">
                      <div
                        className="rounded-[8px] p-3 min-h-[88px] flex flex-col justify-between"
                        style={{
                          background: cellColor(c),
                          border: `1px solid ${cellBorder(c)}`,
                        }}
                        title={
                          suppressed ? "Not enough data to show safely (n<5)" : `n=${c?.n ?? 0}`
                        }
                      >
                        {suppressed ? (
                          <div className="flex flex-col items-center text-center gap-1.5 h-full justify-center">
                            <Hourglass
                              className="w-3.5 h-3.5"
                              strokeWidth={1.75}
                              style={{ color: "var(--text-lo)" }}
                            />
                            <p
                              className="text-[10px] leading-tight"
                              style={{ color: "var(--text-lo)" }}
                            >
                              {locale === "ar"
                                ? "بيانات غير كافية (n<5)"
                                : "Not enough data to show safely (n<5)"}
                            </p>
                          </div>
                        ) : (
                          <div className="space-y-1">
                            <p
                              className="text-[18px] font-semibold tabular"
                              style={{ color: "var(--text-hi)" }}
                            >
                              {c?.n ?? 0}
                              <span
                                className="text-[11px] font-normal ml-1"
                                style={{ color: "var(--text-mid)" }}
                              >
                                {locale === "ar" ? "خطوة مفتوحة" : "open steps"}
                              </span>
                            </p>
                            <p className="text-[10px] tabular" style={{ color: "var(--text-mid)" }}>
                              {locale === "ar" ? "متوقف " : "blocked "}
                              <span style={{ color: "var(--status-friction)" }}>
                                {Math.round((c?.stalledShare ?? 0) * 100)}%
                              </span>
                            </p>
                            <p className="text-[10px] tabular" style={{ color: "var(--text-mid)" }}>
                              {c?.medianDaysOpen === null || c?.medianDaysOpen === undefined ? (
                                <span style={{ color: "var(--text-lo)" }}>
                                  {locale === "ar" ? "لا بداية مسجلة" : "no start recorded"}
                                </span>
                              ) : (
                                <>
                                  {locale === "ar" ? "وسيط " : "median "}
                                  <span style={{ color: "var(--text-hi)" }}>
                                    {c.medianDaysOpen.toFixed(1)}
                                  </span>
                                  {locale === "ar" ? " يوم · خرق " : " d · breach "}
                                  <span style={{ color: "var(--status-watch)" }}>
                                    {Math.round((c?.breachRate ?? 0) * 100)}%
                                  </span>
                                </>
                              )}
                            </p>
                            <p className="text-[10px] tabular" style={{ color: "var(--text-mid)" }}>
                              {locale === "ar" ? "إعادة " : "reassign "}
                              <span style={{ color: "var(--status-friction)" }}>
                                {Math.round((c?.reassignmentRate ?? 0) * 100)}%
                              </span>
                            </p>
                            <p
                              className="text-[9px] font-mono tabular"
                              style={{ color: "var(--text-lo)" }}
                              dir="ltr"
                            >
                              n={c?.n ?? 0}
                            </p>
                          </div>
                        )}
                      </div>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {/* Legend */}
      <div
        className="flex items-center gap-3 mt-4 flex-wrap text-[11px]"
        style={{ color: "var(--text-mid)" }}
      >
        <span>{locale === "ar" ? "السرعة:" : "Speed:"}</span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-3 rounded-sm" style={{ background: "rgba(22,154,165,0.36)" }} />
          {locale === "ar" ? "≤ يوم" : "≤ 1 day"}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-3 rounded-sm" style={{ background: "rgba(201,162,39,0.36)" }} />
          {locale === "ar" ? "1–3 أيام" : "1–3 days"}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-3 rounded-sm" style={{ background: "rgba(217,119,6,0.40)" }} />
          {locale === "ar" ? "3–7 أيام" : "3–7 days"}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="w-3 h-3 rounded-sm" style={{ background: "rgba(220,38,38,0.40)" }} />
          {locale === "ar" ? "+7 أيام" : "7+ days"}
        </span>
      </div>
    </div>
  );
}

/* ============================================================
   Root
   ============================================================ */
export function HrbpScreen() {
  const locale = useAppStore((s) => s.locale);
  const view = useAppStore((s) => s.hrbpView);
  const setView = useAppStore((s) => s.setHrbpView);
  const [selectedEmployeeId, setSelectedEmployeeId] = useState<string | null>(null);
  const [digestOpen, setDigestOpen] = useState(false);
  const dir = locale === "ar" ? "rtl" : "ltr";

  const openPacket = useCallback(
    (employeeId: string) => {
      setSelectedEmployeeId(employeeId);
      setView("employee");
    },
    [setView],
  );

  const backToQueue = useCallback(() => {
    setView("queue");
    setSelectedEmployeeId(null);
  }, [setView]);

  return (
    <div dir={dir} className="max-w-[1180px] mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-10">
      <header className="flex items-center justify-between mb-6 flex-wrap gap-3">
        <div>
          <div
            className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em]"
            style={{ color: "var(--brand-400)" }}
          >
            <ListOrdered className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>{locale === "ar" ? "وحدة شريك الموارد البشرية" : "HRBP console"}</span>
          </div>
          <h1
            className="mt-2 text-[26px] sm:text-[30px] font-semibold tracking-tight"
            style={{ color: "var(--text-hi)" }}
          >
            {locale === "ar" ? "أول من يحتاج مساعدة اليوم" : "Who needs you first today"}
          </h1>
        </div>
        <div className="flex items-center gap-2 flex-wrap">
          {/* PRD §10-198 — Weekly digest "where journeys stalled" */}
          <button
            type="button"
            onClick={() => setDigestOpen(true)}
            className="ast-focus inline-flex items-center gap-2 h-9 px-3 rounded-full text-[12px] font-medium whitespace-nowrap"
            style={{
              background: "rgba(201,162,39,0.08)",
              border: "1px solid rgba(201,162,39,0.32)",
              color: "var(--accent-500)",
            }}
            aria-label={locale === "ar" ? "الملخّص الأسبوعي" : "Weekly digest"}
          >
            <Mail className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span className="hidden sm:inline">
              {locale === "ar" ? "الملخّص الأسبوعي" : "Weekly digest"}
            </span>
            <span className="sm:hidden">{locale === "ar" ? "ملخّص" : "Digest"}</span>
          </button>
          <HrbpTabs />
        </div>
      </header>

      {view === "queue" && <QueueView onOpenPacket={openPacket} />}
      {view === "employee" &&
        (selectedEmployeeId ? (
          <EmployeeView employeeId={selectedEmployeeId} onBack={backToQueue} />
        ) : (
          <div className="ast-card p-10 flex flex-col items-center text-center">
            <div
              className="flex items-center justify-center w-14 h-14 rounded-full mb-4"
              style={{ background: "var(--surface-2)", color: "var(--text-mid)" }}
            >
              <User className="w-6 h-6" strokeWidth={1.75} />
            </div>
            <p className="text-[15px] font-medium" style={{ color: "var(--text-hi)" }}>
              {locale === "ar"
                ? "اختر موظفاً من القائمة لعرض الطرد."
                : "Pick someone from the queue to view their packet."}
            </p>
            <button
              onClick={() => setView("queue")}
              className="ast-focus mt-4 inline-flex items-center gap-2 h-11 px-4 rounded-full text-[13px] font-medium"
              style={{
                background: "var(--brand-500)",
                color: "var(--surface-0)",
                border: "1px solid var(--brand-500)",
              }}
            >
              <ListOrdered className="w-4 h-4" strokeWidth={1.75} />
              {locale === "ar" ? "افتح القائمة" : "Open queue"}
            </button>
          </div>
        ))}
      {view === "stalls" && <StallsView />}
      {view === "mobility" && <MobilityWorkbench />}

      {/* PRD §10-198 — Weekly digest modal */}
      <HrbpDigestModal open={digestOpen} onOpenChange={setDigestOpen} />
    </div>
  );
}
