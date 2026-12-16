"use client";

/**
 * ASTROLABE — the sign-in screen.
 *
 * The console used to open straight into a synthetic session: the page asked
 * the server for one the moment it mounted, and a visitor was already an
 * employee before they had decided to be. That is a demo convenience, not a
 * way to publish a platform, so the door now exists:
 *
 *   - Enterprise single sign-on is the way in, and it is the only way in on a
 *     deployment that has federated. If federation is configured but the
 *     deployment has not published a start URL, the button says exactly that
 *     instead of failing silently.
 *   - The synthetic demo is offered second, labelled as synthetic, and it
 *     disappears entirely when the deployment turns the demo off.
 *   - The compass — the brand mark, drawn in three dimensions — is the thing
 *     that greets a person. It idles the way an instrument on a table does.
 *
 * Nothing here decides who the visitor is. The screen asks the server what it
 * offers, sends the choice back, and the server answers with a session.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { motion, useMotionValue, useTransform } from "framer-motion";
import {
  Compass,
  Languages,
  Loader2,
  Lock,
  ShieldCheck,
  Sparkles,
  TriangleAlert,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import {
  fetchEntryConfig,
  signInAsDemoConsole,
  signInAsEmployee,
  type EntryConfig,
} from "@/lib/session-client";
import { CompassRose3D } from "@/components/three/compass";
import { ConstellationBg } from "@/components/astrolabe/constellation-bg";

export interface SignInScreenProps {
  /**
   * Called once the server has issued a session. The console opens when this
   * resolves — the screen waits for it, so it never sits in a loading state
   * over a console that has not arrived.
   */
  onSignedIn: (result: { role: string; employeeId?: string }) => void | Promise<void>;
  /** Already-fetched deployment configuration, when the page has it. */
  config?: EntryConfig | null;
}

type Busy = null | "employee" | "sso" | "admin" | "judge";

