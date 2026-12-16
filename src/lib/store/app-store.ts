/**
 * ASTROLABE Client State — Zustand
 * Drives the single-page app on `/` route.
 */
import { create } from "zustand";
import { persist } from "zustand/middleware";
import { ensureSession, signOut as endSession, type ConsoleRole } from "../session-client";

export type Role = "employee" | "hrbp" | "manager" | "judge" | "admin" | "service_owner";
export type View = "today" | "journey" | "ask" | "requests" | "me" | "help" | "profile";
export type Locale = "en" | "ar";
export type DegradedLevel = "L0" | "L1" | "L2" | "L3" | "L4";

/**
 * The session this browser holds.
 *
 * It is server state, not a preference: it is never persisted to local
 * storage, because a remembered session is a session the server never
 * agreed to. The browser may remember which view it liked; it may not
 * remember that it was signed in.
 */
export interface ActiveSession {
  id: string;
  role: string;
  name: string;
  scope: string[] | string;
  expiresAt: string;
  reauthAt?: string;
}

export type SessionStatus = "unknown" | "active" | "expired" | "signed-out";

export interface AppState {
  // Identity
  role: Role;
  currentEmployeeId: string; // for employee view + judge scenario switcher
  locale: Locale;
  view: View;

  // Session — server state, never persisted
  session: ActiveSession | null;
  sessionStatus: SessionStatus;
  hrbpView: "queue" | "employee" | "stalls" | "mobility";
  managerView: "cohort" | "my_steps" | "compare";
  judgeView: "scenarios" | "trace" | "degraded" | "backtest";
  /**
   * Which workspace the admin console shows: the operations workspace, or
   * the integration control centre. Kept here rather than inside the
   * admin screen so the shell can offer the switch without the two
   * surfaces knowing about each other.
   */
  adminView: "operations" | "integrations";

  // Display prefs
  projectorMode: boolean;
  reducedMotion: boolean;
  theme: "dark" | "light";

  // Consent (live-flipped in UI; mirrored from server)
  consentOverrides: Record<string, boolean>;

  // Degraded mode (judge simulator)
  degradedLevel: DegradedLevel;
  asOfOffsetHours: number; // for judge as-of clock

  // Command palette
  commandPaletteOpen: boolean;

  // Active escalation packet
  activeEscalationId?: string;

  // Active request being intaked
  activeRequestType?: string;

  // PRD §18-347 — global policy search modal (opens from Ask screen header
  // and the ⌘K command palette). Kept for backward compatibility — the
  // global search (below) is now the default entry point.
  policySearchOpen: boolean;
  policySearchInitialQuery?: string;

  // PRD §18-347 — global cross-corpus search modal (policies + steps +
  // requests). Opens from the ⌘K command palette ("Search everything") and
  // the Ask screen header "Search" button. Replaces the policy-only search
  // as the default; the policy-only modal is kept for parity.
  globalSearchOpen: boolean;
  globalSearchQuery?: string;

  // PRD §18-347 — prefilled question for the Ask tab (set when the user
  // clicks "Ask about this instead" inside the policy search modal).
  askPrefill?: string;

