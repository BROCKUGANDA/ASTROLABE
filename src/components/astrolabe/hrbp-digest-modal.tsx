"use client";

/* ============================================================
   ASTROLABE — Weekly HRBP digest "Where journeys stalled"
   (PRD §10-198)
   A weekly digest modal summarising where onboarding / mobility
   journeys got stuck in the last 7 days — broken down by owner
   group and by stage, with a top-3 action checklist. Closes
   with an "Email me this digest" button and a "Schedule weekly"
   switch.
   ============================================================ */

import { useCallback, useEffect, useMemo, useState } from "react";
import { motion } from "framer-motion";
import {
  Mail,
  Calendar,
  AlertTriangle,
  CheckCircle2,
  ShieldCheck,
  Clock,
  Inbox,
  Loader2,
  ListChecks,
} from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
} from "@/components/ui/dialog";
import { Switch } from "@/components/ui/switch";
import {
  Table,
  TableHeader,
  TableBody,
  TableRow,
  TableHead,
  TableCell,
} from "@/components/ui/table";
import { toast } from "sonner";
import { useAppStore } from "@/lib/store/app-store";
import { simulatedNote } from "@/lib/ui/simulated";
import { cn } from "@/lib/utils";
import { format, subDays } from "date-fns";
import { NOW as PACK_NOW } from "@/lib/data/pack";

/* ---------- Types ---------- */

interface OwnerStallRow {
  group: string;
  groupAr: string;
  newStalls: number;
  stillOpen: number;
  medianDays: number | null;
  topReason: string;
  topReasonAr: string;
}

interface StageStallRow {
  key: string;
  label: string;
  labelAr: string;
  count: number;
  band: "steady" | "watch" | "friction";
}

interface WeeklyAction {
  id: string;
  text: string;
  textAr: string;
  done: boolean;
}

/* ---------- Digest data, read from the live HRBP surfaces ----------
   The queue (/api/v1/hrbp/queue) and the stall heatmap
   (/api/v1/insights/stalls) are the same endpoints the HRBP console uses, so
   the digest is a summary of what the console would show, not a separate
   fixed snapshot. A figure that cannot be measured is reported as "—". */

interface QueueItem {
  employeeId: string;
  employeeName: string;
  stage: string;
  band: "steady" | "watch" | "friction" | "blocked";
  score: number;
  leadTimeHours: number;
  topSignals: { code: string; weight: number; description: string }[];
}

interface StallCell {
  stage: string;
  ownerGroup: string;
  suppressed: boolean;
  n?: number;
  medianDaysOpen?: number | null;
  breachRate?: number | null;
  stalledShare?: number;
}

const BAND_ORDER: Record<QueueItem["band"], number> = {
  blocked: 3,
  friction: 2,
  watch: 1,
  steady: 0,
};

const BAND_TO_BAND: Record<QueueItem["band"], "steady" | "watch" | "friction"> = {
  steady: "steady",
  watch: "watch",
  friction: "friction",
  blocked: "friction",
};

async function readJson<T>(url: string, headers: Record<string, string> = {}): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", headers, cache: "no-store" });
  const body = (await res.json()) as { ok?: boolean; data?: T; error?: { message?: string } };
  if (!res.ok || body.ok === false) throw new Error(body.error?.message ?? `HTTP ${res.status}`);
  return body.data as T;
}

const median = (values: number[]): number | null => {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
};

const STAGE_BAND_COLOR: Record<StageStallRow["band"], string> = {
  steady: "var(--status-steady)",
  watch: "var(--status-watch)",
  friction: "var(--status-friction)",
};

const STAGE_BAND_BG: Record<StageStallRow["band"], string> = {
  steady: "rgba(14,159,110,0.10)",
  watch: "rgba(217,119,6,0.10)",
  friction: "rgba(220,38,38,0.10)",
};

const STAGE_BAND_DOT: Record<StageStallRow["band"], string> = {
  steady: "ast-dot-steady",
  watch: "ast-dot-watch",
  friction: "ast-dot-friction",
};

/* ---------- Modal ---------- */

export interface HrbpDigestModalProps {
  open: boolean;
  onOpenChange: (v: boolean) => void;
}

