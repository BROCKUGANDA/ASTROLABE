/**
 * Client-side session bootstrap. The browser asks the server for a session; the
 * server decides what that session is allowed to see. The role picker in the UI
 * is a request to switch identity, not a grant of access — every console still
 * re-checks authority on each call.
 */

export type ConsoleRole = "employee" | "hrbp" | "manager" | "service_owner" | "admin" | "judge";

/**
 * The session this browser believes it holds.
 *
 * `employeeId` is the synthetic person the session was minted for. Staff
 * consoles resolve their human server-side from that person's record, so the
 * subject is the HRBP/manager id rather than the employee's — the employee id
 * is kept here so switching the scenario re-mints the session with the right
 * scope instead of reusing the previous person's scope.
 */
interface HeldSession {
  role: ConsoleRole;
  subject: string;
  employeeId?: string;
}

/**
 * In-flight sign-ins, keyed by role *and* person. A single shared promise
 * used to dedupe every caller regardless of whom it was signing in: a
 * pending sign-in for one employee would swallow a request for another and
 * resolve the wrong person. One key, one promise.
 */
const inflight = new Map<string, Promise<boolean>>();
let signedInAs: HeldSession | null = null;

/**
 * fetch with a deadline. Without one, a stalled network leaves the door in
 * "Signing you in…" forever with no error and no retry. The timeout aborts
 * the request so the caller can always reach a failed state.
 */
async function fetchWithTimeout(
  input: string,
  init: RequestInit = {},
  timeoutMs = 8000,
): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(input, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export function currentSessionSubject(): string | null {
  return signedInAs?.subject ?? null;
}

export function invalidateSession(): void {
  signedInAs = null;
  inflight.clear();
}

/** What the server says about the session cookie the browser already holds. */
export interface SessionInfo {
  id: string;
  role: string;
  name: string;
  scope: string[] | string;
  expiresAt: string;
  reauthAt?: string;
}

/**
 * Read the current session, if there is one.
 *
 * The sign-in screen asks this first: a browser that already holds a live
 * session should land in the console, not on the door.
 */
export async function fetchSession(): Promise<SessionInfo | null> {
  try {
    const response = await fetchWithTimeout("/api/v1/auth/session", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) return null;
    const payload = await response.json();
    const data = payload?.data as SessionInfo | undefined;
    return data ?? null;
  } catch {
    return null;
  }
}

/** What this deployment offers at the door. */
export interface EntryConfig {
  demoMode: boolean;
  demoAdmin: boolean;
  /** Whether this browser already holds a session. */
  signedIn: boolean;
  session: {
    id: string;
    role: string;
    name: string;
    scope: string[] | string;
    expiresAt: string;
    reauthAt: string;
  } | null;
  sso: { enabled: boolean; provider: string | null; startUrl: string | null };
  /** The console roles this deployment offers. */
  roles: string[];
  personas: {
    id: string;
    name: string;
    nameAr: string;
    journey: string;
    journeyAr: string;
    location: string;
  }[];
  consoles: { id: string; label: string; labelAr: string }[];
}

export async function fetchEntryConfig(): Promise<EntryConfig | null> {
  try {
    const response = await fetchWithTimeout("/api/v1/auth/entry", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) return null;
    const payload = await response.json();
    return (payload?.data as EntryConfig | undefined) ?? null;
  } catch {
    return null;
  }
}

async function post(
  body: Record<string, unknown>,
  headers: Record<string, string> = {},
  employeeId?: string,
): Promise<boolean> {
  const response = await fetchWithTimeout("/api/v1/auth/sign-in", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  if (!response.ok) return false;
  const payload = await response.json();
  signedInAs = {
    role: payload.data?.signedInAs?.role ?? "employee",
    subject: payload.data?.signedInAs?.id ?? "",
    employeeId,
  };
  return true;
}

/**
 * Open one of the privileged demo consoles (Operations, Judge).
 *
 * The browser does not carry a token for this any more — the server decides
 * whether the demo exists at all — so this posts to the console route and
 * lets the deployment refuse.
 */
export async function signInAsDemoConsole(consoleId: "admin" | "judge"): Promise<boolean> {
  const response = await fetchWithTimeout("/api/v1/auth/console", {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ console: consoleId }),
  });
  if (!response.ok) return false;
  const payload = await response.json();
  signedInAs = {
    role: payload.data?.signedInAs?.role ?? consoleId,
    subject: payload.data?.signedInAs?.id ?? "",
  };
  return true;
}

/** Sign in as one named synthetic person. Used by the sign-in screen. */
export async function signInAsEmployee(employeeId: string): Promise<boolean> {
  return post({ employeeId }, {}, employeeId);
}

/**
 * Sign in as the console the user selected. For the people consoles the identity
 * is resolved from the employee record server-side (`actingAs`), so the client
 * never claims a scope it was not given.
 */
export async function ensureSession(role: ConsoleRole, employeeId: string): Promise<boolean> {
  if (signedInAs && signedInAs.role === role) {
    // The privileged consoles are console-wide: they are not scoped to a
    // synthetic person, so the session is reused until it is replaced.
    if (role === "admin" || role === "judge") return true;
    // A staff console is one session per role *and* per synthetic person: the
    // server resolved the human behind it from that person's record, so
    // switching the scenario has to re-mint it or the scope stays stale.
    const samePerson = signedInAs.employeeId === employeeId;
    if (role === "employee" ? signedInAs.subject === employeeId : samePerson) return true;
  }
  const key = `${role}:${employeeId}`;
  const existing = inflight.get(key);
  if (existing) return existing;

  const started = (async (): Promise<boolean> => {
    try {
      if (role === "employee") return await post({ employeeId }, {}, employeeId);
      if (role === "hrbp") return await post({ employeeId, actingAs: "hrbp" }, {}, employeeId);
      if (role === "manager")
        return await post({ employeeId, actingAs: "manager" }, {}, employeeId);
      if (role === "service_owner") {
        return await post({ employeeId, actingAs: "service_owner" }, {}, employeeId);
      }
      // The privileged consoles are opened by the server, which decides
      // whether this deployment offers them. The browser holds no token for
      // them: a secret in the bundle is not a secret.
      if (role === "admin") return await signInAsDemoConsole("admin");
      return await signInAsDemoConsole("judge");
    } finally {
      inflight.delete(key);
    }
  })();
  inflight.set(key, started);
  return started;
}

/** Re-authenticate for consent changes and data exports (PRD §29 030, 263). */
export async function reauthenticate(): Promise<boolean> {
  const response = await fetchWithTimeout("/api/v1/auth/session", {
    method: "PUT",
    credentials: "same-origin",
  });
  return response.ok;
}

/**
 * End the session.
 *
 * "all" (the default) revokes every session this identity holds — the safe
 * reading of "sign out" on a machine that might be shared. "this-device"
 * ends only the session in this browser and leaves the person's other
 * devices signed in; the session panel offers it as an explicit choice.
 */
export async function signOut(scope: "this-device" | "all" = "all"): Promise<void> {
  try {
    await fetchWithTimeout("/api/v1/auth/session", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ scope }),
    });
  } finally {
    // The local session is gone either way: a sign-out the server did not
    // hear still must not leave this browser believing it is signed in.
    invalidateSession();
  }
}

/** A short-lived pulse read needs a declared purpose header (PRD §29 205). */
export function purposeHeaders(purpose: string): Record<string, string> {
  return { "x-purpose": purpose };
}
