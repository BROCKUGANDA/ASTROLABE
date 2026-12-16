"use client";

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  motion,
  AnimatePresence,
  useMotionValue,
  useScroll,
  useTransform,
  type MotionValue,
} from "framer-motion";
import {
  Compass,
  Map,
  MessageSquare,
  Inbox,
  User,
  Users,
  ClipboardList,
  Microscope,
  Search,
  Command,
  ShieldCheck,
  Languages,
  Monitor,
  Sparkles,
  X,
  ArrowRight,
  Server,
  HelpCircle,
  UserCircle,
  MoreHorizontal,
  LogOut,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import {
  ensureSession,
  fetchEntryConfig,
  fetchSession,
  invalidateSession,
  type ConsoleRole,
} from "@/lib/session-client";
import { DEMO_PERSONAS } from "@/lib/data/personas";
import { TodayScreen } from "@/components/astrolabe/today-screen";
import { JourneyScreen } from "@/components/astrolabe/journey-screen";
import { AskScreen } from "@/components/astrolabe/ask-screen";
import { RequestsScreen } from "@/components/astrolabe/requests-screen";
import { MeScreen } from "@/components/astrolabe/me-screen";
import { HelpScreen } from "@/components/astrolabe/help-screen";
import { ProfileScreen } from "@/components/astrolabe/profile-screen";
import { HrbpScreen } from "@/components/astrolabe/hrbp-screen";
import { ManagerScreen } from "@/components/astrolabe/manager-screen";
import { JudgeScreen } from "@/components/astrolabe/judge-screen";
import { AdminScreen } from "@/components/astrolabe/admin-screen";
import { IntegrationControlCentre } from "@/components/astrolabe/integration-control-centre";
import { ServiceOwnerScreen } from "@/components/astrolabe/service-owner-screen";
import { QuickActionOrb } from "@/components/astrolabe/quick-action-orb";
import { Astrolabe3D } from "@/components/three/astrolabe";
import { SignInScreen } from "@/components/astrolabe/sign-in-screen";
import { NotificationsBell } from "@/components/astrolabe/notifications-bell";
import { ConstellationBg } from "@/components/astrolabe/constellation-bg";
import { PolicySearchModal } from "@/components/astrolabe/policy-search";
import { GlobalSearchModal } from "@/components/astrolabe/global-search";
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetDescription,
} from "@/components/ui/sheet";

type View = "today" | "journey" | "ask" | "requests" | "me" | "help" | "profile";
type Role = "employee" | "hrbp" | "manager" | "judge" | "admin" | "service_owner";

const EMPLOYEE_TABS: {
  id: View;
  label: string;
  labelAr: string;
  Icon: typeof Compass;
  hint: string;
}[] = [
  { id: "today", label: "Today", labelAr: "اليوم", Icon: Compass, hint: "What now?" },
  { id: "journey", label: "Journey", labelAr: "الرحلة", Icon: Map, hint: "Full map & history" },
  { id: "ask", label: "Ask", labelAr: "اسأل", Icon: MessageSquare, hint: "Cited policy answers" },
  { id: "requests", label: "Requests", labelAr: "الطلبات", Icon: Inbox, hint: "Status & intake" },
  { id: "profile", label: "My profile", labelAr: "ملفي", Icon: UserCircle, hint: "Your details" },
  { id: "me", label: "Privacy", labelAr: "الخصوصية", Icon: User, hint: "Consent, data & trust" },
  { id: "help", label: "Help", labelAr: "مساعدة", Icon: HelpCircle, hint: "Guides & support" },
];

// The phone bottom bar carries the five destinations an employee touches daily;
// Profile and Help live one tap away in the "More" sheet.
const MOBILE_TABS = EMPLOYEE_TABS.filter((t) => t.id !== "profile" && t.id !== "help");

const ROLES: { id: Role; label: string; labelAr: string; Icon: typeof Compass; accent: string }[] =
  [
    { id: "employee", label: "Employee", labelAr: "موظف", Icon: User, accent: "var(--brand-500)" },
    {
      id: "hrbp",
      label: "HRBP",
      labelAr: "شريك الموارد",
      Icon: Users,
      accent: "var(--status-watch)",
    },
    {
      id: "manager",
      label: "Manager",
      labelAr: "مدير",
      Icon: ClipboardList,
      accent: "var(--accent-500)",
    },
    { id: "judge", label: "Judge", labelAr: "قاضٍ", Icon: Microscope, accent: "#8B5CF6" },
    { id: "admin", label: "Admin", labelAr: "إدارة", Icon: Server, accent: "var(--brand-400)" },
    {
      id: "service_owner",
      label: "Service owner",
      labelAr: "مالك الخدمة",
      Icon: Inbox,
      accent: "var(--brand-500)",
    },
  ];

// The synthetic people the demo can be entered as. The list lives in
// @/lib/data/personas so the sign-in screen and the scenario picker can never
// drift apart.