export function SignInScreen({ onSignedIn, config }: SignInScreenProps) {
  const locale = useAppStore((s) => s.locale);
  const setLocale = useAppStore((s) => s.setLocale);
  const reducedMotion = useAppStore((s) => s.reducedMotion);
  const ar = locale === "ar";
  const dir = ar ? "rtl" : "ltr";

  const [entry, setEntry] = useState<EntryConfig | null>(config ?? null);
  const [personaId, setPersonaId] = useState<string>(config?.personas?.[0]?.id ?? "");
  const [busy, setBusy] = useState<Busy>(null);
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(Boolean(config));

  // Parallax: the instrument leans a few pixels against the cursor. Small on
  // purpose — the rose is the object, not the effect.
  const mx = useMotionValue(0);
  const my = useMotionValue(0);
  const roseX = useTransform(mx, [-0.5, 0.5], [10, -10]);
  const roseY = useTransform(my, [-0.5, 0.5], [10, -10]);
  const roseRotate = useTransform(mx, [-0.5, 0.5], [-3, 3]);
  const trackRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (config) return;
    let cancelled = false;
    void fetchEntryConfig().then((cfg) => {
      if (cancelled) return;
      setEntry(cfg);
      setPersonaId(cfg?.personas?.[0]?.id ?? "");
      setLoaded(true);
      if (!cfg) {
        // A failed fetch used to render as an empty door with every control
        // disabled and no explanation. Say so, and make retry possible.
        setError(
          ar
            ? "تعذّر الوصول إلى خدمة تسجيل الدخول. أعد المحاولة."
            : "We could not reach the sign-in service. Please retry.",
        );
      }
    });
    return () => {
      cancelled = true;
    };
  }, [config, ar]);

  // A navigation to a dead identity-provider URL never fires pagehide/pageshow
  // in this tab, so a stuck "sso" busy state would disable the whole door
  // forever. Races and dead ends both come back here.
  useEffect(() => {
    const reset = () => setBusy(null);
    const onVisibility = () => {
      if (document.visibilityState === "visible") reset();
    };
    window.addEventListener("pageshow", reset);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pageshow", reset);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // Upper bound on any busy state: if the action has not navigated or
  // resolved within 10s, the controls re-enable with an explanatory error.
  useEffect(() => {
    if (busy === null) return;
    const timer = window.setTimeout(() => {
      setBusy(null);
      setError(
        ar
          ? "استغرق هذا وقتًا أطول من المتوقع. لم يُفقد شيء — حاول مرة أخرى."
          : "That took longer than expected. Nothing was lost — please try again.",
      );
    }, 10_000);
    return () => window.clearTimeout(timer);
  }, [busy, ar]);

  const onMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    // The instrument leans against the cursor; under reduced motion it holds still.
    if (reducedMotion) return;
    const el = trackRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    mx.set((e.clientX - rect.left) / rect.width - 0.5);
    my.set((e.clientY - rect.top) / rect.height - 0.5);
  };

  const selected = useMemo(
    () => entry?.personas?.find((p) => p.id === personaId) ?? null,
    [entry, personaId],
  );

  const ssoAvailable = Boolean(entry?.sso?.enabled && entry?.sso?.startUrl);

  async function startSso() {
    if (!entry?.sso?.startUrl) return;
    setBusy("sso");
    setError(null);
    try {
      const url = new URL(entry.sso.startUrl, window.location.origin);
      url.searchParams.set("returnTo", window.location.origin);
      window.location.assign(url.toString());
    } catch {
      setBusy(null);
      setError(
        ar
          ? "تعذّر بدء تسجيل الدخول الموحد. يرجى الاتصال بالمسؤول."
          : "We could not start single sign-on. Please contact your administrator.",
      );
    }
  }

  async function enterAsPersona() {
    if (!personaId) return;
    setBusy("employee");
    setError(null);
    const ok = await signInAsEmployee(personaId);
    if (!ok) {
      setBusy(null);
      setError(
        ar
          ? "تعذّر فتح الجلسة التجريبية. حاول مرة أخرى."
          : "We could not open the demo session. Please try again.",
      );
      return;
    }
    await onSignedIn({ role: "employee", employeeId: personaId });
  }

  async function enterConsole(consoleId: string) {
    if (consoleId !== "admin" && consoleId !== "judge") return;
    setBusy(consoleId);
    setError(null);
    const ok = await signInAsDemoConsole(consoleId);
    if (!ok) {
      setBusy(null);
      setError(
        ar
          ? "هذه اللوحة غير متاحة على هذا التوزيع."
          : "That console is not available on this deployment.",
      );
      return;
    }
    await onSignedIn({ role: consoleId });
  }

  return (
    <div
      dir={dir}
      className="relative flex min-h-dvh flex-col overflow-hidden"
      style={{ color: "var(--text-hi)" }}
    >
      <ConstellationBg />
      <div
        className="pointer-events-none absolute inset-0"
        style={{ background: "var(--g-veil)" }}
        aria-hidden="true"
      />

      {/* ── brand row ── */}
      <header className="relative z-10 px-4 sm:px-6 lg:px-8 pt-5">
        <div className="mx-auto flex max-w-[1320px] items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <div
              className="flex h-9 w-9 items-center justify-center rounded-full"
              style={{
                background:
                  "radial-gradient(circle at 30% 30%, rgba(22,154,165,0.40), rgba(11,17,28,0.4))",
                border: "1px solid rgba(22,154,165,0.40)",
                boxShadow: "0 0 0 1px rgba(201,162,39,0.15), 0 6px 16px rgba(22,154,165,0.20)",
              }}
            >
              <Compass
                className="h-4 w-4"
                strokeWidth={1.75}
                style={{ color: "var(--brand-400)" }}
              />
            </div>
            <div className="flex flex-col items-start leading-none">
              <span
                className="text-[14px] font-semibold uppercase ast-brass"
                style={{ letterSpacing: "0.22em" }}
              >
                ASTROLABE
              </span>
              <span
                className="mt-0.5 hidden text-[9px] uppercase tracking-[0.18em] sm:block"
                style={{ color: "var(--text-lo)" }}
              >
                {ar ? "رفيق رحلة الموظف" : "Employee journey companion"}
              </span>
            </div>
          </div>

          <button
            type="button"
            onClick={() => setLocale(ar ? "en" : "ar")}
            className="ast-focus inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[11px] font-semibold uppercase tracking-[0.12em]"
            style={{ background: "var(--surface-2)", border: "1px solid var(--border)" }}
            aria-label={ar ? "التبديل إلى الإنجليزية" : "Switch to Arabic"}
          >
            <Languages className="h-3.5 w-3.5" strokeWidth={1.75} />
            {ar ? "EN" : "AR"}
          </button>
        </div>
      </header>

      {/* ── the door ── */}
      <main className="relative z-10 mx-auto flex w-full max-w-[1320px] flex-1 items-center px-4 py-8 sm:px-6 lg:px-8">
        <div className="grid w-full items-center gap-10 lg:grid-cols-[1.05fr_minmax(380px,460px)] lg:gap-14">
          {/* ── instrument + promise ── */}
          <section className="order-1">
            <motion.div
              initial={{ opacity: 0, scale: 0.94 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ duration: 0.9, ease: [0.2, 0.8, 0.2, 1] }}
              className="relative mx-auto h-[280px] w-full max-w-[460px] sm:h-[340px]"
              onMouseMove={onMouseMove}
              onMouseLeave={() => {
                mx.set(0);
                my.set(0);
              }}
            >
              <motion.div
                className="h-full w-full"
                style={{ x: roseX, y: roseY, rotate: roseRotate }}
                transition={{ type: "spring", stiffness: 90, damping: 20 }}
              >
                <CompassRose3D bearing={null} intensity={busy ? 1 : 0.75} />
              </motion.div>
            </motion.div>

            <motion.div
              initial={{ opacity: 0, y: 14 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.6, delay: 0.12, ease: [0.2, 0.8, 0.2, 1] }}
              className="mt-6 text-center lg:text-start"
            >
              <div className="mb-3 flex items-center gap-2 lg:justify-start">
                <Sparkles
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  style={{ color: "var(--accent-500)" }}
                />
                <span
                  className="text-[11px] uppercase tracking-[0.18em]"
                  style={{ color: "var(--accent-500)" }}
                >
                  {ar ? "بوصلة، لا لوحة تحكم" : "An instrument, not a dashboard"}
                </span>
              </div>
              <h1
                className="text-[28px] font-semibold leading-[1.1] tracking-[-0.02em] sm:text-[36px]"
                style={{ maxWidth: "560px" }}
              >
                {ar
                  ? "نعرف تماماً أين تقف في رحلتك."
                  : "We know exactly where you stand on your journey."}
              </h1>
              <p
                className="mt-3 max-w-[520px] text-[14px] leading-relaxed sm:text-[15px]"
                style={{ color: "var(--text-mid)" }}
              >
                {ar
                  ? "خطوة واحدة واضحة، مالكها واضح، والسياسة التي تقف خلفها — مع مصدر لكل إجابة."
                  : "One clear next step, whose turn it is, and the policy behind it — with a source for every answer."}
              </p>
            </motion.div>
          </section>

          {/* ── the card ── */}
          <motion.section
            initial={{ opacity: 0, y: 20 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.6, delay: 0.05, ease: [0.2, 0.8, 0.2, 1] }}
            className="order-2"
          >
            <div
              className="rounded-[18px] p-6 sm:p-7"
              style={{
                background: "var(--surface-glass)",
                border: "1px solid var(--border)",
                boxShadow: "var(--e3)",
                backdropFilter: "blur(18px)",
              }}
            >
              <h2 className="text-[19px] font-semibold">{ar ? "تسجيل الدخول" : "Sign in"}</h2>
              <p className="mt-1 text-[12.5px]" style={{ color: "var(--text-mid)" }}>
                {ar
                  ? "استخدم حساب مؤسستك، أو جرّب البيئة التجريبية."
                  : "Use your organisation account, or explore the demo environment."}
              </p>

              {/* enterprise SSO */}
              <button
                type="button"
                onClick={startSso}
                disabled={!ssoAvailable || busy !== null}
                className="ast-focus mt-5 inline-flex h-11 w-full items-center justify-center gap-2 rounded-[12px] text-[13.5px] font-semibold transition-opacity"
                style={{
                  background: ssoAvailable ? "var(--brand-600)" : "var(--surface-2)",
                  color: ssoAvailable ? "#fff" : "var(--text-lo)",
                  border: `1px solid ${ssoAvailable ? "var(--brand-500)" : "var(--border)"}`,
                  opacity: busy !== null ? 0.6 : 1,
                  cursor: ssoAvailable ? "pointer" : "not-allowed",
                }}
              >
                {busy === "sso" ? (
                  <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
                ) : (
                  <Lock className="h-4 w-4" strokeWidth={1.75} />
                )}
                {ar ? "المتابعة عبر تسجيل الدخول الموحد" : "Continue with single sign-on"}
              </button>
              {!ssoAvailable && (
                <p className="mt-2 text-[11px]" style={{ color: "var(--text-lo)" }}>
                  {entry?.sso?.enabled
                    ? ar
                      ? "تسجيل الدخول الموحد مُهيّأ، لكن هذا التوزيع لم ينشر عنوان بدء الجلسة."
                      : "Single sign-on is configured, but this deployment has not published a session start URL."
                    : ar
                      ? "تسجيل الدخول الموحد غير مُهيّأ على هذا التوزيع."
                      : "Enterprise single sign-on is not configured on this deployment."}
                </p>
              )}

              {entry?.demoMode ? (
                <>
                  <div className="my-5 flex items-center gap-3">
                    <span className="h-px flex-1" style={{ background: "var(--border-soft)" }} />
                    <span
                      className="text-[10px] uppercase tracking-[0.18em]"
                      style={{ color: "var(--text-lo)" }}
                    >
                      {ar ? "أو" : "or"}
                    </span>
                    <span className="h-px flex-1" style={{ background: "var(--border-soft)" }} />
                  </div>

                  <div
                    className="rounded-[14px] p-4"
                    style={{
                      background: "var(--surface-1)",
                      border: "1px solid var(--border-soft)",
                    }}
                  >
                    <div className="mb-3 flex items-center justify-between gap-2">
                      <span
                        className="text-[10.5px] font-semibold uppercase tracking-[0.16em]"
                        style={{ color: "var(--text-mid)" }}
                      >
                        {ar ? "البيئة التجريبية" : "Demo environment"}
                      </span>
                      <span
                        className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[9.5px] uppercase tracking-[0.12em]"
                        style={{
                          background: "rgba(201,162,39,0.10)",
                          border: "1px solid rgba(201,162,39,0.30)",
                          color: "var(--accent-500)",
                        }}
                      >
                        {ar ? "بيانات تركيبية" : "Synthetic data"}
                      </span>
                    </div>

                    <label htmlFor="demo-persona" className="sr-only">
                      {ar ? "اختر شخصاً" : "Choose a person"}
                    </label>
                    <select
                      id="demo-persona"
                      value={personaId}
                      onChange={(e) => setPersonaId(e.target.value)}
                      disabled={busy !== null}
                      className="ast-focus h-11 w-full rounded-[10px] px-3 text-[13px]"
                      style={{
                        background: "var(--surface-2)",
                        border: "1px solid var(--border)",
                        color: "var(--text-hi)",
                      }}
                    >
                      {(entry?.personas ?? []).map((p) => (
                        <option key={p.id} value={p.id}>
                          {ar ? p.nameAr : p.name} — {ar ? p.journeyAr : p.journey} · {p.location}
                        </option>
                      ))}
                    </select>

                    <button
                      type="button"
                      onClick={enterAsPersona}
                      disabled={busy !== null || !personaId}
                      className="ast-focus mt-3 inline-flex h-11 w-full items-center justify-center gap-2 rounded-[10px] text-[13.5px] font-semibold"
                      style={{
                        background: "var(--accent-500)",
                        color: "var(--surface-0)",
                        opacity: busy !== null || !personaId ? 0.6 : 1,
                        cursor: busy !== null || !personaId ? "not-allowed" : "pointer",
                      }}
                    >
                      {busy === "employee" ? (
                        <Loader2 className="h-4 w-4 animate-spin" strokeWidth={1.75} />
                      ) : (
                        <Compass className="h-4 w-4" strokeWidth={1.75} />
                      )}
                      {ar ? "ادخل الرحلة" : "Enter the journey"}
                    </button>

                    {/* the other consoles */}
                    <div className="mt-4">
                      <p
                        className="mb-2 text-[10px] uppercase tracking-[0.16em]"
                        style={{ color: "var(--text-lo)" }}
                      >
                        {ar ? "أو افتح لوحة أخرى" : "or open another console"}
                      </p>
                      <div className="flex flex-wrap gap-1.5">
                        {(entry?.consoles ?? []).map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => enterConsole(c.id)}
                            disabled={busy !== null}
                            className="ast-focus inline-flex h-8 items-center rounded-full px-3 text-[11.5px] font-medium transition-colors"
                            style={{
                              background: "var(--surface-2)",
                              border: "1px solid var(--border)",
                              color: "var(--text-mid)",
                              opacity: busy !== null ? 0.6 : 1,
                            }}
                          >
                            {busy === c.id ? (
                              <Loader2 className="mr-1.5 h-3 w-3 animate-spin" strokeWidth={1.75} />
                            ) : null}
                            {ar ? c.labelAr : c.label}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>
                </>
              ) : (
                <div
                  className="mt-5 flex items-start gap-2 rounded-[12px] p-3.5"
                  style={{
                    background: "var(--surface-1)",
                    border: "1px solid var(--border-soft)",
                    color: "var(--text-mid)",
                  }}
                >
                  <ShieldCheck
                    className="mt-0.5 h-4 w-4 shrink-0"
                    strokeWidth={1.75}
                    style={{ color: "var(--brand-400)" }}
                  />
                  <p className="text-[12px] leading-relaxed">
                    {ar
                      ? "البيئة التجريبية معطّلة على هذا التوزيع. سجّل الدخول بحساب مؤسستك."
                      : "The demo environment is disabled on this deployment. Sign in with your organisation account."}
                  </p>
                </div>
              )}

              {/* error */}
              {error && (
                <div
                  role="alert"
                  className="mt-4 flex items-start gap-2 rounded-[12px] p-3"
                  style={{
                    background: "rgba(220,38,38,0.08)",
                    border: "1px solid rgba(220,38,38,0.35)",
                    color: "var(--status-friction)",
                  }}
                >
                  <TriangleAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                  <span className="text-[12px]">{error}</span>
                </div>
              )}

              {/* the quiet part */}
              <p
                className="mt-5 flex items-start gap-2 text-[11px] leading-relaxed"
                style={{ color: "var(--text-lo)" }}
              >
                <ShieldCheck className="mt-0.5 h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                {ar
                  ? "كل جلسة مسجّلة في سجل تدقيق. بيانات الرحلة لا تُستخدم في تقييم الأداء."
                  : "Every session is recorded in the audit log. Journey data is never used for performance review."}
              </p>
            </div>

            {!loaded && (
              <p className="mt-3 text-center text-[11px]" style={{ color: "var(--text-lo)" }}>
                {ar ? "جارٍ التحقق من طرق الدخول…" : "Checking the ways in…"}
              </p>
            )}
            {selected && loaded && (
              <p className="mt-3 text-center text-[11px]" style={{ color: "var(--text-lo)" }}>
                {ar
                  ? `سيتم فتح جلسة تجريبية باسم ${selected.nameAr}.`
                  : `You will enter a synthetic session as ${selected.name}.`}
              </p>
            )}
          </motion.section>
        </div>
      </main>

      <footer
        className="relative z-10 px-4 pb-6 pt-2 text-center text-[10.5px]"
        style={{ color: "var(--text-lo)" }}
      >
        {ar
          ? "ASTROLABE — عرض توضيحي مبني على بيانات تركيبية بالكامل."
          : "ASTROLABE — a demonstration built entirely on synthetic data."}
      </footer>
    </div>
  );
}
