/**
 * The buttons an employee or an operator can press.
 *
 * The public-readiness pass removed invented numbers from the console. This
 * file pins the other half of that promise: the ACTIONS. A toast that says
 * "saved", "sent" or "scheduled" is a claim about the world, and this build
 * must never make a claim it cannot back.
 *
 * The rules being pinned:
 *   - the employee's own actions (export, correct, dispute) go to a real
 *     endpoint and report what the server said;
 *   - a button that opens nothing is removed rather than left as a stub;
 *   - a simulated action says so in the same breath as its success message.
 *
 * These are STATIC assertions over the shipped source. They cannot prove a
 * request succeeds — that needs a running server — but they fail loudly when
 * a later edit turns a real action back into a stub.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const me = read("src/components/astrolabe/me-screen.tsx");
const ask = read("src/components/astrolabe/ask-screen.tsx");
const privacy = read("src/components/astrolabe/privacy-page.tsx");
const profile = read("src/components/astrolabe/profile-screen.tsx");
const manager = read("src/components/astrolabe/manager-screen.tsx");
const serviceOwner = read("src/components/astrolabe/service-owner-screen.tsx");
const digest = read("src/components/astrolabe/hrbp-digest-modal.tsx");
const hrbp = read("src/components/astrolabe/hrbp-screen.tsx");
const admin = read("src/components/astrolabe/admin-screen.tsx");
const simulated = read("src/lib/ui/simulated.ts");

describe("the employee's own actions reach a real endpoint", () => {
  test("a printable copy is fetched and downloaded, not announced", () => {
    // The old button said "Export as PDF" and produced nothing.
    expect(me).toContain("/api/v1/me/data?format=print");
    expect(me).toContain("URL.createObjectURL");
    expect(me).not.toContain("Export as PDF");
    expect(me).toContain("Printable copy");
  });

  test("a correction request is posted and answered with a receipt", () => {
    expect(privacy).toContain("/api/v1/me/correction");
    expect(privacy).toContain("receipt");
  });

  test("a disputed answer is posted and answered with an answer id", () => {
    expect(ask).toContain("/api/v1/ask/report");
    expect(ask).toContain("answerId");
  });
});

describe("no button that goes nowhere", () => {
  test("the profile's edit stub is gone", () => {
    // It used to toast "Edit mode opening…" and open nothing.
    expect(profile).not.toContain("Edit mode opening");
    expect(profile).not.toContain("فتح التحرير");
  });

  test("there are no empty click handlers and no dead anchors", () => {
    const surfaces = [me, ask, privacy, profile, manager, serviceOwner, digest, admin];
    for (const surface of surfaces) {
      expect(surface).not.toMatch(/onClick=\{\(\) => \{\}\}/);
      expect(surface).not.toContain('href="#"');
    }
  });
});

describe("the employee's own actions reach a real endpoint", () => {
  test("the HRBP claim is a real call, and reports what it notified", () => {
    expect(hrbp).toContain("/api/v1/hrbp/queue/claim");
    // The old toast claimed a notification unconditionally.
    expect(hrbp).not.toContain("Case claimed by Fatima — employee notified");
    expect(hrbp).toContain("the employee was not notified");
  });

  test("the service owner's 'employee notified' is decided by the server", () => {
    expect(serviceOwner).toContain("notification");
    expect(serviceOwner).toContain("the employee was not notified");
  });

  test("the console measures the queue, and does not rank named people", () => {
    // The table it replaced was seeded from a hash of each owner's id and
    // put an award badge on the "top performer" — invented performance data
    // about named colleagues, which is the use this platform forbids.
    expect(serviceOwner).not.toContain("Top performer");
    expect(serviceOwner).not.toContain("Owner performance");
    expect(serviceOwner).not.toContain("generateOwnerPerf");
    expect(serviceOwner).toContain("measures the queue, not the people");
  });

  test("fabricated measurements are deleted, not relabelled", () => {
    // Pass 1 (world-class programme): the seeded nudge history, the
    // hash-seeded 7-day trends, the synthesised intake payload and the
    // PRNG capacity/trend seeds are gone. A label saying "projection" on
    // invented numbers was not honesty — deletion is.
    expect(manager).not.toContain("SEED_NUDGE_HISTORY");
    expect(manager).not.toContain("generateTrend");
    expect(manager).not.toContain("managerId=MGR-1");
    expect(manager).not.toContain("13–19 Oct 2024");
    expect(serviceOwner).not.toContain("buildPayloadView");
    expect(serviceOwner).not.toContain("mulberry32");
    expect(serviceOwner).not.toContain("a projection for the demo, not measured history");
    expect(serviceOwner).toContain("Intake summary");
  });

  test("the outline and capacity saves reach the server now", () => {
    expect(manager).toContain("/api/v1/manager/outline");
    expect(serviceOwner).toContain("/api/v1/service-owner/prefs");
  });
});

describe("a simulated action says so", () => {
  test("the shared note names the prototype plainly", () => {
    expect(simulated).toContain("Prototype:");
    expect(simulated).toContain("محاكاة:");
    expect(simulated).toContain("nothing was sent to a system of record");
  });

  test("the actions that only change this session carry the note", () => {
    // Manager: a completed step, a saved outline, a sent summary, a nudge.
    expect(manager).toContain("simulatedNote");
    // Service owner: weekly capacity, notification preferences.
    expect(serviceOwner).toContain("simulatedNote");
    // HRBP: a digest that has no mail service behind it.
    expect(digest).toContain("simulatedNote");
  });

  test("the digest no longer claims a delivery", () => {
    expect(digest).not.toContain("Digest sent to");
    expect(digest).not.toContain("أُرسل الملخّص إلى");
  });

  test("the admin's platform buttons describe what actually happens", () => {
    expect(admin).not.toContain("Pack re-ingested");
    expect(admin).not.toContain("Corpus re-indexed");
    expect(admin).not.toContain("Hashes regenerated");
    // …and the drill can be repaired, because the chain is really re-linked.
    expect(admin).toContain("relinkChain");
  });
});

describe("the operations console reports only what it can observe", () => {
  test("the health card probes the real endpoints instead of declaring 200s", () => {
    // It used to print hard-coded 200s and a "Redis ✓" for a dependency this
    // deployment does not have. The dependency row itself is gone: only the
    // comment above the fix still names it.
    expect(admin).not.toContain('{ key: "redis"');
    expect(admin).not.toContain("DB ✓ · Redis ✓");
    expect(admin).toContain('fetch(path, { cache: "no-store" })');
    expect(admin).toContain("/api/readyz");
    expect(admin).toContain("/api/healthz");
  });

  test("the audit drill runs on the live chain, not a fixed sample", () => {
    // The sample array is gone; the chain is loaded from the governance route.
    expect(admin).not.toContain("const AUDIT_EVENTS");
    expect(admin).toContain("/api/v1/admin/governance");
    expect(admin).toContain("applyTamper(recorded, type)");
  });

  test("the feature switches are read-only and reflect server configuration", () => {
    // They used to flip local state and toast as if the platform changed.
    expect(admin).not.toContain("onToggle={() => toggle(f)}");
    expect(admin).toContain("read-only, from the server's environment");
  });

  test("the handover record is server state, not this browser's localStorage", () => {
    const handover = read("src/components/astrolabe/handover-centre.tsx");
    // The comment explains what it used to be; the code must not call it.
    expect(handover).not.toContain("window.localStorage");
    expect(handover).not.toContain("useSyncExternalStore");
    expect(handover).toContain("/api/v1/admin/handover");
  });

  test("a map-fix proposal reaches the server queue", () => {
    const modal = read("src/components/astrolabe/journey-map-fix-modal.tsx");
    // It used to resolve a timeout and claim the owner had it.
    expect(modal).not.toContain("await new Promise((r) => setTimeout(r, 320))");
    expect(modal).toContain('fetch("/api/v1/map-fix"');
  });

  test("the profile shows only fields the platform holds, and corrects through the API", () => {
    // It used to synthesise an email, invent a phone number and toast on Edit.
    expect(profile).not.toContain("astrolabe.internal`");
    expect(profile).not.toContain("+971 50 123 4567");
    expect(profile).toContain("/api/v1/me/correction");
  });
});

describe("the privacy page does not promise a reply it cannot deliver", () => {
  test("no 48-hour promise", () => {
    expect(privacy).not.toContain("within 48 hours");
    expect(privacy).not.toContain("خلال 48 ساعة");
  });
});

describe("the event monitor does not promise durability it cannot keep", () => {
  test("survival across a restart is stated only when the backend is durable", () => {
    const monitor = read("src/components/astrolabe/integration-control-centre.tsx");
    const route = read("src/app/api/v1/admin/connectors/events/route.ts");
    // The route reports whether the backend survives a restart, and the
    // screen asks before it claims it does.
    expect(route).toContain("survivesRestart");
    expect(monitor).toContain("survivesRestart");
    expect(monitor).toContain("ASTROLABE_PERSISTENCE=prisma");
  });
});