export function HrbpDigestModal({ open, onOpenChange }: HrbpDigestModalProps) {
  const locale = useAppStore((s) => s.locale);
  const ar = locale === "ar";
  const [queue, setQueue] = useState<QueueItem[] | null>(null);
  const [cells, setCells] = useState<StallCell[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [done, setDone] = useState<Record<string, boolean>>({});
  const [scheduled, setScheduled] = useState(false);
  const [emailing, setEmailing] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const [q, h] = await Promise.all([
        readJson<{ items: QueueItem[] }>("/api/v1/hrbp/queue", { "X-Purpose": "early_warning" }),
        readJson<{ cells: StallCell[] }>("/api/v1/insights/stalls"),
      ]);
      setQueue(q.items);
      setCells(h.cells);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  /* Date range — the week ending at the pack clock (synthetic 13-19 Oct 2024). */
  const weekEnd = PACK_NOW;
  const weekStart = subDays(weekEnd, 6);
  const rangeLabel = `${format(weekStart, "d MMM")} – ${format(weekEnd, "d MMM yyyy")}`;

  /* Owner rows: per owner group, how many open steps it holds and the median
     days open, from the heatmap. Suppressed cells are counted as suppressed,
     never as zero. */
  const ownerRows: OwnerStallRow[] = useMemo(() => {
    if (!cells) return [];
    const byGroup = new Map<string, StallCell[]>();
    for (const cell of cells) {
      const list = byGroup.get(cell.ownerGroup) ?? [];
      list.push(cell);
      byGroup.set(cell.ownerGroup, list);
    }
    const groupAr: Record<string, string> = {
      IT: "تقنية المعلومات",
      Immigration: "الهجرة",
      Payroll: "الرواتب",
      HR: "الموارد البشرية",
      Learning: "التعلم",
      Facilities: "المرافق",
      Manager: "المدير",
      HRBP: "شريك الأعمال",
    };
    return [...byGroup.entries()]
      .map(([group, list]) => {
        const visible = list.filter((c) => !c.suppressed);
        const open = visible.reduce((sum, c) => sum + (c.n ?? 0), 0);
        const medians = visible
          .map((c) => c.medianDaysOpen)
          .filter((v): v is number => typeof v === "number");
        const breaches = visible
          .map((c) => c.breachRate)
          .filter((v): v is number => typeof v === "number");
        return {
          group,
          groupAr: groupAr[group] ?? group,
          newStalls: open,
          stillOpen: visible.filter((c) => (c.stalledShare ?? 0) > 0).length,
          medianDays: median(medians),
          topReason:
            breaches.length === 0
              ? "—"
              : `${Math.round((breaches.reduce((a, b) => a + b, 0) / breaches.length) * 100)}% breached`,
          topReasonAr:
            breaches.length === 0
              ? "—"
              : `${Math.round((breaches.reduce((a, b) => a + b, 0) / breaches.length) * 100)}% متجاوز`,
        };
      })
      .sort((a, b) => b.newStalls - a.newStalls);
  }, [cells]);

  /* Stage rows: the number of employees currently in that stage, coloured by
     the worst band present there. */
  const stageRows: StageStallRow[] = useMemo(() => {
    if (!queue) return [];
    const byStage = new Map<string, { count: number; worst: QueueItem["band"] }>();
    for (const item of queue) {
      const cur = byStage.get(item.stage) ?? { count: 0, worst: "steady" as QueueItem["band"] };
      byStage.set(item.stage, {
        count: cur.count + 1,
        worst: BAND_ORDER[item.band] > BAND_ORDER[cur.worst] ? item.band : cur.worst,
      });
    }
    return [...byStage.entries()].map(([key, v]) => ({
      key,
      label: key.replace(/_/g, " "),
      labelAr: key.replace(/_/g, " "),
      count: v.count,
      band: BAND_TO_BAND[v.worst],
    }));
  }, [queue]);

  const maxStageCount = Math.max(...stageRows.map((r) => r.count), 1);

  /* Top three actions: the three most severe queue entries, named by employee
     and their heaviest signal. These are the people the HRBP would open. */
  const actions: WeeklyAction[] = useMemo(() => {
    if (!queue) return [];
    return [...queue]
      .sort((a, b) => BAND_ORDER[b.band] - BAND_ORDER[a.band] || b.score - a.score)
      .slice(0, 3)
      .map((item) => ({
        id: item.employeeId,
        text: `${item.employeeName} (${item.employeeId}) · ${item.band} · ${item.topSignals[0]?.description ?? "review"}`,
        textAr: `${item.employeeName} (${item.employeeId}) · ${item.band} · ${item.topSignals[0]?.description ?? "مراجعة"}`,
        done: Boolean(done[item.employeeId]),
      }));
  }, [queue, done]);

  const summaryMetrics = useMemo(() => {
    const counts = { blocked: 0, friction: 0, watch: 0, steady: 0 };
    for (const item of queue ?? []) counts[item.band] += 1;
    const openPeople = (queue ?? []).length;
    const leadTimes = (queue ?? []).map((i) => i.leadTimeHours);
    const leadMedian = median(leadTimes);
    const breachRate = (() => {
      const vals = (cells ?? [])
        .filter((c) => !c.suppressed)
        .map((c) => c.breachRate)
        .filter((v): v is number => typeof v === "number");
      if (vals.length === 0) return null;
      return vals.reduce((a, b) => a + b, 0) / vals.length;
    })();
    return [
      {
        label: ar ? "الناس في القائمة" : "People in the queue",
        value: queue ? String(openPeople) : "…",
        sub: ar ? "بانتظار إجراء" : "awaiting an action",
        icon: AlertTriangle,
        color: "var(--status-watch)",
        bg: "rgba(217,119,6,0.10)",
      },
      {
        label: ar ? "محظورون" : "Blocked now",
        value: queue ? String(counts.blocked) : "…",
        sub: ar ? "أعلى شدة" : "highest severity",
        icon: CheckCircle2,
        color: "var(--status-friction)",
        bg: "rgba(220,38,38,0.10)",
      },
      {
        label: ar ? "وسيط المهلة" : "Median lead time",
        value: leadMedian === null ? "…" : `${Math.round(leadMedian)}h`,
        sub: ar ? "من أول حدث" : "since first event",
        icon: Clock,
        color: "var(--brand-400)",
        bg: "rgba(22,154,165,0.10)",
      },
      {
        label: ar ? "معدل التجاوز" : "SLA breach rate",
        value: breachRate === null ? "…" : `${Math.round(breachRate * 100)}%`,
        sub: ar ? "عبر خلايا k≥5" : "across k≥5 cells",
        icon: ShieldCheck,
        color: "var(--status-steady)",
        bg: "rgba(14,159,110,0.10)",
      },
    ];
  }, [queue, cells, ar]);

  const doneCount = actions.filter((a) => a.done).length;

  const handleEmail = async () => {
    setEmailing(true);
    try {
      // There is no mail service behind this in the build, so the digest is
      // not sent. The toast says so instead of claiming a delivery.
      await new Promise((r) => setTimeout(r, 380));
      toast.success(
        locale === "ar"
          ? "أُعِدّ الملخّص لـ fatima.hrbp@astrolabe.internal"
          : "Digest prepared for fatima.hrbp@astrolabe.internal",
        {
          description: simulatedNote(locale === "ar", {
            en: "no email is dispatched",
            ar: "لا يُرسَل أي بريد",
          }),
        },
      );
    } catch (e) {
      toast.error(locale === "ar" ? "تعذّر الإرسال" : "Couldn't send the digest", {
        description: e instanceof Error ? e.message : undefined,
      });
    } finally {
      setEmailing(false);
    }
  };

  const handleSchedule = (checked: boolean) => {
    setScheduled(checked);
    if (checked) {
      toast.success(
        locale === "ar"
          ? "تمت جدولة الملخّص الأسبوعي — كل اثنين 09:00 آسيا/دبي"
          : "Weekly digest scheduled for Mondays at 09:00 Asia/Dubai",
        {
          description: simulatedNote(locale === "ar", {
            en: "no scheduler runs behind it",
            ar: "لا يُصَل مُجدول خلفه",
          }),
        },
      );
    } else {
      toast.success(locale === "ar" ? "أُلغت جدولة الملخّص" : "Weekly digest schedule cleared");
    }
  };

  const toggleAction = (id: string) => {
    setDone((prev) => ({ ...prev, [id]: !prev[id] }));
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="sm:max-w-[820px] max-h-[92vh] overflow-y-auto"
        style={{
          background: "var(--surface-1)",
          border: "1px solid var(--border)",
          color: "var(--text-hi)",
        }}
      >
        <DialogHeader>
          <DialogTitle
            className="flex items-center gap-2 flex-wrap"
            style={{ color: "var(--text-hi)" }}
          >
            <Inbox className="w-4 h-4" strokeWidth={1.75} style={{ color: "var(--brand-400)" }} />
            <span>
              {locale === "ar"
                ? "أين توقفت الرحلات هذا الأسبوع"
                : "Where journeys stalled this week"}
            </span>
            <span
              className="inline-flex items-center gap-1 h-6 px-2.5 rounded-full text-[11px] font-mono tabular"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-mid)",
              }}
              dir="ltr"
            >
              <Calendar className="w-3 h-3" strokeWidth={1.75} />
              {rangeLabel}
            </span>
          </DialogTitle>
          <DialogDescription style={{ color: "var(--text-mid)" }}>
            {locale === "ar"
              ? "إليك حيث علقت الرحلات هذا الأسبوع — ومن يمكنه المساعدة في فك الاعتصار."
              : "Here's where your journeys got stuck this week — and who can help unblock them."}
          </DialogDescription>
        </DialogHeader>

        {/* Summary metrics row */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
          {summaryMetrics.map((m) => {
            const Icon = m.icon;
            return (
              <motion.div
                key={m.label}
                initial={{ opacity: 0, y: 4 }}
                animate={{ opacity: 1, y: 0 }}
                transition={{ duration: 0.16 }}
                className="ast-card-2 p-3"
              >
                <div className="flex items-center gap-2">
                  <div
                    className="flex items-center justify-center w-8 h-8 rounded-full shrink-0"
                    style={{ background: m.bg, color: m.color }}
                  >
                    <Icon className="w-3.5 h-3.5" strokeWidth={1.75} />
                  </div>
                  <p
                    className="text-[10px] uppercase tracking-[0.10em] leading-tight"
                    style={{ color: "var(--text-lo)" }}
                  >
                    {m.label}
                  </p>
                </div>
                <p
                  className="text-[22px] font-semibold tabular mt-2"
                  style={{ color: m.color }}
                  dir="ltr"
                >
                  {m.value}
                </p>
                <p className="text-[11px] mt-0.5" style={{ color: "var(--text-lo)" }}>
                  {m.sub}
                </p>
              </motion.div>
            );
          })}
        </div>

        {/* Stall breakdown by owner */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <h3 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {locale === "ar" ? "تفصيل الاختناقات حسب المالك" : "Stall breakdown by owner"}
            </h3>
            <span className="text-[11px]" style={{ color: "var(--text-lo)" }}>
              {locale === "ar" ? "(k≥5 كبت إخفاء صغير)" : "(k≥5 suppression applies)"}
            </span>
          </div>
          <div className="ast-card-2 overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow style={{ borderColor: "var(--border)" }}>
                  <TableHead
                    className="text-[11px] uppercase tracking-[0.10em]"
                    style={{ color: "var(--text-lo)" }}
                  >
                    {locale === "ar" ? "المجموعة المالكة" : "Owner group"}
                  </TableHead>
                  <TableHead
                    className="text-[11px] uppercase tracking-[0.10em] text-right"
                    style={{ color: "var(--text-lo)" }}
                  >
                    {locale === "ar" ? "جديدة" : "New"}
                  </TableHead>
                  <TableHead
                    className="text-[11px] uppercase tracking-[0.10em] text-right"
                    style={{ color: "var(--text-lo)" }}
                  >
                    {locale === "ar" ? "لا تزال مفتوحة" : "Still open"}
                  </TableHead>
                  <TableHead
                    className="text-[11px] uppercase tracking-[0.10em] text-right"
                    style={{ color: "var(--text-lo)" }}
                  >
                    {locale === "ar" ? "وسيط الأيام" : "Median days"}
                  </TableHead>
                  <TableHead
                    className="text-[11px] uppercase tracking-[0.10em]"
                    style={{ color: "var(--text-lo)" }}
                  >
                    {locale === "ar" ? "السبب الأعلى" : "Top reason"}
                  </TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {ownerRows.length === 0 && (
                  <TableRow>
                    <TableCell
                      colSpan={5}
                      className="text-[12px]"
                      style={{ color: "var(--text-lo)" }}
                    >
                      {loadError
                        ? loadError
                        : loading
                          ? ar
                            ? "جارٍ قراءة بيانات القائمة…"
                            : "Reading the queue…"
                          : ar
                            ? "لا توجد بيانات اختناق في هذا الأسبوع."
                            : "No stall data for this week."}
                    </TableCell>
                  </TableRow>
                )}
                {ownerRows.map((row) => (
                  <TableRow key={row.group} style={{ borderColor: "var(--border-soft)" }}>
                    <TableCell
                      className="text-[13px] font-medium"
                      style={{ color: "var(--text-hi)" }}
                    >
                      {locale === "ar" ? row.groupAr : row.group}
                    </TableCell>
                    <TableCell
                      className="text-[13px] tabular text-right"
                      style={{ color: "var(--text-hi)" }}
                      dir="ltr"
                    >
                      {row.newStalls}
                    </TableCell>
                    <TableCell
                      className="text-[13px] tabular text-right"
                      style={{ color: "var(--text-hi)" }}
                      dir="ltr"
                    >
                      {row.stillOpen}
                    </TableCell>
                    <TableCell
                      className="text-[13px] tabular text-right"
                      style={{ color: "var(--text-hi)" }}
                      dir="ltr"
                    >
                      {row.medianDays !== null ? `${row.medianDays}d` : "—"}
                    </TableCell>
                    <TableCell className="text-[12px]" style={{ color: "var(--text-mid)" }}>
                      {locale === "ar" ? row.topReasonAr : row.topReason}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        </div>

        {/* Stall breakdown by stage — bar chart */}
        <div className="space-y-2">
          <h3 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {locale === "ar" ? "تفصيل الاختناقات حسب المرحلة" : "Stall breakdown by stage"}
          </h3>
          <div className="ast-card-2 p-4 space-y-2.5">
            {stageRows.length === 0 && (
              <p className="text-[12px]" style={{ color: "var(--text-lo)" }}>
                {loading ? (ar ? "جارٍ القراءة…" : "Reading…") : ar ? "لا بيانات." : "No data."}
              </p>
            )}
            {stageRows.map((row, i) => {
              const color = STAGE_BAND_COLOR[row.band];
              const bg = STAGE_BAND_BG[row.band];
              const dotClass = STAGE_BAND_DOT[row.band];
              const pct = (row.count / maxStageCount) * 100;
              return (
                <div key={row.key} className="flex items-center gap-3">
                  <div className="w-[110px] sm:w-[140px] shrink-0 flex items-center gap-2">
                    <span className={cn("ast-dot", dotClass)} aria-hidden="true" />
                    <span className="text-[12px]" style={{ color: "var(--text-hi)" }}>
                      {locale === "ar" ? row.labelAr : row.label}
                    </span>
                  </div>
                  <div
                    className="flex-1 h-6 rounded-full overflow-hidden"
                    style={{ background: "var(--surface-3)" }}
                  >
                    <motion.div
                      initial={{ width: 0 }}
                      animate={{ width: `${pct}%` }}
                      transition={{ duration: 0.32, delay: i * 0.04, ease: [0.2, 0.8, 0.2, 1] }}
                      className="h-full rounded-full"
                      style={{ background: color, opacity: row.count === 0 ? 0.18 : 0.85 }}
                    />
                  </div>
                  <div className="w-[60px] text-right shrink-0 flex items-center justify-end gap-1.5">
                    <span
                      className="inline-flex items-center justify-center h-5 px-1.5 rounded-full text-[11px] font-mono tabular"
                      style={{ background: bg, color, border: `1px solid ${color}33` }}
                      dir="ltr"
                    >
                      {row.count}
                    </span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Top 3 actions this week */}
        <div className="space-y-2">
          <div className="flex items-center gap-2">
            <ListChecks
              className="w-4 h-4"
              strokeWidth={1.75}
              style={{ color: "var(--accent-500)" }}
            />
            <h3 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
              {locale === "ar" ? "أهم 3 إجراءات هذا الأسبوع" : "Top 3 actions this week"}
            </h3>
            <span
              className="inline-flex items-center gap-1 h-5 px-2 rounded-full text-[11px] font-mono tabular"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-mid)",
              }}
              dir="ltr"
            >
              {doneCount}/{actions.length}
            </span>
          </div>
          <ul className="space-y-2">
            {actions.length === 0 && (
              <li className="text-[12px]" style={{ color: "var(--text-lo)" }}>
                {loading ? (ar ? "جارٍ القراءة…" : "Reading…") : ar ? "لا إجراءات." : "No actions."}
              </li>
            )}
            {actions.map((a) => (
              <li
                key={a.id}
                className="flex items-start gap-3 p-3 rounded-[10px]"
                style={{
                  background: a.done ? "rgba(14,159,110,0.06)" : "var(--surface-2)",
                  border: `1px solid ${a.done ? "rgba(14,159,110,0.25)" : "var(--border)"}`,
                }}
              >
                <button
                  type="button"
                  onClick={() => toggleAction(a.id)}
                  aria-pressed={a.done}
                  className="ast-focus inline-flex items-center justify-center w-6 h-6 rounded-md shrink-0 transition-colors mt-0.5"
                  style={{
                    background: a.done ? "var(--status-steady)" : "var(--surface-3)",
                    color: a.done ? "white" : "var(--text-lo)",
                    border: `1px solid ${a.done ? "var(--status-steady)" : "var(--border)"}`,
                  }}
                  aria-label={
                    a.done
                      ? locale === "ar"
                        ? "تم"
                        : "Done"
                      : locale === "ar"
                        ? "اضغط لإنهاء"
                        : "Mark done"
                  }
                >
                  {a.done && <CheckCircle2 className="w-3.5 h-3.5" strokeWidth={2} />}
                </button>
                <p
                  className="text-[13px] flex-1"
                  style={{
                    color: a.done ? "var(--text-mid)" : "var(--text-hi)",
                    textDecoration: a.done ? "line-through" : "none",
                  }}
                >
                  {locale === "ar" ? a.textAr : a.text}
                </p>
              </li>
            ))}
          </ul>
        </div>

        {/* Schedule + email row */}
        <div
          className="flex flex-col sm:flex-row sm:items-center gap-3 p-3 rounded-[10px]"
          style={{ background: "var(--surface-2)", border: "1px solid var(--border)" }}
        >
          <div className="flex items-center gap-3 flex-1 min-w-0">
            <div
              className="flex items-center justify-center w-9 h-9 rounded-full shrink-0"
              style={{ background: "rgba(201,162,39,0.10)", color: "var(--accent-500)" }}
            >
              <Calendar className="w-4 h-4" strokeWidth={1.75} />
            </div>
            <div className="min-w-0">
              <p className="text-[13px] font-medium" style={{ color: "var(--text-hi)" }}>
                {locale === "ar" ? "جدولة هذا الملخّص أسبوعياً" : "Schedule this digest weekly"}
              </p>
              <p className="text-[11px]" style={{ color: "var(--text-lo)" }}>
                {locale === "ar" ? "كل اثنين 09:00 آسيا/دبي" : "Every Monday 09:00 Asia/Dubai"}
              </p>
            </div>
          </div>
          <Switch
            checked={scheduled}
            onCheckedChange={handleSchedule}
            aria-label={locale === "ar" ? "جدولة أسبوعية" : "Schedule weekly"}
          />
        </div>

        <DialogFooter>
          <button
            type="button"
            onClick={() => onOpenChange(false)}
            className="ast-focus inline-flex items-center gap-2 h-11 px-4 rounded-full text-[13px] font-medium"
            style={{
              background: "var(--surface-2)",
              border: "1px solid var(--border)",
              color: "var(--text-hi)",
            }}
          >
            {locale === "ar" ? "إغلاق" : "Close"}
          </button>
          <button
            type="button"
            onClick={handleEmail}
            disabled={emailing}
            className="ast-focus inline-flex items-center gap-2 h-11 px-4 rounded-full text-[13px] font-medium disabled:opacity-60"
            style={{
              background: "var(--brand-500)",
              color: "var(--surface-0)",
              border: "1px solid var(--brand-500)",
            }}
          >
            {emailing ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.75} />
            ) : (
              <Mail className="w-3.5 h-3.5" strokeWidth={1.75} />
            )}
            {locale === "ar" ? "أرسل لي الملخّص" : "Email me this digest"}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
