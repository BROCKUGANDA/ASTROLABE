"use client";

import { motion } from "framer-motion";
import {
  UserCircle,
  MapPin,
  Calendar,
  Briefcase,
  Users,
  ShieldCheck,
  Edit3,
  Download,
  LogOut,
  RefreshCw,
  Loader2,
} from "lucide-react";
import { useAppStore, type ActiveSession } from "@/lib/store/app-store";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { reauthenticate } from "@/lib/session-client";
import { NOW } from "@/lib/data/pack";
import { AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogTitle, DialogDescription } from "@/components/ui/dialog";

interface ProfileData {
  displayName: string;
  displayNameAr?: string;
  role: string;
  roleAr?: string;
  team: string;
  location: string;
  startDate: string;
  manager: { name: string; role: string };
  hrbp: { name: string; role: string };
  journeyType: string;
  stage: string;
  dayInStage: number;
}

export function ProfileScreen() {
  const locale = useAppStore((s) => s.locale);
  const employeeId = useAppStore((s) => s.currentEmployeeId);
  const setView = useAppStore((s) => s.setView);
  const session = useAppStore((s) => s.session);
  const signOutAction = useAppStore((s) => s.signOut);
  const theme = useAppStore((s) => s.theme);
  const toggleTheme = useAppStore((s) => s.toggleTheme);
  const reducedMotion = useAppStore((s) => s.reducedMotion);
  const toggleReducedMotion = useAppStore((s) => s.toggleReducedMotion);
  const ar = locale === "ar";
  const [data, setData] = useState<ProfileData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [exporting, setExporting] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [reauthenticating, setReauthenticating] = useState(false);
  const [correctionOpen, setCorrectionOpen] = useState(false);
  const [correctionField, setCorrectionField] = useState("");
  const [correctionDetail, setCorrectionDetail] = useState("");
  const [correctionSending, setCorrectionSending] = useState(false);

  /**
   * Ask the platform to correct a detail. The request is recorded in the
   * audit chain against this session and answered with a receipt the
   * employee can quote; the server says exactly that, and so does this
   * screen. It does not pretend a case was opened.
   */
  async function submitCorrection() {
    if (!correctionField.trim()) {
      toast.error(ar ? "اختر العنصر الذي تريد تصحيحه." : "Pick the item to correct.");
      return;
    }
    setCorrectionSending(true);
    try {
      const res = await fetch("/api/v1/me/correction", {
        method: "POST",
        headers: { "content-type": "application/json" },
        credentials: "same-origin",
        body: JSON.stringify({ field: correctionField, detail: correctionDetail }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        data?: { receipt: string; handling: string };
        error?: { message?: string };
      };
      if (!res.ok || json.ok === false || !json.data) {
        throw new Error(json.error?.message ?? `HTTP ${res.status}`);
      }
      setCorrectionOpen(false);
      setCorrectionField("");
      setCorrectionDetail("");
      toast.success(
        ar ? `سُجّل الطلب ${json.data.receipt}` : `Request recorded ${json.data.receipt}`,
        {
          description: json.data.handling,
          duration: 8000,
        },
      );
    } catch (err) {
      toast.error(ar ? "تعذّر تسجيل الطلب" : "Couldn't record the request", {
        description: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setCorrectionSending(false);
    }
  }

  /**
   * Export the employee's own record.
   *
   * The button used to fire a toast and do nothing, which is worse than no
   * button: it told the employee their data was on its way. The export is a
   * real endpoint that requires a fresh sign-in, so the flow is: re-authenticate,
   * then download the JSON the server produced.
   */
  async function exportProfile() {
    setExporting(true);
    try {
      const fresh = await reauthenticate();
      if (!fresh) {
        toast.error(
          ar ? "تحتاج إلى تسجيل دخول جديد قبل التصدير." : "Sign in again before exporting.",
        );
        return;
      }
      const res = await fetch(`/api/v1/me/data?format=json&employeeId=${employeeId}`);
      if (!res.ok) {
        toast.error(ar ? "تعذّر التصدير. حاول مرة أخرى." : "The export failed. Please try again.");
        return;
      }
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `astrolabe-my-data-${employeeId}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      toast.success(ar ? "تم تنزيل بياناتك." : "Your data has been downloaded.");
    } catch {
      toast.error(ar ? "تعذّر التصدير." : "The export failed.");
    } finally {
      setExporting(false);
    }
  }

  /** Sign out and return to the door. */
  async function handleSignOut(scope: "this-device" | "all") {
    setSigningOut(true);
    await signOutAction(scope);
    // The gate re-checks the session on load, so a reload is the honest way
    // back to the sign-in screen.
    window.location.reload();
  }

  /** Refresh the session without re-typing anything. */
  async function handleReauthenticate() {
    setReauthenticating(true);
    const ok = await reauthenticate();
    setReauthenticating(false);
    if (ok) {
      toast.success(ar ? "تم تجديد الجلسة." : "Your session has been refreshed.");
    } else {
      toast.error(
        ar
          ? "تعذّر تجديد الجلسة. سجّل الدخول من جديد."
          : "Could not refresh the session. Sign in again.",
      );
    }
  }

  useEffect(() => {
    (async () => {
      setLoading(true);
      setLoadError(null);
      try {
        const res = await fetch(
          `/api/v1/journey/me?employeeId=${employeeId}&asOf=${encodeURIComponent(NOW.toISOString())}`,
        );
        const json = await res.json();
        if (!json.ok || !json.data) {
          setLoadError(json?.error?.message ?? `HTTP ${res.status}`);
          return;
        }
        const e = json.data.employee;
        setData({
          displayName: e.displayName,
          displayNameAr: e.displayNameAr,
          role: e.role,
          roleAr: e.roleAr,
          team: e.team,
          location: e.location,
          startDate: e.startDate,
          manager: e.manager || { name: "Not assigned", role: "" },
          hrbp: e.hrbp || { name: "Not assigned", role: "" },
          journeyType: e.journeyType,
          stage: json.data.stage,
          dayInStage: json.data.dayInStage,
        });
      } catch (err) {
        setLoadError(err instanceof Error ? err.message : "network error");
      } finally {
        setLoading(false);
      }
    })();
  }, [employeeId, reloadKey]);

  if (loading) {
    return (
      <div className="max-w-[700px] mx-auto px-4 py-10">
        <div className="ast-card h-64 ast-shimmer rounded-[14px]" />
      </div>
    );
  }

  if (!data) {
    // A failed fetch used to return null: a blank screen with no message
    // and no way back. Say what happened and offer the retry.
    return (
      <div className="max-w-[700px] mx-auto px-4 py-10" role="alert">
        <div
          className="ast-card p-6 flex flex-col sm:flex-row sm:items-center gap-4"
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
              {ar ? "تعذّر تحميل ملفك الآن." : "We couldn't load your profile right now."}
            </p>
            <p className="text-[13px] mt-1" style={{ color: "var(--text-mid)" }}>
              {loadError ?? (ar ? "خطأ شبكة" : "Network error")}
            </p>
          </div>
          <button
            type="button"
            onClick={() => setReloadKey((k) => k + 1)}
            className="rounded-[10px] px-3 py-2 text-sm font-semibold shrink-0"
            style={{ background: "var(--brand-600)", color: "#fff" }}
          >
            {ar ? "إعادة المحاولة" : "Try again"}
          </button>
        </div>
      </div>
    );
  }

  const name = ar && data.displayNameAr ? data.displayNameAr : data.displayName;
  const role = ar && data.roleAr ? data.roleAr : data.role;

  return (
    <div
      dir={ar ? "rtl" : "ltr"}
      className="max-w-[700px] mx-auto px-4 sm:px-6 py-6 lg:py-10 space-y-6"
    >
      {/* Header */}
      <div>
        <div
          className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em]"
          style={{ color: "var(--brand-400)" }}
        >
          <UserCircle className="w-3.5 h-3.5" strokeWidth={1.75} />
          <span>{ar ? "ملفك" : "Your profile"}</span>
        </div>
        <h1
          className="mt-2 text-[28px] sm:text-[32px] font-semibold tracking-tight"
          style={{ color: "var(--text-hi)" }}
        >
          {name}
        </h1>
        <p className="mt-1 text-[14px]" style={{ color: "var(--text-mid)" }}>
          {role} · {data.team}
        </p>
      </div>

      {/* Profile card with avatar */}
      <motion.div
        initial={{ opacity: 0, y: 8 }}
        animate={{ opacity: 1, y: 0 }}
        className="ast-card p-6 flex items-center gap-5"
      >
        <div
          className="flex items-center justify-center w-20 h-20 rounded-full text-[28px] font-bold shrink-0"
          style={{
            background:
              "radial-gradient(circle at 30% 30%, rgba(22,154,165,0.25), rgba(11,17,28,0.4))",
            border: "2px solid rgba(22,154,165,0.35)",
            color: "var(--brand-400)",
          }}
        >
          {name.charAt(0).toUpperCase()}
        </div>
        <div className="flex-1 min-w-0">
          <h2 className="text-[20px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {name}
          </h2>
          <p className="text-[13px]" style={{ color: "var(--text-mid)" }}>
            {role}
          </p>
          <div
            className="flex items-center gap-3 mt-2 text-[12px] tabular"
            style={{ color: "var(--text-lo)" }}
          >
            <span className="inline-flex items-center gap-1">
              <MapPin className="w-3 h-3" strokeWidth={1.75} /> {data.location}
            </span>
            <span className="inline-flex items-center gap-1">
              <Calendar className="w-3 h-3" strokeWidth={1.75} /> {ar ? "يوم" : "Day"}{" "}
              {data.dayInStage}
            </span>
          </div>
        </div>
        {/*
          These details are owned by the organisation's own systems (the
          identity provider and the HRIS). The honest affordance is a real
          correction request, recorded against this session with a receipt,
          plus the named human to follow up with.
        */}
        <button
          onClick={() => setCorrectionOpen(true)}
          className="ast-focus inline-flex items-center gap-1.5 h-9 px-3 rounded-full text-[12px] font-medium shrink-0"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-mid)",
          }}
        >
          <Edit3 className="w-3.5 h-3.5" strokeWidth={1.75} />
          <span className="hidden sm:inline">{ar ? "اطلب تصحيحاً" : "Request a correction"}</span>
        </button>
      </motion.div>

      {/* Details grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <DetailCard icon={Briefcase} label={ar ? "الدور" : "Role"} value={role} />
        <DetailCard icon={Users} label={ar ? "الفريق" : "Team"} value={data.team} />
        <DetailCard icon={MapPin} label={ar ? "الموقع" : "Location"} value={data.location} />
        <DetailCard
          icon={Calendar}
          label={ar ? "تاريخ البدء" : "Start date"}
          value={data.startDate.slice(0, 10)}
        />
      </div>

      {/* Manager + HRBP */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div className="ast-card p-5">
          <p
            className="text-[10px] uppercase tracking-[0.14em] mb-2"
            style={{ color: "var(--text-lo)" }}
          >
            {ar ? "مديرك" : "Your manager"}
          </p>
          <p className="text-[15px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {data.manager.name}
          </p>
          <p className="text-[12px]" style={{ color: "var(--text-mid)" }}>
            {data.manager.role}
          </p>
        </div>
        <div className="ast-card p-5">
          <p
            className="text-[10px] uppercase tracking-[0.14em] mb-2"
            style={{ color: "var(--text-lo)" }}
          >
            {ar ? "شريك الموارد البشرية" : "Your HRBP"}
          </p>
          <p className="text-[15px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {data.hrbp.name}
          </p>
          <p className="text-[12px]" style={{ color: "var(--text-mid)" }}>
            {data.hrbp.role}
          </p>
        </div>
      </div>

      {/* Journey summary */}
      <div className="ast-card p-5">
        <div className="flex items-center gap-2 mb-3">
          <ShieldCheck
            className="w-4 h-4"
            strokeWidth={1.75}
            style={{ color: "var(--brand-400)" }}
          />
          <h3 className="text-[14px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {ar ? "حالة الرحلة" : "Journey status"}
          </h3>
        </div>
        <div className="grid grid-cols-3 gap-3 text-center">
          <div>
            <p
              className="text-[10px] uppercase tracking-[0.12em]"
              style={{ color: "var(--text-lo)" }}
            >
              {ar ? "النوع" : "Type"}
            </p>
            <p className="text-[14px] font-semibold mt-1" style={{ color: "var(--brand-400)" }}>
              {data.journeyType === "onboarding"
                ? ar
                  ? "التحاق"
                  : "Onboarding"
                : ar
                  ? "تنقل"
                  : "Mobility"}
            </p>
          </div>
          <div>
            <p
              className="text-[10px] uppercase tracking-[0.12em]"
              style={{ color: "var(--text-lo)" }}
            >
              {ar ? "المرحلة" : "Stage"}
            </p>
            <p className="text-[14px] font-semibold mt-1" style={{ color: "var(--text-hi)" }}>
              {data.stage}
            </p>
          </div>
          <div>
            <p
              className="text-[10px] uppercase tracking-[0.12em]"
              style={{ color: "var(--text-lo)" }}
            >
              {ar ? "اليوم" : "Day"}
            </p>
            <p
              className="text-[14px] font-semibold mt-1 tabular"
              style={{ color: "var(--accent-500)" }}
            >
              {data.dayInStage}
            </p>
          </div>
        </div>
      </div>

      {/* Preferences: both toggles reach real behaviour (the theme swaps the
          token set, reduced motion gates every animated surface). */}
      <div className="ast-card p-5" dir={ar ? "rtl" : "ltr"}>
        <p
          className="text-[10px] uppercase tracking-[0.14em] mb-3"
          style={{ color: "var(--text-lo)" }}
        >
          {ar ? "التفضيلات" : "Preferences"}
        </p>
        <div className="flex flex-col gap-3">
          <label className="flex items-center justify-between gap-4 cursor-pointer">
            <span className="text-[13px]" style={{ color: "var(--text-hi)" }}>
              {ar ? "المظهر الداكن" : "Dark theme"}
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={theme === "dark"}
              onChange={toggleTheme}
              aria-label={ar ? "المظهر الداكن" : "Dark theme"}
              className="h-5 w-9 accent-[var(--brand-500)]"
            />
          </label>
          <label className="flex items-center justify-between gap-4 cursor-pointer">
            <span className="text-[13px]" style={{ color: "var(--text-hi)" }}>
              {ar ? "تقليل الحركة" : "Reduce motion"}
            </span>
            <input
              type="checkbox"
              role="switch"
              checked={reducedMotion}
              onChange={toggleReducedMotion}
              aria-label={ar ? "تقليل الحركة" : "Reduce motion"}
              className="h-5 w-9 accent-[var(--brand-500)]"
            />
          </label>
        </div>
      </div>

      {/* Session — who is signed in, for how long, and the way out */}
      <SessionCard
        session={session}
        ar={ar}
        busy={signingOut || reauthenticating}
        onRefresh={() => void handleReauthenticate()}
        onSignOutAll={() => void handleSignOut("all")}
        onSignOutHere={() => void handleSignOut("this-device")}
      />

      {/* Actions */}
      <div className="flex flex-wrap gap-3">
        {" "}
        <button
          onClick={() => setView("me")}
          className="ast-focus inline-flex items-center gap-2 h-11 px-5 rounded-[10px] text-[13px] font-semibold"
          style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
        >
          <ShieldCheck className="w-4 h-4" strokeWidth={1.75} />
          {ar ? "الخصوصية والبيانات" : "Privacy & data"}
        </button>
        <button
          onClick={exportProfile}
          disabled={exporting}
          className="ast-focus inline-flex items-center gap-2 h-11 px-5 rounded-[10px] text-[13px] font-medium disabled:opacity-60"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        >
          <Download className="w-4 h-4" strokeWidth={1.75} />
          {exporting
            ? ar
              ? "جارٍ التصدير…"
              : "Exporting…"
            : ar
              ? "تصدير ملفي"
              : "Export my profile"}
        </button>
        <button
          onClick={() => handleSignOut("all")}
          disabled={signingOut}
          className="ast-focus inline-flex items-center gap-2 h-11 px-5 rounded-[10px] text-[13px] font-medium disabled:opacity-60"
          style={{
            background: "transparent",
            border: "1px solid var(--border)",
            color: "var(--text-mid)",
          }}
        >
          <LogOut className="w-4 h-4" strokeWidth={1.75} />
          {ar ? "تسجيل الخروج" : "Sign out"}
        </button>
      </div>

      {/* Correction request */}
      <Dialog open={correctionOpen} onOpenChange={setCorrectionOpen}>
        <DialogContent
          className="sm:max-w-[520px]"
          style={{
            background: "var(--surface-1)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        >
          <DialogTitle style={{ color: "var(--text-hi)" }}>
            {ar ? "اطلب تصحيحاً" : "Request a correction"}
          </DialogTitle>
          <DialogDescription style={{ color: "var(--text-mid)" }}>
            {ar
              ? "يُسجَّل طلبك في سجل التدقيق مقابل جلستك وتُعطى رقماً مرجعياً يمكنك الاستشهاد به عند المتابعة."
              : "Your request is recorded in the audit chain against your session and answered with a receipt you can quote when you follow up."}
          </DialogDescription>
          <div className="space-y-3 mt-2">
            <label className="block text-[12px] font-medium" style={{ color: "var(--text-mid)" }}>
              {ar ? "ما الذي يحتاج تصحيحاً؟" : "What needs correcting?"}
              <select
                value={correctionField}
                onChange={(e) => setCorrectionField(e.target.value)}
                className="ast-focus mt-1.5 h-10 w-full rounded-md px-2 text-[13px]"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  color: "var(--text-hi)",
                }}
              >
                <option value="">{ar ? "اختر عنصراً" : "Choose an item"}</option>
                {["name", "role", "team", "location", "start date", "manager", "HRBP"].map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </select>
            </label>
            <label className="block text-[12px] font-medium" style={{ color: "var(--text-mid)" }}>
              {ar ? "التفاصيل (اختياري)" : "Details (optional)"}
              <textarea
                value={correctionDetail}
                onChange={(e) => setCorrectionDetail(e.target.value)}
                maxLength={2000}
                rows={3}
                className="ast-focus mt-1.5 w-full rounded-md p-2 text-[13px]"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  color: "var(--text-hi)",
                }}
              />
            </label>
            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setCorrectionOpen(false)}
                className="ast-focus inline-flex items-center gap-2 h-10 px-4 rounded-full text-[13px] font-medium"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  color: "var(--text-hi)",
                }}
              >
                {ar ? "إلغاء" : "Cancel"}
              </button>
              <button
                type="button"
                onClick={() => void submitCorrection()}
                disabled={correctionSending}
                className="ast-focus inline-flex items-center gap-2 h-10 px-4 rounded-full text-[13px] font-semibold disabled:opacity-60"
                style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
              >
                {correctionSending ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={1.75} />
                ) : null}
                {ar ? "أرسل الطلب" : "Send request"}
              </button>
            </div>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/**
 * The session card.
 *
 * A person who is signed in should be able to see that plainly: who the
 * session is, how long it has left, when it was last proved fresh, and the
 * two ways out — this browser, or every browser. The countdown is against the
 * server's own expiry, so it cannot drift into promising more time than the
 * server will give.
 */
function SessionCard({
  session,
  ar,
  busy,
  onRefresh,
  onSignOutAll,
  onSignOutHere,
}: {
  session: ActiveSession | null;
  ar: boolean;
  busy: boolean;
  onRefresh: () => void;
  onSignOutAll: () => void;
  onSignOutHere: () => void;
}) {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);

  if (!session) {
    return (
      <div className="ast-card p-5">
        <h3 className="text-[14px] font-semibold" style={{ color: "var(--text-hi)" }}>
          {ar ? "الجلسة" : "Session"}
        </h3>
        <p className="mt-1 text-[12px]" style={{ color: "var(--text-mid)" }}>
          {ar ? "لا توجد جلسة في هذا المتصفح." : "No session is held in this browser."}
        </p>
      </div>
    );
  }

  const remainingMs = new Date(session.expiresAt).getTime() - now;
  const expired = remainingMs <= 0;
  const minutes = Math.floor(remainingMs / 60_000);
  const hours = Math.floor(minutes / 60);
  const remainingLabel = expired
    ? ar
      ? "منتهية"
      : "expired"
    : hours >= 1
      ? ar
        ? `${hours} س ${minutes % 60} د`
        : `${hours}h ${minutes % 60}m`
      : ar
        ? `${minutes} د`
        : `${minutes}m`;

  const scopeLabel = Array.isArray(session.scope)
    ? `${session.scope.length} ${ar ? "سجل" : session.scope.length === 1 ? "record" : "records"}`
    : session.scope;

  return (
    <div className="ast-card p-5">
      <div className="flex items-center gap-2 mb-3">
        <ShieldCheck className="w-4 h-4" strokeWidth={1.75} style={{ color: "var(--brand-400)" }} />
        <h3 className="text-[14px] font-semibold" style={{ color: "var(--text-hi)" }}>
          {ar ? "الجلسة" : "Session"}
        </h3>
        <span
          className="ms-auto rounded-full px-2 py-0.5 text-[10px] tabular"
          style={{
            background: expired ? "rgba(220,38,38,0.10)" : "rgba(22,154,165,0.10)",
            border: `1px solid ${expired ? "rgba(220,38,38,0.35)" : "rgba(22,154,165,0.30)"}`,
            color: expired ? "var(--status-friction)" : "var(--brand-400)",
          }}
        >
          {remainingLabel}
        </span>
      </div>

      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5 text-[12px]">
        <dt style={{ color: "var(--text-lo)" }}>{ar ? "الحساب" : "Signed in as"}</dt>
        <dd style={{ color: "var(--text-hi)" }}>{session.name}</dd>
        <dt style={{ color: "var(--text-lo)" }}>{ar ? "الدور" : "Role"}</dt>
        <dd style={{ color: "var(--text-hi)" }}>{session.role}</dd>
        <dt style={{ color: "var(--text-lo)" }}>{ar ? "النطاق" : "Scope"}</dt>
        <dd style={{ color: "var(--text-hi)" }}>{scopeLabel}</dd>
      </dl>

      <div className="mt-4 flex flex-wrap gap-2">
        <button
          type="button"
          onClick={onRefresh}
          disabled={busy}
          className="ast-focus inline-flex h-9 items-center gap-2 rounded-[10px] px-3 text-[12px] font-medium disabled:opacity-60"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        >
          <RefreshCw className="w-3.5 h-3.5" strokeWidth={1.75} />
          {ar ? "تجديد الجلسة" : "Refresh session"}
        </button>
        <button
          type="button"
          onClick={onSignOutHere}
          disabled={busy}
          className="ast-focus inline-flex h-9 items-center gap-2 rounded-[10px] px-3 text-[12px] font-medium disabled:opacity-60"
          style={{
            background: "transparent",
            border: "1px solid var(--border)",
            color: "var(--text-mid)",
          }}
        >
          {ar ? "خروج من هذا الجهاز فقط" : "Sign out on this device"}
        </button>
        <button
          type="button"
          onClick={onSignOutAll}
          disabled={busy}
          className="ast-focus inline-flex h-9 items-center gap-2 rounded-[10px] px-3 text-[12px] font-medium disabled:opacity-60"
          style={{
            background: "transparent",
            border: "1px solid var(--border)",
            color: "var(--text-mid)",
          }}
        >
          <LogOut className="w-3.5 h-3.5" strokeWidth={1.75} />
          {ar ? "خروج من كل الأجهزة" : "Sign out everywhere"}
        </button>
      </div>

      <p className="mt-3 text-[11px] leading-relaxed" style={{ color: "var(--text-lo)" }}>
        {ar
          ? "كل جلسة تُسجَّل في سجل التدقيق مع من قرأ ماذا. إنهاء الجلسة من كل الأجهزة يُبطل الجلسات المفتوحة في كل المتصفحات."
          : "Every session is written to the audit log with who read what. Signing out everywhere invalidates the sessions open in every browser."}
      </p>
    </div>
  );
}

function DetailCard({
  icon: Icon,
  label,
  value,
}: {
  icon: typeof Briefcase;
  label: string;
  value: string;
}) {
  return (
    <div className="ast-card p-4 flex items-center gap-3">
      <div
        className="flex items-center justify-center w-9 h-9 rounded-full shrink-0"
        style={{ background: "rgba(22,154,165,0.08)", color: "var(--brand-400)" }}
      >
        <Icon className="w-4 h-4" strokeWidth={1.75} />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-[10px] uppercase tracking-[0.12em]" style={{ color: "var(--text-lo)" }}>
          {label}
        </p>
        <p className="text-[13px] font-medium truncate" style={{ color: "var(--text-hi)" }}>
          {value}
        </p>
      </div>
    </div>
  );
}