  // Actions
  setRole: (r: Role) => void;
  setEmployee: (id: string) => void;
  setLocale: (l: Locale) => void;
  setView: (v: View) => void;
  /** Record the session the server issued. */
  setSession: (session: ActiveSession | null) => void;
  /** Mark the session as expired (the server said so, or the clock said so). */
  markSessionExpired: () => void;
  /** End the session — this device, or every device this identity holds. */
  signOut: (scope?: "this-device" | "all") => Promise<void>;
  setHrbpView: (v: AppState["hrbpView"]) => void;
  setManagerView: (v: AppState["managerView"]) => void;
  setJudgeView: (v: AppState["judgeView"]) => void;
  /** Switch between the operations workspace and the integration centre. */
  setAdminView: (v: AppState["adminView"]) => void;
  toggleProjector: () => void;
  toggleReducedMotion: () => void;
  toggleTheme: () => void;
  setConsent: (purpose: string, granted: boolean) => void;
  setDegradedLevel: (l: DegradedLevel) => void;
  setAsOfOffset: (h: number) => void;
  setCommandPalette: (open: boolean) => void;
  setActiveEscalation: (id?: string) => void;
  setActiveRequestType: (t?: string) => void;
  setPolicySearchOpen: (open: boolean, initialQuery?: string) => void;
  setGlobalSearchOpen: (open: boolean, query?: string) => void;
  setAskPrefill: (q?: string) => void;
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
      role: "employee",
      currentEmployeeId: "E-1042",
      locale: "en",
      view: "today",
      session: null,
      sessionStatus: "unknown",
      hrbpView: "queue",
      managerView: "cohort",
      judgeView: "scenarios",
      adminView: "operations",
      projectorMode: false,
      // Start from the operating system's own preference; a stored choice
      // (persist) still wins, and the profile toggle can flip it either way.
      reducedMotion:
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches,
      theme: "dark",
      consentOverrides: {},
      degradedLevel: "L0",
      asOfOffsetHours: 0,
      commandPaletteOpen: false,
      policySearchOpen: false,
      globalSearchOpen: false,

      setRole: (r) => {
        set({ role: r });
        // Ask the server for that console's session. The role picker requests an
        // identity; the server decides the scope, and every route re-checks it.
        void ensureSession(r as ConsoleRole, get().currentEmployeeId);
      },
      setEmployee: (id) => {
        set({ currentEmployeeId: id });
        void ensureSession(get().role as ConsoleRole, id);
      },
      setLocale: (l) => set({ locale: l }),
      setView: (v) => set({ view: v }),
      setSession: (session) =>
        set({
          session,
          sessionStatus: session ? "active" : "signed-out",
        }),
      markSessionExpired: () =>
        set((s) => ({
          session: s.session ? { ...s.session } : null,
          sessionStatus: "expired",
        })),
      signOut: async (scope = "this-device") => {
        await endSession(scope);
        set({ session: null, sessionStatus: "signed-out" });
      },
      setHrbpView: (v) => set({ hrbpView: v }),
      setManagerView: (v) => set({ managerView: v }),
      setJudgeView: (v) => set({ judgeView: v }),
      setAdminView: (v) => set({ adminView: v }),
      toggleProjector: () => set((s) => ({ projectorMode: !s.projectorMode })),
      toggleReducedMotion: () => set((s) => ({ reducedMotion: !s.reducedMotion })),
      toggleTheme: () => set((s) => ({ theme: s.theme === "dark" ? "light" : "dark" })),
      setConsent: (purpose, granted) =>
        set((s) => ({ consentOverrides: { ...s.consentOverrides, [purpose]: granted } })),
      setDegradedLevel: (l) => set({ degradedLevel: l }),
      setAsOfOffset: (h) => set({ asOfOffsetHours: h }),
      setCommandPalette: (open) => set({ commandPaletteOpen: open }),
      setActiveEscalation: (id) => set({ activeEscalationId: id }),
      setActiveRequestType: (t) => set({ activeRequestType: t }),
      setPolicySearchOpen: (open, initialQuery) =>
        set({ policySearchOpen: open, policySearchInitialQuery: open ? initialQuery : undefined }),
      setGlobalSearchOpen: (open, query) =>
        set({ globalSearchOpen: open, globalSearchQuery: open ? query : undefined }),
      setAskPrefill: (q) => set({ askPrefill: q }),
    }),
    {
      name: "astrolabe-state",
      partialize: (s) => ({
        role: s.role,
        currentEmployeeId: s.currentEmployeeId,
        locale: s.locale,
        view: s.view,
        projectorMode: s.projectorMode,
        reducedMotion: s.reducedMotion,
        theme: s.theme,
        consentOverrides: s.consentOverrides,
        degradedLevel: s.degradedLevel,
      }),
    },
  ),
);