export default function Home() {
  const view = useAppStore((s) => s.view);
  const setView = useAppStore((s) => s.setView);
  const role = useAppStore((s) => s.role);
  const setRole = useAppStore((s) => s.setRole);
  const locale = useAppStore((s) => s.locale);
  const setLocale = useAppStore((s) => s.setLocale);
  const employeeId = useAppStore((s) => s.currentEmployeeId);
  const setEmployee = useAppStore((s) => s.setEmployee);
  const projectorMode = useAppStore((s) => s.projectorMode);
  const toggleProjector = useAppStore((s) => s.toggleProjector);
  const commandPaletteOpen = useAppStore((s) => s.commandPaletteOpen);
  const setCommandPalette = useAppStore((s) => s.setCommandPalette);
  const degradedLevel = useAppStore((s) => s.degradedLevel);
  const setActiveSession = useAppStore((s) => s.setSession);
  const sessionStatus = useAppStore((s) => s.sessionStatus);
  const activeSession = useAppStore((s) => s.session);
  const markSessionExpired = useAppStore((s) => s.markSessionExpired);
  const signOutAction = useAppStore((s) => s.signOut);
  const adminView = useAppStore((s) => s.adminView);
  const setAdminView = useAppStore((s) => s.setAdminView);
  const setHrbpView = useAppStore((s) => s.setHrbpView);
  const setManagerView = useAppStore((s) => s.setManagerView);
  const setJudgeView = useAppStore((s) => s.setJudgeView);

  /** Sign out from anywhere in the shell — the sheet, the profile, the door. */
  const signOutNow = useCallback(async () => {
    await signOutAction("all");
    window.location.reload();
  }, [signOutAction]);

  const dir = locale === "ar" ? "rtl" : "ltr";
  const [scrolled, setScrolled] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const headerRef = useRef<HTMLElement | null>(null);

  // What this deployment offers at the door: the sign-in methods, the
  // consoles, and whether this browser already holds a session.
  const [entryConfig, setEntryConfig] =
    useState<Awaited<ReturnType<typeof fetchEntryConfig>>>(null);

  // Which consoles this deployment offers. A deployment that has turned the
  // demo off shows no role picker at all: the identity provider decides who
  // you are, and the picker would be a lie.
  const visibleRoles = useMemo(() => {
    const offered = entryConfig?.roles;
    if (!offered) return ROLES;
    return ROLES.filter((r) => offered.includes(r.id));
  }, [entryConfig]);
  const showDemoPickers = visibleRoles.length > 0;

  // Who the footer says you are. The console knows the role and the synthetic
  // person; the footer shows the human name where there is one.
  const signedInLabel = useMemo(() => {
    if (role === "employee") {
      const persona = DEMO_PERSONAS.find((p) => p.id === employeeId);
      return persona ? (locale === "ar" ? persona.nameAr : persona.name) : employeeId;
    }
    const console = ROLES.find((r) => r.id === role);
    return console ? (locale === "ar" ? console.labelAr : console.label) : role;
  }, [role, employeeId, locale]);

  // Publish the header's real height as --app-header-h. It differs per
  // breakpoint (56px brand row on phones, tab strip on tablet/desktop) and
  // grows with the degraded-mode banner, so a hardcoded token left the
  // Journey rails pinned a few pixels under it. Observing the element keeps
  // every sticky offset exact at any width, zoom or banner state.
  useEffect(() => {
    const el = headerRef.current;
    if (!el) return;
    const apply = () => {
      const h = Math.round(el.getBoundingClientRect().height);
      if (h > 0) document.documentElement.style.setProperty("--app-header-h", `${h}px`);
    };
    apply();
    const ro = new ResizeObserver(apply);
    ro.observe(el);
    window.addEventListener("orientationchange", apply);
    return () => {
      ro.disconnect();
      window.removeEventListener("orientationchange", apply);
    };
  }, []);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 60);
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Ask the server for a session for the console being shown. Every API call is
  // authorised from that signed session, not from this client's idea of a role.
  // The screens must not fetch before it exists: they used to, and a 401 left
  // them spinning behind a loading state with nothing on screen to explain it.
  const [session, setSession] = useState<{ key: string; state: "pending" | "ready" | "failed" }>({
    key: "",
    state: "pending",
  });

  // ── the door ──
  // A browser that already holds a live session walks straight in; one that
  // does not gets the sign-in screen. The console is never entered by
  // assumption, which is what makes the platform safe to publish: no session,
  // no data.
  const [gate, setGate] = useState<"checking" | "signed-out" | "signed-in">("checking");

  useEffect(() => {
    let cancelled = false;
    void fetchEntryConfig().then((cfg) => {
      if (cancelled) return;
      setEntryConfig(cfg);
      const held = cfg?.session;
      if (!held) {
        setActiveSession(null);
        setGate("signed-out");
        return;
      }
      // Adopt the identity the server already holds rather than the one this
      // browser remembered.
      const serverRole = (held.role as ConsoleRole) ?? "employee";
      if (serverRole !== role) setRole(serverRole);
      if (serverRole === "employee" && held.id && held.id !== employeeId) {
        setEmployee(held.id);
      }
      setActiveSession(held);
      setGate("signed-in");
    });
    return () => {
      cancelled = true;
    };
    // Runs once: the gate opens or it does not. Re-running on a role change
    // would re-adopt the server identity mid-navigation, which is exactly
    // what this effect must not do.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const handleSignedIn = useCallback(
    async (result: { role: string; employeeId?: string }) => {
      const nextRole = (result.role as ConsoleRole) ?? "employee";
      if (nextRole !== role) setRole(nextRole);
      if (result.employeeId && result.employeeId !== employeeId) {
        setEmployee(result.employeeId);
      }
      const key = `${nextRole}:${result.employeeId ?? employeeId}`;
      // Adopt the server's own view of the session before opening the door.
      // The console opens on the identity the server issued, not on the
      // browser's optimism: if the server will not say who this is, the
      // browser stays outside with a retry, never on a blank screen.
      const info = await fetchSession();
      if (!info) {
        setSession({ key, state: "failed" });
        return;
      }
      setSession({ key, state: "ready" });
      setActiveSession({
        id: info.id,
        role: info.role,
        name: info.name,
        scope: info.scope,
        expiresAt: info.expiresAt,
        reauthAt: info.reauthAt,
      });
      setGate("signed-in");
    },
    [role, employeeId, setRole, setEmployee, setActiveSession],
  ); // ── the session clock ──
  // When the server's session expires, the console closes itself and returns
  // to the door rather than sitting on data it can no longer fetch. The
  // timeout is armed against the server's own expiry, not a guess.
  useEffect(() => {
    if (!activeSession) return;
    const remaining = new Date(activeSession.expiresAt).getTime() - Date.now();
    if (remaining <= 0) {
      markSessionExpired();
      return;
    }
    const timer = window.setTimeout(() => markSessionExpired(), Math.min(remaining, 2_147_483_647));
    return () => window.clearTimeout(timer);
  }, [activeSession, markSessionExpired]);

  // A signed-out or expired session is the door, whatever the gate thought.
  // "unknown" is the only state that leaves the gate's own answer alone: it
  // is what the page starts in, before the server has said anything.
  const effectiveGate =
    sessionStatus === "unknown" ? gate : sessionStatus === "active" ? gate : "signed-out";

  useEffect(() => {
    if (effectiveGate !== "signed-in") return;
    const key = `${role}:${employeeId}`;
    let cancelled = false;
    void ensureSession(role as ConsoleRole, employeeId).then((ok) => {
      if (!cancelled) setSession({ key, state: ok ? "ready" : "failed" });
    });
    return () => {
      cancelled = true;
    };
  }, [role, employeeId, effectiveGate]);
  // Derived, so a role change reads as "pending" without a second render pass.
  const sessionState = session.key === `${role}:${employeeId}` ? session.state : "pending";

  // ⌘K command palette
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setCommandPalette(!commandPaletteOpen);
      }
      if (e.key === "Escape") setCommandPalette(false);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [commandPaletteOpen, setCommandPalette]);

  const showHero = role === "employee" && view === "today" && !scrolled;

  // Deep links: ?view=&role=&locale= let the PWA shortcuts, bookmarks and
  // support articles land on a screen instead of always on Today. Only
  // known values are honoured; anything else is ignored, never guessed.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const v = params.get("view");
    const r = params.get("role");
    const l = params.get("locale");
    if (
      v &&
      (["today", "journey", "ask", "requests", "me", "help", "profile"] as string[]).includes(v)
    ) {
      setView(v as View);
    }
    if (r && ROLES.some((x) => x.id === r)) setRole(r as Role);
    if (l === "en" || l === "ar") setLocale(l);
    // Runs once on mount: the URL is the starting position, not a binding.
    // The setters are stable store actions, listed to keep the rule honest.
  }, [setRole, setView, setLocale]);

  // The document says which language it is in; screen readers and the
  // browser's own translation prompts read this, not the visible copy.
  useEffect(() => {
    document.documentElement.lang = locale === "ar" ? "ar-AE" : "en-AE";
  }, [locale]);

  // Keep the address bar in step with the workspace, so a copied URL
  // reopens what the sender was looking at.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    params.set("view", view);
    params.set("role", role);
    params.set("locale", locale);
    window.history.replaceState(null, "", `${window.location.pathname}?${params.toString()}`);
  }, [view, role, locale]);

  // ── before the door ──
  // The gate is checked once on load. Until the server has answered, the
  // page shows the instrument and nothing else — no console chrome that
  // would flash for a browser that is already signed in.
  if (effectiveGate === "checking") {
    return (
      <div
        className="flex min-h-dvh flex-col items-center justify-center gap-4"
        style={{ color: "var(--text-hi)" }}
      >
        <ConstellationBg />
        <div
          className="flex h-12 w-12 items-center justify-center rounded-full"
          style={{
            background:
              "radial-gradient(circle at 30% 30%, rgba(22,154,165,0.40), rgba(11,17,28,0.4))",
            border: "1px solid rgba(22,154,165,0.40)",
          }}
        >
          <Compass
            className="h-5 w-5 animate-spin"
            strokeWidth={1.75}
            style={{ color: "var(--brand-400)" }}
          />
        </div>
        <span
          className="text-[10px] uppercase tracking-[0.2em]"
          style={{ color: "var(--text-lo)" }}
        >
          ASTROLABE
        </span>
      </div>
    );
  }

  if (effectiveGate === "signed-out") {
    return <SignInScreen config={entryConfig} onSignedIn={handleSignedIn} />;
  }

  return (
    <div
      dir={dir}
      className={`flex min-h-dvh flex-col ${projectorMode ? "projector" : ""} ${
        role === "employee" ? "pb-[var(--bottom-nav-h)] md:pb-0" : ""
      }`}
      style={{ color: "var(--text-hi)" }}
    >
      {/* ========== CONSTELLATION BACKGROUND (fixed, behind everything) ========== */}
      <ConstellationBg />

      {/* ========== HEADER ========== */}
      <header
        ref={headerRef}
        className="ast-safe-top sticky top-0 z-40 backdrop-blur-xl transition-all"
        style={{
          background: scrolled ? "rgba(11,17,28,0.94)" : "rgba(11,17,28,0.70)",
          borderBottom: `1px solid ${scrolled ? "var(--border)" : "transparent"}`,
        }}
      >
        {/* UAE flag accent stripe — 2px at the very top */}
        <div className="ast-uae-stripe h-[2px] w-full" aria-hidden="true" />

        {/* Row 1: Brand + Tools (h-14 on phones, h-16 on tablet/desktop) */}
        <div className="max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 h-14 md:h-16 flex items-center gap-3 md:gap-4">
          {/* Brand */}
          <button
            onClick={() => {
              // Home means THIS workspace's home. It used to demote every
              // console to the employee Today screen, which read as a silent
              // role switch.
              if (role === "employee") return setView("today");
              if (role === "hrbp") return setHrbpView("queue");
              if (role === "manager") return setManagerView("cohort");
              if (role === "judge") return setJudgeView("scenarios");
              if (role === "admin") return setAdminView("operations");
              // service_owner lands on its queue by default.
            }}
            className="ast-focus flex items-center gap-2 sm:gap-3 group shrink-0"
            aria-label="ASTROLABE home"
          >
            <div
              className="relative flex items-center justify-center w-9 h-9 md:w-10 md:h-10 rounded-full transition-transform group-hover:rotate-12"
              style={{
                background:
                  "radial-gradient(circle at 30% 30%, rgba(22,154,165,0.40), rgba(11,17,28,0.4))",
                border: "1px solid rgba(22,154,165,0.40)",
                boxShadow: "0 0 0 1px rgba(201,162,39,0.15), 0 6px 16px rgba(22,154,165,0.20)",
              }}
            >
              <Compass
                className="w-4 h-4"
                strokeWidth={1.75}
                style={{ color: "var(--brand-400)" }}
              />
              <span
                className="absolute -top-0.5 -right-0.5 w-2 h-2 rounded-full"
                style={{
                  background: "var(--accent-500)",
                  boxShadow: "0 0 6px rgba(201,162,39,0.6)",
                }}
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
                className="text-[9px] uppercase tracking-[0.18em] hidden sm:block mt-0.5"
                style={{ color: "var(--text-lo)" }}
              >
                {locale === "ar" ? "بوصلتك في الرحلة" : "Emirates journey companion"}
              </span>
            </div>
          </button>

          <div className="flex-1" />

          {/* Tools cluster — right aligned, generous gap */}
          <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
            {/* Command palette trigger */}
            <button
              onClick={() => setCommandPalette(true)}
              aria-label="Command palette (⌘K)"
              title="⌘K"
              className="ast-focus hidden md:inline-flex items-center gap-2 h-9 px-3 rounded-full text-[11px] tabular"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-lo)",
              }}
            >
              <Search className="w-3.5 h-3.5" strokeWidth={1.75} />
              <span className="hidden lg:inline">Search…</span>
              <kbd
                className="ml-1 px-1.5 py-0.5 rounded text-[9px] font-mono"
                style={{ background: "var(--surface-3)", color: "var(--text-mid)" }}
              >
                ⌘K
              </kbd>
            </button>

            {/* Notifications bell. The inbox is employee-scoped; under a
                staff console it would show someone else's messages, so it is
                only rendered for the employee workspace until a console has
                its own scoped inbox. */}
            {role === "employee" && <NotificationsBell />}

            {/* Sign out is available from every workspace on desktop; the
                phone sheet keeps its own copy below. */}
            <button
              onClick={() => void signOutNow()}
              aria-label={locale === "ar" ? "تسجيل الخروج" : "Sign out"}
              title={locale === "ar" ? "تسجيل الخروج" : "Sign out"}
              className="ast-focus hidden md:inline-flex items-center justify-center w-9 h-9 rounded-full"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-mid)",
              }}
            >
              <LogOut className="w-4 h-4" strokeWidth={1.75} />
            </button>

            {/* Admin workspace switch — the operations workspace and the
                integration control centre are two views of the same console,
                so the shell offers the choice rather than burying one of
                them inside the other. */}
            {role === "admin" && (
              <div
                className="ast-focus inline-flex h-9 items-center gap-1 rounded-full p-1"
                style={{ background: "var(--surface-2)", border: "1px solid var(--border)" }}
                role="group"
                aria-label={locale === "ar" ? "مساحة الإدارة" : "Admin workspace"}
              >
                {(
                  [
                    { id: "operations", label: "Ops", labelAr: "العمليات" },
                    { id: "integrations", label: "Integrations", labelAr: "التكامل" },
                  ] as const
                ).map((option) => {
                  const active = adminView === option.id;
                  return (
                    <button
                      key={option.id}
                      type="button"
                      onClick={() => setAdminView(option.id)}
                      aria-pressed={active}
                      className="ast-focus inline-flex h-7 items-center rounded-full px-3 text-[11px] font-medium whitespace-nowrap"
                      style={{
                        background: active ? "var(--brand-500)" : "transparent",
                        color: active ? "var(--surface-0)" : "var(--text-mid)",
                      }}
                    >
                      {locale === "ar" ? option.labelAr : option.label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Projector toggle */}
            <button
              onClick={toggleProjector}
              aria-pressed={projectorMode}
              aria-label="Projector mode"
              title="Projector mode"
              className="ast-focus hidden md:inline-flex items-center justify-center h-9 w-9 rounded-full transition-colors"
              style={{
                background: projectorMode ? "var(--accent-500)" : "var(--surface-2)",
                color: projectorMode ? "var(--surface-0)" : "var(--text-mid)",
                border: `1px solid ${projectorMode ? "var(--accent-500)" : "var(--border)"}`,
              }}
            >
              <Monitor className="w-4 h-4" strokeWidth={1.75} />
            </button>

            {/* Locale toggle */}
            <button
              onClick={() => setLocale(locale === "en" ? "ar" : "en")}
              className="ast-focus inline-flex items-center gap-1.5 h-9 px-3 rounded-full text-[11px] font-semibold uppercase tracking-[0.12em]"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-hi)",
              }}
              aria-label="Toggle language"
            >
              <Languages className="w-3.5 h-3.5" strokeWidth={1.75} />
              {locale === "en" ? "AR" : "EN"}
            </button>
          </div>
        </div>

        {/* Row 2: View tabs (employee) OR Role switcher (other roles) */}
        <div className="hidden md:block max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 pb-3">
          {role === "employee" ? (
            <nav
              className="ast-scroll-x flex items-center gap-1 p-1.5 rounded-full overflow-x-auto"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                width: "fit-content",
                maxWidth: "100%",
              }}
              aria-label="View switcher"
            >
              {EMPLOYEE_TABS.map((t) => {
                const Icon = t.Icon;
                const isActive = view === t.id;
                return (
                  <button
                    key={t.id}
                    onClick={() => setView(t.id)}
                    aria-pressed={isActive}
                    aria-label={locale === "ar" ? t.labelAr : t.label}
                    title={t.hint}
                    className="ast-focus relative inline-flex items-center gap-2 h-9 px-4 rounded-full text-[13px] font-medium transition-colors whitespace-nowrap"
                    style={{
                      color: isActive ? "var(--surface-0)" : "var(--text-mid)",
                    }}
                  >
                    {isActive && (
                      <motion.span
                        layoutId="active-tab-pill"
                        className="absolute inset-0 rounded-full"
                        style={{ background: "var(--brand-500)" }}
                        transition={{ type: "spring", stiffness: 380, damping: 30 }}
                      />
                    )}
                    <Icon className="w-4 h-4 relative z-10" strokeWidth={1.75} />
                    <span className="relative z-10">{locale === "ar" ? t.labelAr : t.label}</span>
                  </button>
                );
              })}
            </nav>
          ) : null}
        </div>

        {/* Row 3: Role switcher + scenario picker (tablet and up) */}
        {showDemoPickers && (
          <div className="hidden md:block border-t" style={{ borderColor: "var(--border-soft)" }}>
            <div className="ast-scroll-x max-w-[1320px] mx-auto px-4 sm:px-6 lg:px-8 py-2 flex items-center gap-2 overflow-x-auto">
              <span
                className="text-[10px] uppercase tracking-[0.14em] mr-1 whitespace-nowrap shrink-0"
                style={{ color: "var(--text-lo)" }}
              >
                {locale === "ar" ? "الوضع" : "Role"}
              </span>
              {visibleRoles.map((r) => {
                const Icon = r.Icon;
                const isActive = role === r.id;
                return (
                  <button
                    key={r.id}
                    onClick={() => setRole(r.id)}
                    aria-pressed={isActive}
                    className="ast-focus inline-flex items-center gap-2 h-8 px-3.5 rounded-full text-[12px] font-medium whitespace-nowrap transition-all"
                    style={{
                      background: isActive ? r.accent : "transparent",
                      color: isActive ? "var(--surface-0)" : "var(--text-mid)",
                      border: `1px solid ${isActive ? r.accent : "var(--border)"}`,
                    }}
                  >
                    <Icon className="w-3.5 h-3.5" strokeWidth={1.75} />
                    {locale === "ar" ? r.labelAr : r.label}
                  </button>
                );
              })}

              {/* Employee picker for judge/preview */}
              {(role === "employee" || role === "judge") && (
                <div className="ml-auto flex items-center gap-2 shrink-0">
                  <span
                    className="text-[10px] uppercase tracking-[0.14em] hidden sm:inline"
                    style={{ color: "var(--text-lo)" }}
                  >
                    {locale === "ar" ? "السيناريو" : "Scenario"}
                  </span>
                  <select
                    value={employeeId}
                    onChange={(e) => setEmployee(e.target.value)}
                    aria-label="Employee scenario"
                    className="ast-focus h-8 px-3 rounded-full text-[11px] tabular"
                    style={{
                      background: "var(--surface-2)",
                      border: "1px solid var(--border)",
                      color: "var(--text-hi)",
                    }}
                  >
                    {DEMO_PERSONAS.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.id} · {e.name} ({e.journey})
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </div>
          </div>
        )}

        {/* Row 3 (phones): the pill rows above are desktop-only. Seven tabs plus
            six roles would pin roughly 180px of chrome to the top of a 667px
            screen, so phones get one compact bar and a bottom tab bar. Both
            pickers stay native selects — the whole demo set remains reachable. */}
        {showDemoPickers && (
          <div className="md:hidden border-t" style={{ borderColor: "var(--border-soft)" }}>
            <div className="px-4 h-12 flex items-center gap-2">
              <label htmlFor="mobile-role" className="sr-only">
                {locale === "ar" ? "الوضع" : "Console role"}
              </label>
              <select
                id="mobile-role"
                value={role}
                onChange={(e) => setRole(e.target.value as Role)}
                className="ast-focus h-9 min-w-0 flex-1 rounded-full px-3"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  color: "var(--text-hi)",
                }}
              >
                {visibleRoles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {locale === "ar" ? r.labelAr : r.label}
                  </option>
                ))}
              </select>
              {(role === "employee" || role === "judge") && (
                <>
                  <label htmlFor="mobile-scenario" className="sr-only">
                    {locale === "ar" ? "السيناريو" : "Employee scenario"}
                  </label>
                  <select
                    id="mobile-scenario"
                    value={employeeId}
                    onChange={(e) => setEmployee(e.target.value)}
                    className="ast-focus h-9 min-w-0 flex-1 rounded-full px-3 tabular"
                    style={{
                      background: "var(--surface-2)",
                      border: "1px solid var(--border)",
                      color: "var(--text-hi)",
                    }}
                  >
                    {DEMO_PERSONAS.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name}
                      </option>
                    ))}
                  </select>
                </>
              )}
            </div>
          </div>
        )}

        {/* Degraded banner. The L1–L4 levels are set by the Judge console's
            scenario controls; this build has no client-side enforcement that
            would make the promises below true elsewhere, so an employee never
            sees them. Judge mode shows them as labelled demonstration. */}
        {role === "judge" && degradedLevel !== "L0" && (
          <div
            className="px-4 sm:px-6 lg:px-8 py-2 text-[11px] flex items-center gap-2"
            style={{
              background: "rgba(217,119,6,0.10)",
              borderBottom: "1px solid rgba(217,119,6,0.30)",
              color: "var(--status-watch)",
            }}
          >
            <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.75} />
            <span>
              {degradedLevel === "L1" &&
                (locale === "ar"
                  ? "نقتبس السياسة مباشرة الآن"
                  : "Quoting policy directly right now")}
              {degradedLevel === "L2" &&
                (locale === "ar"
                  ? "بحث السياسة غير متاح — سأحيلك للمالك المناسب"
                  : "Policy search unavailable — handing you to the right owner")}
              {degradedLevel === "L3" &&
                (locale === "ar"
                  ? "طلبك في قائمة الانتظار، لم يُفقد"
                  : "Your request is queued, not lost")}
              {degradedLevel === "L4" &&
                (locale === "ar"
                  ? "وضع القراءة فقط — إليك من تتواصل معه"
                  : "Read-only mode — here is who to contact")}
            </span>
          </div>
        )}
      </header>

      {/* ========== 3D ASTROLABE HERO (Today only, when not scrolled) ========== */}
      <AnimatePresence>{showHero && <HeroParallax key="hero" />}</AnimatePresence>

      {/* ========== MAIN ========== */}
      <main className="flex-1 max-w-[1280px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8">
        {/* The door's own states are role-independent: a privileged console
            that cannot start a session must see the same honest pending /
            failed screen an employee does, never a blank main. */}
        {sessionState === "pending" && (
          <div className="rounded-[14px] border p-6" style={{ borderColor: "var(--border)" }}>
            <div className="flex items-center gap-3">
              <Compass className="h-4 w-4 animate-spin" style={{ color: "var(--brand-500)" }} />
              <span className="text-sm">
                {role === "employee"
                  ? locale === "ar"
                    ? `جارٍ تسجيل دخولك باسم ${employeeId}…`
                    : `Signing you in as ${employeeId}…`
                  : locale === "ar"
                    ? "جارٍ فتح لوحة التحكم…"
                    : "Opening your console…"}
              </span>
              <button
                type="button"
                onClick={() => {
                  invalidateSession();
                  setActiveSession(null);
                  setGate("signed-out");
                }}
                className="ml-auto rounded-[10px] px-3 py-1.5 text-xs font-semibold"
                style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
              >
                {locale === "ar" ? "إلغاء" : "Cancel"}
              </button>
            </div>
          </div>
        )}
        {sessionState === "failed" && (
          <div
            className="rounded-[14px] border p-6"
            style={{ borderColor: "var(--status-friction)" }}
          >
            <p className="text-sm font-semibold">
              {locale === "ar" ? "تعذّر بدء الجلسة." : "We could not start your session."}
            </p>
            <p className="mt-1 text-sm" style={{ color: "var(--text-mid)" }}>
              {locale === "ar"
                ? "لم يُفقد شيء. لم يقبل الخادم الهوية التي طلبتها هذه اللوحة، فلم تُحمَّل أي بيانات."
                : "Nothing was lost. The server did not accept the identity this console asked for, so no data was loaded."}
            </p>
            <div className="mt-3 flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  invalidateSession();
                  void ensureSession(role as ConsoleRole, employeeId).then((ok) =>
                    setSession({ key: `${role}:${employeeId}`, state: ok ? "ready" : "failed" }),
                  );
                }}
                className="rounded-[10px] px-3 py-2 text-sm font-semibold"
                style={{ background: "var(--brand-600)", color: "#fff" }}
              >
                {locale === "ar" ? "إعادة المحاولة" : "Try again"}
              </button>
              <button
                type="button"
                onClick={() => {
                  invalidateSession();
                  setActiveSession(null);
                  setGate("signed-out");
                }}
                className="rounded-[10px] px-3 py-2 text-sm font-semibold"
                style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
              >
                {locale === "ar" ? "العودة إلى تسجيل الدخول" : "Back to sign-in"}
              </button>
            </div>
          </div>
        )}
        {role === "employee" && (
          <>
            {sessionState === "ready" && view === "today" && <TodayScreen />}
            {sessionState === "ready" && view === "journey" && <JourneyScreen />}
            {sessionState === "ready" && view === "ask" && <AskScreen />}
            {sessionState === "ready" && view === "requests" && <RequestsScreen />}
            {sessionState === "ready" && view === "me" && <MeScreen />}
            {sessionState === "ready" && view === "help" && <HelpScreen />}
            {sessionState === "ready" && view === "profile" && <ProfileScreen />}
          </>
        )}
        {sessionState === "ready" && role === "hrbp" && <HrbpScreen />}
        {sessionState === "ready" && role === "manager" && <ManagerScreen />}
        {sessionState === "ready" && role === "judge" && <JudgeScreen />}
        {sessionState === "ready" && role === "admin" && adminView === "operations" && (
          <AdminScreen />
        )}
        {sessionState === "ready" && role === "admin" && adminView === "integrations" && (
          <IntegrationControlCentre />
        )}
        {sessionState === "ready" && role === "service_owner" && <ServiceOwnerScreen />}
      </main>

      {/* ========== FLOATING QUICK-ACTION ORB (employee only) ========== */}
      {role === "employee" && <QuickActionOrb />}

      {/* ========== MOBILE PRIMARY NAVIGATION (phones) ==========
          Five destinations plus a "More" sheet. The desktop tab strip is
          hidden below md, so the sticky header stays ~100px on a phone and
          the thumb gets the four things an employee checks on the move. */}
      {role === "employee" && (
        <nav
          className="ast-bottomnav fixed inset-x-0 bottom-0 z-40 md:hidden"
          aria-label={locale === "ar" ? "التنقل الرئيسي" : "Primary navigation"}
        >
          <ul className="mx-auto flex max-w-[520px] items-stretch">
            {MOBILE_TABS.map((t) => {
              const Icon = t.Icon;
              const isActive = view === t.id;
              return (
                <li key={t.id} className="min-w-0 flex-1">
                  <button
                    type="button"
                    onClick={() => setView(t.id)}
                    aria-current={isActive ? "page" : undefined}
                    className="ast-focus relative flex min-h-[56px] w-full flex-col items-center justify-center gap-1 px-1 py-1.5"
                    style={{ color: isActive ? "var(--brand-400)" : "var(--text-lo)" }}
                  >
                    {isActive && (
                      <span
                        aria-hidden="true"
                        className="absolute inset-x-0 top-0 mx-auto h-[2px] w-7 rounded-full"
                        style={{
                          background: "var(--accent-500)",
                          boxShadow: "0 0 8px rgba(201,162,39,0.45)",
                        }}
                      />
                    )}
                    <Icon className="h-[18px] w-[18px]" strokeWidth={isActive ? 2 : 1.75} />
                    <span className="w-full truncate text-center text-[10px] font-medium leading-none">
                      {locale === "ar" ? t.labelAr : t.label}
                    </span>
                  </button>
                </li>
              );
            })}
            <li className="min-w-0 flex-1">
              <button
                type="button"
                onClick={() => setMoreOpen(true)}
                aria-expanded={moreOpen}
                aria-haspopup="dialog"
                className="ast-focus relative flex min-h-[56px] w-full flex-col items-center justify-center gap-1 px-1 py-1.5"
                style={{
                  color:
                    view === "profile" || view === "help" || moreOpen
                      ? "var(--brand-400)"
                      : "var(--text-lo)",
                }}
              >
                <MoreHorizontal className="h-[18px] w-[18px]" strokeWidth={1.75} />
                <span className="text-[10px] font-medium leading-none">
                  {locale === "ar" ? "المزيد" : "More"}
                </span>
              </button>
            </li>
          </ul>
        </nav>
      )}

      {/* ========== FOOTER (sticky to bottom) ========== */}
      <footer
        className="mt-auto border-t"
        style={{
          borderColor: "var(--border)",
          background: "var(--surface-1)",
        }}
      >
        <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-5">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 lg:gap-6">
            {/* Brand */}
            <div className="sm:col-span-2 lg:col-span-1">
              <div className="flex items-center gap-2 mb-2">
                <div
                  className="flex items-center justify-center w-6 h-6 rounded-full"
                  style={{ background: "var(--g-veil)", color: "var(--brand-400)" }}
                >
                  <Compass className="w-3 h-3" strokeWidth={1.75} />
                </div>
                <span
                  className="text-[11px] font-semibold uppercase ast-brass"
                  style={{ letterSpacing: "0.2em" }}
                >
                  ASTROLABE
                </span>
              </div>
              <p className="text-[11px] leading-relaxed" style={{ color: "var(--text-lo)" }}>
                {locale === "ar"
                  ? "أداة ملاحة للموظف. المحرك يقرر، النموذج يشرح. كل إجابة تستشهد بمصدرها. غير المتأكد إجابة من الدرجة الأولى."
                  : "An employee-side navigation instrument. The engine decides, the model explains. Every answer cites its source. Unsure is a first-class answer."}
              </p>
            </div>

            {/* How it works — the platform's promises, not its version numbers.
                Build numbers and latency figures belong to an operations
                console; on a public page they are decoration, and decoration
                that ages badly. */}
            <div>
              <h4
                className="text-[10px] uppercase tracking-[0.16em] mb-2"
                style={{ color: "var(--text-lo)" }}
              >
                {locale === "ar" ? "كيف يعمل" : "How it works"}
              </h4>
              <ul className="space-y-1 text-[11px]" style={{ color: "var(--text-mid)" }}>
                <li className="flex items-start gap-1.5">
                  <ShieldCheck
                    className="w-3 h-3 mt-[2px] shrink-0"
                    style={{ color: "var(--brand-400)" }}
                    strokeWidth={1.75}
                  />
                  {locale === "ar"
                    ? "محرك حتمي يقرر، والنموذج يشرح فقط"
                    : "A deterministic engine decides; the model only explains"}
                </li>
                <li className="flex items-start gap-1.5">
                  <ShieldCheck
                    className="w-3 h-3 mt-[2px] shrink-0"
                    style={{ color: "var(--brand-400)" }}
                    strokeWidth={1.75}
                  />
                  {locale === "ar"
                    ? "كل إجابة عن سياسة تستشهد بمصدرها"
                    : "Every policy answer carries its source"}
                </li>
                <li className="flex items-start gap-1.5">
                  <ShieldCheck
                    className="w-3 h-3 mt-[2px] shrink-0"
                    style={{ color: "var(--brand-400)" }}
                    strokeWidth={1.75}
                  />
                  {locale === "ar"
                    ? "التصعيد يُسمّى إنساناً مسؤولاً"
                    : "Escalations name a responsible human"}
                </li>
                <li className="flex items-start gap-1.5">
                  <ShieldCheck
                    className="w-3 h-3 mt-[2px] shrink-0"
                    style={{ color: "var(--brand-400)" }}
                    strokeWidth={1.75}
                  />
                  {locale === "ar"
                    ? "كل جلسة تُسجَّل في سجل تدقيق"
                    : "Every session is written to the audit log"}
                </li>
              </ul>
            </div>

            {/* Privacy + RAI */}
            <div>
              <h4
                className="text-[10px] uppercase tracking-[0.16em] mb-2"
                style={{ color: "var(--text-lo)" }}
              >
                {locale === "ar" ? "الخصوصية" : "Privacy"}
              </h4>
              <ul className="space-y-1 text-[11px]" style={{ color: "var(--text-mid)" }}>
                <li className="flex items-center gap-1.5">
                  <ShieldCheck
                    className="w-3 h-3"
                    style={{ color: "var(--status-steady)" }}
                    strokeWidth={1.75}
                  />
                  {locale === "ar" ? "الموافقة بوابة" : "Consent is a gate"}
                </li>
                <li className="flex items-center gap-1.5">
                  <ShieldCheck
                    className="w-3 h-3"
                    style={{ color: "var(--status-steady)" }}
                    strokeWidth={1.75}
                  />
                  {locale === "ar" ? "ليس للأداء أو التأديب" : "Not for performance use"}
                </li>
                <li className="flex items-center gap-1.5">
                  <ShieldCheck
                    className="w-3 h-3"
                    style={{ color: "var(--status-steady)" }}
                    strokeWidth={1.75}
                  />
                  {locale === "ar" ? "تصعيد بمسؤول اسمي" : "Named-human escalation"}
                </li>
                <li className="flex items-center gap-1.5">
                  <ShieldCheck
                    className="w-3 h-3"
                    style={{ color: "var(--status-steady)" }}
                    strokeWidth={1.75}
                  />
                  {locale === "ar" ? "سجل تدقيق متسلسل" : "Hash-chained audit"}
                </li>
              </ul>
            </div>

            {/* This environment — what the visitor is actually looking at */}
            <div>
              <h4
                className="text-[10px] uppercase tracking-[0.16em] mb-2"
                style={{ color: "var(--text-lo)" }}
              >
                {locale === "ar" ? "هذه البيئة" : "This environment"}
              </h4>
              <div className="space-y-1.5 text-[11px]">
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: "var(--text-mid)" }}>
                    {locale === "ar" ? "البيانات" : "Data"}
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="ast-dot ast-dot-neutral" />
                    <span style={{ color: "var(--text-hi)" }}>
                      {locale === "ar" ? "تركيبية بالكامل" : "Synthetic only"}
                    </span>
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: "var(--text-mid)" }}>
                    {locale === "ar" ? "أنت مسجّل الدخول باسم" : "Signed in as"}
                  </span>
                  <span className="truncate" style={{ color: "var(--text-hi)" }}>
                    {signedInLabel}
                  </span>
                </div>
                <div className="flex items-center justify-between gap-2">
                  <span style={{ color: "var(--text-mid)" }}>
                    {locale === "ar" ? "السجل" : "Audit"}
                  </span>
                  <span style={{ color: "var(--text-hi)" }}>
                    {locale === "ar" ? "مُفعّل" : "Recording"}
                  </span>
                </div>
              </div>
            </div>
          </div>

          <div
            className="mt-5 pt-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 text-[10px] tabular"
            style={{ borderTop: "1px solid var(--border-soft)", color: "var(--text-lo)" }}
          >
            <span>
              © {new Date().getFullYear()} ASTROLABE ·{" "}
              {locale === "ar" ? "بيانات تركيبية فقط" : "Synthetic data only"} ·{" "}
              {locale === "ar" ? "نسخة توضيحية" : "Demonstration build"}
            </span>
            <span className="flex items-center gap-3">
              <span className="inline-flex items-center gap-1">
                <kbd
                  className="px-1 py-0.5 rounded font-mono"
                  style={{
                    background: "var(--surface-2)",
                    border: "1px solid var(--border)",
                    color: "var(--text-mid)",
                  }}
                >
                  ⌘K
                </kbd>
                {locale === "ar" ? "للأوامر" : "for commands"}
              </span>
            </span>
          </div>
        </div>
      </footer>

      {/* ========== COMMAND PALETTE ========== */}
      <AnimatePresence>
        {commandPaletteOpen && (
          <CommandPalette
            onClose={() => setCommandPalette(false)}
            onNavigate={(v) => {
              setView(v);
              setRole("employee");
              setCommandPalette(false);
            }}
            onRole={(r) => {
              setRole(r);
              setCommandPalette(false);
            }}
            onEmployee={(id) => {
              setEmployee(id);
              setCommandPalette(false);
            }}
            onLocale={() => {
              setLocale(locale === "en" ? "ar" : "en");
              setCommandPalette(false);
            }}
            onPolicySearch={() => {
              useAppStore.getState().setPolicySearchOpen(true);
              setCommandPalette(false);
            }}
            onGlobalSearch={() => {
              useAppStore.getState().setGlobalSearchOpen(true);
              setCommandPalette(false);
            }}
            roles={visibleRoles.map((r) => r.id)}
            showScenarios={showDemoPickers}
          />
        )}
      </AnimatePresence>

      {/* ========== GLOBAL POLICY SEARCH MODAL (PRD §18-347) ========== */}
      <PolicySearchModal />

      {/* ========== GLOBAL CROSS-CORPUS SEARCH MODAL (PRD §18-347) ==========
          Policies + Steps + Requests — the default search surface. */}
      <GlobalSearchModal />

      {/* ========== MOBILE "MORE" SHEET ==========
          Account, help, display preferences and the demo consoles, i.e. what
          the desktop header shows as pills. Radix provides the focus trap,
          Escape handling and scroll lock; the sheet is phone-only. */}
      <Sheet open={moreOpen} onOpenChange={setMoreOpen}>
        <SheetContent
          side="bottom"
          className="md:hidden rounded-t-[18px]"
          style={{
            background: "var(--surface-1)",
            borderColor: "var(--border)",
            maxHeight: "85dvh",
            overflowY: "auto",
            paddingBottom: "calc(env(safe-area-inset-bottom, 0px) + 20px)",
          }}
        >
          <SheetHeader>
            <SheetTitle style={{ color: "var(--text-hi)" }}>
              {locale === "ar" ? "المزيد" : "More"}
            </SheetTitle>
            <SheetDescription style={{ color: "var(--text-lo)" }}>
              {locale === "ar"
                ? "حسابك ومساعدتك وتفضيلات العرض"
                : "Account, help and display preferences"}
            </SheetDescription>
          </SheetHeader>

          <div className="grid grid-cols-2 gap-2 px-4">
            {[
              {
                id: "profile" as View,
                label: locale === "ar" ? "ملفي" : "Profile",
                Icon: UserCircle,
              },
              {
                id: "help" as View,
                label: locale === "ar" ? "مساعدة" : "Help",
                Icon: HelpCircle,
              },
            ].map(({ id, label, Icon }) => (
              <button
                key={id}
                type="button"
                onClick={() => {
                  setView(id);
                  setMoreOpen(false);
                }}
                className="ast-focus inline-flex h-11 items-center gap-2 rounded-[10px] px-3 text-[13px] font-medium"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  color: "var(--text-hi)",
                }}
              >
                <Icon
                  className="h-4 w-4"
                  strokeWidth={1.75}
                  style={{ color: "var(--brand-400)" }}
                />
                {label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-2 gap-2 px-4">
            <button
              type="button"
              onClick={() => setLocale(locale === "en" ? "ar" : "en")}
              className="ast-focus inline-flex h-11 items-center gap-2 rounded-[10px] px-3 text-[13px] font-medium"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-hi)",
              }}
            >
              <Languages
                className="h-4 w-4"
                strokeWidth={1.75}
                style={{ color: "var(--brand-400)" }}
              />
              {locale === "en" ? "العربية" : "English"}
            </button>
            <button
              type="button"
              onClick={toggleProjector}
              aria-pressed={projectorMode}
              className="ast-focus inline-flex h-11 items-center gap-2 rounded-[10px] px-3 text-[13px] font-medium"
              style={{
                background: projectorMode ? "var(--accent-500)" : "var(--surface-2)",
                border: `1px solid ${projectorMode ? "var(--accent-500)" : "var(--border)"}`,
                color: projectorMode ? "var(--surface-0)" : "var(--text-hi)",
              }}
            >
              <Monitor className="h-4 w-4" strokeWidth={1.75} />
              {locale === "ar" ? "العرض" : "Projector"}
            </button>
          </div>

          {/* The way out — a phone user should not have to hunt for it. */}
          <div className="px-4 mt-3">
            <button
              type="button"
              onClick={() => {
                setMoreOpen(false);
                void signOutNow();
              }}
              className="ast-focus inline-flex h-11 w-full items-center gap-2 rounded-[10px] px-3 text-[13px] font-medium"
              style={{
                background: "transparent",
                border: "1px solid var(--border)",
                color: "var(--text-mid)",
              }}
            >
              <LogOut className="h-4 w-4" strokeWidth={1.75} />
              {locale === "ar" ? "تسجيل الخروج" : "Sign out"}
            </button>
          </div>

          <div className="px-4">
            <p
              className="mb-2 text-[10px] uppercase tracking-[0.16em]"
              style={{ color: "var(--text-lo)" }}
            >
              {locale === "ar" ? "الوضع" : "Console"}
            </p>
            <div className="grid grid-cols-2 gap-2">
              {visibleRoles.map((r) => {
                const Icon = r.Icon;
                const isActive = role === r.id;
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => {
                      setRole(r.id);
                      setMoreOpen(false);
                    }}
                    aria-pressed={isActive}
                    className="ast-focus inline-flex h-10 items-center gap-2 rounded-[10px] px-3 text-[12px] font-medium"
                    style={{
                      background: isActive ? r.accent : "var(--surface-2)",
                      border: `1px solid ${isActive ? r.accent : "var(--border)"}`,
                      color: isActive ? "var(--surface-0)" : "var(--text-mid)",
                    }}
                  >
                    <Icon className="h-3.5 w-3.5 shrink-0" strokeWidth={1.75} />
                    <span className="truncate">{locale === "ar" ? r.labelAr : r.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        </SheetContent>
      </Sheet>
    </div>
  );
}

/* ============================================================
   HERO PARALLAX — 3D astrolabe + hero text
   - Astrolabe canvas shifts max 8px opposite the cursor
   - Hero text shifts max 4px with the cursor
   - 60fps via framer-motion useMotionValue + useTransform
   - Disabled on touch devices and when prefers-reduced-motion
   ============================================================ */

function usePrefersReducedMotion(): boolean {
  const [reduce, setReduce] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const update = () => setReduce(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return reduce;
}

function useFinePointer(): boolean {
  const [fine, setFine] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(pointer: fine)");
    const update = () => setFine(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return fine;
}

function HeroParallax() {
  const locale = useAppStore((s) => s.locale);
  const setView = useAppStore((s) => s.setView);
  const reduce = usePrefersReducedMotion();
  const fine = useFinePointer();
  const enabled = !reduce && fine;

  // Normalised cursor offset from the centre of the hero, in [-0.5, 0.5].
  const mx = useMotionValue(0);
  const my = useMotionValue(0);

  // Astrolabe: 8px in the opposite direction of the cursor.
  const astX: MotionValue<number> = useTransform(mx, [-0.5, 0.5], [8, -8]);
  const astY: MotionValue<number> = useTransform(my, [-0.5, 0.5], [8, -8]);
  // Hero text: 4px in the same direction as the cursor.
  const textX: MotionValue<number> = useTransform(mx, [-0.5, 0.5], [-4, 4]);
  const textY: MotionValue<number> = useTransform(my, [-0.5, 0.5], [-4, 4]);

  // Scroll-linked rotation — as the user scrolls down, the astrolabe
  // slowly rotates up to 30deg over the first 200px of scroll. Creates
  // a "the instrument turns as you navigate" effect. Desktop-only and
  // reduced-motion-aware (the rotate MotionValue is only applied when
  // `enabled` is true; under reduced-motion the astrolabe renders
  // static, matching the existing cursor-parallax behavior).
  const { scrollY } = useScroll();
  const astRotate: MotionValue<number> = useTransform(scrollY, [0, 200], [0, 30]);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (!enabled) return;
    const rect = e.currentTarget.getBoundingClientRect();
    mx.set((e.clientX - rect.left) / rect.width - 0.5);
    my.set((e.clientY - rect.top) / rect.height - 0.5);
  };

  const handleMouseLeave = () => {
    mx.set(0);
    my.set(0);
  };

  return (
    <motion.div
      initial={{ opacity: 0, height: 0 }}
      animate={{ opacity: 1, height: "auto" }}
      exit={{ opacity: 0, height: 0 }}
      transition={{ duration: 0.32, ease: [0.2, 0.8, 0.2, 1] }}
      className="relative overflow-hidden"
      style={{ borderBottom: "1px solid var(--border-soft)" }}
      onMouseMove={enabled ? handleMouseMove : undefined}
      onMouseLeave={enabled ? handleMouseLeave : undefined}
    >
      {/* Veil gradient backdrop */}
      <div
        className="absolute inset-0 pointer-events-none"
        style={{ background: "var(--g-veil)" }}
        aria-hidden="true"
      />
      <div className="max-w-[1280px] mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-8 grid grid-cols-1 md:grid-cols-[1fr_240px] lg:grid-cols-[1fr_320px] gap-6 items-center">
        <motion.div
          style={enabled ? { x: textX, y: textY } : undefined}
          transition={{ type: "spring", stiffness: 120, damping: 18 }}
        >
          <div className="flex items-center gap-2 mb-3">
            <Sparkles
              className="w-3.5 h-3.5"
              style={{ color: "var(--accent-500)" }}
              strokeWidth={1.75}
            />
            <span
              className="text-[11px] uppercase tracking-[0.18em]"
              style={{ color: "var(--accent-500)" }}
            >
              {locale === "ar"
                ? "أداة ملاحة، لا أداة مراقبة"
                : "A navigation instrument, not a surveillance one"}
            </span>
          </div>
          <h1
            className="text-[28px] sm:text-[36px] lg:text-[44px] font-semibold leading-[1.08] tracking-[-0.02em]"
            style={{ color: "var(--text-hi)", maxWidth: "640px" }}
          >
            {locale === "ar"
              ? "نحن نعرف بالضبط أين تقف في رحلتك."
              : "We know exactly where you stand on your journey."}
          </h1>
          <p
            className="mt-3 text-[14px] sm:text-[16px] leading-relaxed max-w-[560px]"
            style={{ color: "var(--text-mid)" }}
          >
            {locale === "ar"
              ? "المحرك الحتمي يملك كل قرار. النموذج يشرح ويصيغ ويترجم — لا يسجّل، لا يقرر، لا يرى ما لم توافق على مشاركته."
              : "The deterministic engine owns every verdict, band, and route. The model explains, drafts, and translates — it never scores, never decides, never acts."}
          </p>
          <div className="mt-5 flex flex-wrap items-center gap-2">
            <button
              onClick={() => setView("ask")}
              className="ast-focus inline-flex items-center gap-2 h-9 px-4 rounded-full text-[13px] font-medium transition-transform hover:translate-y-[-1px]"
              style={{
                background: "var(--accent-500)",
                color: "var(--surface-0)",
                boxShadow: "0 6px 18px rgba(201,162,39,0.30)",
              }}
            >
              {locale === "ar" ? "اسأل سياسة" : "Ask a policy question"}
              <ArrowRight className="w-3.5 h-3.5" strokeWidth={1.75} />
            </button>
            <button
              onClick={() => setView("journey")}
              className="ast-focus inline-flex items-center gap-2 h-9 px-4 rounded-full text-[13px] font-medium"
              style={{
                background: "transparent",
                color: "var(--text-hi)",
                border: "1px solid var(--border)",
              }}
            >
              <Map className="w-3.5 h-3.5" strokeWidth={1.75} />
              {locale === "ar" ? "تصفح رحلتك" : "See your full map"}
            </button>
          </div>
        </motion.div>

        {/* The caption sits outside the parallax element: it used to be
            absolutely positioned inside it, so the scroll-linked rotation
            tilted the caption with the canvas and the ring ran under it. */}
        <div className="hidden md:flex md:h-[200px] md:flex-col lg:h-[272px]">
          <motion.div
            className="relative min-h-0 flex-1 overflow-hidden"
            style={enabled ? { x: astX, y: astY, rotate: astRotate } : undefined}
            transition={{ type: "spring", stiffness: 120, damping: 18 }}
          >
            <Astrolabe3D spin />
          </motion.div>
          <p
            className="pt-2 text-center text-[10px] uppercase tracking-[0.18em] whitespace-nowrap"
            style={{ color: "var(--text-lo)" }}
          >
            {locale === "ar" ? "الأسطرلاب · مكتشف الرحلة" : "Astrolabe · journey instrument"}
          </p>
        </div>
      </div>
    </motion.div>
  );
}

/* ============================================================
   COMMAND PALETTE — ⌘K
   ============================================================ */
function CommandPalette({
  onClose,
  onNavigate,
  onRole,
  onEmployee,
  onLocale,
  onPolicySearch,
  onGlobalSearch,
  roles,
  showScenarios,
}: {
  onClose: () => void;
  onNavigate: (v: View) => void;
  onRole: (r: Role) => void;
  onEmployee: (id: string) => void;
  onLocale: () => void;
  onPolicySearch: () => void;
  onGlobalSearch: () => void;
  /** The console roles this deployment offers. */
  roles: Role[];
  /** Whether the synthetic scenarios exist on this deployment. */
  showScenarios: boolean;
}) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const locale = useAppStore((s) => s.locale);

  const items = [
    {
      group: locale === "ar" ? "انتقل" : "Navigate",
      actions: [
        {
          id: "today",
          label: locale === "ar" ? "اليوم" : "Today",
          hint: "What now?",
          run: () => onNavigate("today"),
        },
        {
          id: "journey",
          label: locale === "ar" ? "الرحلة" : "Journey",
          hint: "Full map",
          run: () => onNavigate("journey"),
        },
        {
          id: "ask",
          label: locale === "ar" ? "اسأل" : "Ask",
          hint: "Cited answers",
          run: () => onNavigate("ask"),
        },
        {
          id: "requests",
          label: locale === "ar" ? "الطلبات" : "Requests",
          hint: "Intake & status",
          run: () => onNavigate("requests"),
        },
        {
          id: "me",
          label: locale === "ar" ? "حسابي" : "Me",
          hint: "Consent & data",
          run: () => onNavigate("me"),
        },
        {
          id: "profile",
          label: locale === "ar" ? "ملفي" : "Profile",
          hint: "Your details",
          run: () => onNavigate("profile"),
        },
        {
          id: "help",
          label: locale === "ar" ? "مساعدة" : "Help",
          hint: "Guides & support",
          run: () => onNavigate("help"),
        },
      ],
    },
    {
      group: locale === "ar" ? "الوضع" : "Mode",
      actions: [
        {
          id: "employee",
          label: locale === "ar" ? "موظف" : "Employee",
          hint: "Journey companion",
          run: () => onRole("employee"),
        },
        { id: "hrbp", label: "HRBP", hint: "Early warning queue", run: () => onRole("hrbp") },
        {
          id: "manager",
          label: locale === "ar" ? "مدير" : "Manager",
          hint: "Aggregate view",
          run: () => onRole("manager"),
        },
        {
          id: "judge",
          label: locale === "ar" ? "قاضٍ" : "Judge",
          hint: "Engine trace",
          run: () => onRole("judge"),
        },
        {
          id: "admin",
          label: locale === "ar" ? "إدارة" : "Admin",
          hint: "Operability console",
          run: () => onRole("admin"),
        },
        {
          id: "service_owner",
          label: locale === "ar" ? "مالك الخدمة" : "Service owner",
          hint: "Intake queue + payload",
          run: () => onRole("service_owner"),
        },
      ].filter((a) => roles.includes(a.id as Role)),
    },
    {
      group: locale === "ar" ? "بحث" : "Search",
      actions: [
        {
          id: "global-search",
          label: locale === "ar" ? "ابحث في كل شيء" : "Search everything",
          hint: locale === "ar" ? "سياسات · خطوات · طلبات" : "Policies · steps · requests",
          run: onGlobalSearch,
        },
        {
          id: "policy-search",
          label: locale === "ar" ? "ابحث في السياسات فقط" : "Search policies only",
          hint: locale === "ar" ? "عبر كل الوثائق" : "Across all docs",
          run: onPolicySearch,
        },
      ],
    },
    {
      group: locale === "ar" ? "السيناريو" : "Scenario",
      actions: DEMO_PERSONAS.map((e) => ({
        id: e.id,
        label: `${e.id} · ${e.name}`,
        hint: e.journey,
        run: () => onEmployee(e.id),
      })),
    },
    {
      group: locale === "ar" ? "إجراءات" : "Actions",
      actions: [
        {
          id: "locale",
          label: locale === "ar" ? "تبديل اللغة" : "Toggle language",
          hint: "EN ⇄ AR",
          run: onLocale,
        },
      ],
    },
  ];

  const filtered = items
    .filter((g) =>
      g.group === (locale === "ar" ? "السيناريو" : "Scenario") ? showScenarios : true,
    )
    .map((g) => ({
      ...g,
      actions: g.actions.filter(
        (a) =>
          a.label.toLowerCase().includes(query.toLowerCase()) ||
          a.hint.toLowerCase().includes(query.toLowerCase()),
      ),
    }))
    .filter((g) => g.actions.length > 0);

  // The footer promises ↑↓ + ↵, so the list has to honour it: one flat
  // order over the grouped results, clamped, reset whenever the query changes.
  const flat = filtered.flatMap((g) => g.actions);
  const activeIndex = Math.min(active, Math.max(0, flat.length - 1));
  const onInputKey = (e: ReactKeyboardEvent<HTMLInputElement>) => {
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActive(Math.min(activeIndex + 1, flat.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActive(Math.max(activeIndex - 1, 0));
    } else if (e.key === "Enter") {
      e.preventDefault();
      flat[activeIndex]?.run();
    } else if (e.key === "Escape") {
      onClose();
    }
  };

  return (
    <motion.div
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: 0.16 }}
      className="fixed inset-0 z-50 flex items-start justify-center pt-[12vh] px-4"
      style={{
        background: "rgba(11,17,28,0.70)",
        backdropFilter: "blur(8px)",
        WebkitBackdropFilter: "blur(8px)",
      }}
      onClick={onClose}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.98, y: -8 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        exit={{ opacity: 0, scale: 0.98, y: -8 }}
        transition={{ duration: 0.18, ease: [0.2, 0.8, 0.2, 1] }}
        onClick={(e) => e.stopPropagation()}
        className="ast-card-glass w-full max-w-[560px] overflow-hidden"
        style={{
          boxShadow: "var(--e3)",
        }}
      >
        {/* Input */}
        <div
          className="flex items-center gap-2.5 px-4 h-12 border-b"
          style={{ borderColor: "var(--border)" }}
        >
          <Command className="w-4 h-4" style={{ color: "var(--text-lo)" }} strokeWidth={1.75} />
          <input
            autoFocus
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              setActive(0);
            }}
            onKeyDown={onInputKey}
            placeholder={
              locale === "ar"
                ? "ابحث عن إجراء، صفحة، سيناريو…"
                : "Search actions, views, scenarios…"
            }
            className="flex-1 bg-transparent outline-none text-[14px] placeholder:opacity-50"
            style={{ color: "var(--text-hi)" }}
          />
          <button
            onClick={onClose}
            className="ast-focus inline-flex items-center justify-center w-6 h-6 rounded-md"
            style={{ background: "var(--surface-2)", color: "var(--text-mid)" }}
            aria-label="Close"
          >
            <X className="w-3.5 h-3.5" strokeWidth={1.75} />
          </button>
        </div>

        {/* Results */}
        <div className="max-h-[420px] overflow-y-auto py-2">
          {filtered.length === 0 && (
            <div className="px-4 py-8 text-center text-[12px]" style={{ color: "var(--text-lo)" }}>
              {locale === "ar" ? "لا نتائج" : "No results"}
            </div>
          )}
          {filtered.map((g) => (
            <div key={g.group} className="mb-1">
              <div
                className="px-4 py-1.5 text-[10px] uppercase tracking-[0.16em]"
                style={{ color: "var(--text-lo)" }}
              >
                {g.group}
              </div>
              {g.actions.map((a) => {
                const index = flat.findIndex((f) => f.id === a.id);
                const isActive = index === activeIndex;
                return (
                  <button
                    key={a.id}
                    onClick={a.run}
                    onMouseEnter={() => setActive(index)}
                    ref={(el) => {
                      if (el && isActive) el.scrollIntoView({ block: "nearest" });
                    }}
                    className="ast-focus w-full flex items-center gap-3 px-4 py-2 text-left transition-colors hover:bg-[var(--surface-2)]"
                    style={isActive ? { background: "var(--surface-2)" } : undefined}
                  >
                    <span className="text-[13px] font-medium" style={{ color: "var(--text-hi)" }}>
                      {a.label}
                    </span>
                    <span className="text-[11px] ml-auto" style={{ color: "var(--text-lo)" }}>
                      {a.hint}
                    </span>
                  </button>
                );
              })}
            </div>
          ))}
        </div>

        {/* Footer */}
        <div
          className="flex items-center justify-between px-4 py-2 text-[10px] tabular border-t"
          style={{ borderColor: "var(--border)", color: "var(--text-lo)" }}
        >
          <span className="flex items-center gap-2">
            <kbd
              className="px-1 py-0.5 rounded font-mono"
              style={{ background: "var(--surface-2)", border: "1px solid var(--border)" }}
            >
              ↑↓
            </kbd>
            {locale === "ar" ? "تنقل" : "navigate"}
            <kbd
              className="px-1 py-0.5 rounded font-mono ml-2"
              style={{ background: "var(--surface-2)", border: "1px solid var(--border)" }}
            >
              ↵
            </kbd>
            {locale === "ar" ? "اختيار" : "select"}
          </span>
        </div>
      </motion.div>
    </motion.div>
  );
}
