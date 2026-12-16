/**
 * Responsive + RTL contract (directive §11 and §12).
 *
 * These are STATIC assertions over the shipped source. They cannot prove a
 * layout looks right on a phone — that needs a browser and is tracked in
 * docs/enterprise/ACCEPTANCE.md — but they fail loudly if a future edit removes
 * the rules that make phone, tablet and Arabic rendering safe: zoom left
 * enabled, safe-area padding dropped, the mobile navigation folded back into the
 * desktop header, forms zooming on iOS, or reduced-motion support lost.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string) => readFileSync(join(root, path), "utf8");

const css = read("src/app/globals.css");
const layout = read("src/app/layout.tsx");
const page = read("src/app/page.tsx");
const journey = read("src/components/astrolabe/journey-screen.tsx");

describe("viewport", () => {
  test("pinch-zoom is never disabled", () => {
    // Disabling zoom fails WCAG 1.4.4 and is the usual shortcut for "mobile fixes".
    expect(layout).not.toMatch(/maximumScale\s*:\s*1\b/);
    expect(layout).not.toMatch(/userScalable\s*:\s*false/);
  });

  test("notches and the software keyboard are handled", () => {
    expect(layout).toContain('viewportFit: "cover"');
    expect(layout).toContain('interactiveWidget: "resizes-content"');
  });
});

describe("phone and tablet shell", () => {
  test("the desktop tab strip is hidden on phones; the tab bar only exists there", () => {
    expect(page).toContain("hidden md:block");
    expect(page).toContain("ast-bottomnav fixed inset-x-0 bottom-0 z-40 md:hidden");
  });

  test("the shell reserves room for the bottom bar instead of hiding the footer under it", () => {
    expect(page).toContain("pb-[var(--bottom-nav-h)]");
    expect(css).toContain("--bottom-nav-h: calc(58px + env(safe-area-inset-bottom, 0px))");
  });

  test("sticky offsets follow the measured header, not a guessed pixel value", () => {
    expect(page).toContain('setProperty("--app-header-h"');
    expect(journey).toContain('top: "var(--app-header-h)"');
  });

  test("form controls stay at 16px on touch devices so iOS does not zoom on focus", () => {
    // Width is the wrong signal here: tablets on iOS zoom too. The guard is
    // keyed on the pointer, so assert that rather than a breakpoint.
    expect(css).toMatch(/@media \(pointer: coarse\)[\s\S]*?font-size: 16px/);
  });
});

describe("direction, motion and touch", () => {
  test("Arabic sets a document direction, not only translated strings", () => {
    expect(page).toContain("dir={dir}");
    expect(css).toContain('[dir="rtl"]');
  });

  test("the full-screen surfaces carry their own direction", () => {
    // The shell is one page; a screen that renders outside its dir wrapper
    // would lay out Arabic LTR. These are the roots that used to lack it.
    for (const path of [
      "src/components/astrolabe/ask-screen.tsx",
      "src/components/astrolabe/requests-screen.tsx",
      "src/components/astrolabe/integration-control-centre.tsx",
    ]) {
      expect(read(path), `${path} must set dir on its root`).toMatch(
        /dir=\{(locale|ar)( === "ar")? \? "rtl" : "ltr"\}/,
      );
    }
  });

  test("the document language follows the locale", () => {
    expect(page).toContain('document.documentElement.lang = locale === "ar" ? "ar-AE" : "en-AE"');
  });

  test("reduced motion is honoured globally", () => {
    expect(css).toContain("prefers-reduced-motion: reduce");
  });

  test("hover-only effects require a real pointer, so touch taps do not stay lit", () => {
    expect(css).toContain("@media (hover: hover) and (pointer: fine)");
  });

  test("floating and fixed surfaces respect the safe area", () => {
    expect(css).toContain("env(safe-area-inset-bottom, 0px)");
  });
});
