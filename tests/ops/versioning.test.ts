import { describe, expect, test } from "bun:test";
import {
  bumpSemver,
  compareSemver,
  latestTag,
  parseSemver,
  releaseKindForCommits,
} from "../../src/lib/ops/versioning";

describe("semver", () => {
  test("parses v-prefixed and bare versions", () => {
    expect(parseSemver("v1.2.3")).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseSemver("1.2.3")).toEqual({ major: 1, minor: 2, patch: 3 });
    expect(parseSemver("nope")).toBeNull();
  });

  test("compares numerically, not lexicographically", () => {
    expect(compareSemver("v1.10.0", "v1.9.0")).toBeGreaterThan(0);
    expect(compareSemver("v2.0.0", "v1.99.99")).toBeGreaterThan(0);
    expect(compareSemver("v1.1.1", "v1.1.1")).toBe(0);
    expect(latestTag(["v1.9.0", "v1.10.0", "v1.2.0"])).toBe("v1.10.0");
  });

  test("bumps reset the lower parts", () => {
    expect(bumpSemver("1.4.2", "patch")).toBe("1.4.3");
    expect(bumpSemver("1.4.2", "minor")).toBe("1.5.0");
    expect(bumpSemver("1.4.2", "major")).toBe("2.0.0");
  });
});

describe("release kind from conventional commits", () => {
  test("nothing release-worthy means no release", () => {
    expect(releaseKindForCommits([])).toBeNull();
    expect(
      releaseKindForCommits([
        { subject: "docs: explain the pipeline" },
        { subject: "chore: bump prettier" },
        { subject: "Merge pull request #12 from x/y" },
      ]),
    ).toBeNull();
  });

  test("fix/perf/revert are patches, feat is minor", () => {
    expect(releaseKindForCommits([{ subject: "fix(api): return 401 without a session" }])).toBe(
      "patch",
    );
    expect(releaseKindForCommits([{ subject: "perf(engine): memoise the fusion table" }])).toBe(
      "patch",
    );
    expect(releaseKindForCommits([{ subject: "feat(ui): add tablet rails" }])).toBe("minor");
  });

  test("the highest kind wins regardless of order", () => {
    expect(
      releaseKindForCommits([{ subject: "fix: a" }, { subject: "feat: b" }, { subject: "fix: c" }]),
    ).toBe("minor");
  });

  test("unconventional work still deploys as a patch, merges do not", () => {
    expect(releaseKindForCommits([{ subject: "Add tablet rails" }])).toBe("patch");
    expect(
      releaseKindForCommits([
        { subject: "Merge branch 'main'" },
        { subject: "Tidy the deploy script" },
      ]),
    ).toBe("patch");
    expect(releaseKindForCommits([{ subject: "Merge pull request #12 from x/y" }])).toBeNull();
  });

  test("breaking changes are major, by subject or by body", () => {
    expect(releaseKindForCommits([{ subject: "feat(api)!: drop v0 envelope" }])).toBe("major");
    expect(
      releaseKindForCommits([{ subject: "refactor: store", body: "BREAKING CHANGE: new shape" }]),
    ).toBe("major");
  });
});
