/**
 * The public surface of the console (the public-readiness pass).
 *
 * These are STATIC assertions over the shipped source. They cannot prove that
 * a page looks right — that needs a browser — but they fail loudly when a
 * later edit puts an internal number back in front of an employee, or when
 * one of the door's promises is quietly downgraded to a stub.
 *
 * The rules being pinned:
 *   - no build numbers, version stamps, latency figures or invented
 *     percentages in anything an employee reads;
 *   - the sign-in screen exists, carries the 3D compass, and does not decide
 *     who the visitor is;
 *   - the buttons an employee can press do something.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const page = read("src/app/page.tsx");
const today = read("src/components/astrolabe/today-screen.tsx");
const journey = read("src/components/astrolabe/journey-screen.tsx");
const signIn = read("src/components/astrolabe/sign-in-screen.tsx");
const compass = read("src/components/three/compass.tsx");
const profile = read("src/components/astrolabe/profile-screen.tsx");
const sessionClient = read("src/lib/session-client.ts");

describe("no internal numbering in front of an employee", () => {
  test("the footer carries no build numbers, versions or latency claims", () => {
    // The footer used to promise "Engine 1.0.0 · Map 1.0.0 · Corpus 2024-Q4",
    // a build stamp, and invented figures ("28ms", "12%", "100%"). None of it
    // was measured, and all of it aged badly.
    expect(page).not.toMatch(/\{\s*APP_VERSION\s*\}/);
    expect(page).not.toMatch(/v\{APP_VERSION\}/);
    expect(page).not.toContain("Hot p95");
    expect(page).not.toContain("28ms");
    expect(page).not.toContain("Abstain rate");
    expect(page).not.toContain("All systems");
    expect(page).not.toContain("2024-Q4");
  });

  test("the employee screens do not print engine, map or corpus versions", () => {
    for (const screen of [today, journey]) {
      expect(screen).not.toMatch(/engineVersion\}\s*·/);
      expect(screen).not.toMatch(/mapVersion\}\s*·/);
      expect(screen).not.toMatch(/corpusVersion\}/);
    }
  });

  test("what replaces them is a promise the platform keeps", () => {
    expect(page).toContain("A deterministic engine decides; the model only explains");
    expect(page).toContain("Every session is written to the audit log");
    // And it says what kind of environment this is, rather than implying it
    // is production data.
    expect(page).toContain("Synthetic only");
  });
});

describe("the door", () => {
  test("the console is not entered by assumption", () => {
    // The page asks the server whether this browser already holds a session
    // before it renders anything else.
    expect(page).toContain("fetchEntryConfig");
    expect(page).toContain('effectiveGate === "signed-out"');
    expect(page).toContain("SignInScreen");
  });

  test("the sign-in screen offers enterprise sign-in and the demo, and says which is which", () => {
    expect(signIn).toContain("Continue with single sign-on");
    expect(signIn).toContain("Demo environment");
    expect(signIn).toContain("Synthetic data");
    expect(signIn).toContain("not configured on this deployment");
  });

  test("the sign-in screen carries the 3D compass", () => {
    expect(signIn).toContain("CompassRose3D");
    // The instrument is the brand mark, drawn in three dimensions: a rose
    // card with cardinal points, a scale and a needle.
    expect(compass).toContain("spikeShape");
    expect(compass).toContain("COMPASS_FIT_RADIUS");
    expect(compass).toContain("needle");
  });

  test("the browser never holds a secret for the privileged consoles", () => {
    // The demo console is opened by the server, not by a token in the bundle.
    expect(sessionClient).toContain("signInAsDemoConsole");
    expect(sessionClient).not.toMatch(/ADMIN_TOKEN\s*=\s*"[^"]+"/);
  });
});

describe("buttons do something", () => {
  test("exporting a profile calls the export endpoint", () => {
    expect(profile).toContain("/api/v1/me/data?format=json");
    expect(profile).not.toMatch(/toast\.success\(ar \? "جارٍ التصدير…"/);
  });

  test("there is a way out — sign out exists and revokes the session", () => {
    expect(profile).toContain("signOut");
    expect(sessionClient).toContain("signOut");
  });
});
