/**
 * Release versioning from conventional commits.
 *
 * The git tag is the source of truth, not package.json: a release is what CI
 * tagged and deployed, and the tag is the only record that survives a rebuild.
 * This module is pure so the rules are testable without a repository; the CLI
 * that reads git lives in scripts/version-next.ts.
 */

export type ReleaseKind = "major" | "minor" | "patch";

export interface CommitSummary {
  subject: string;
  body?: string;
}

export interface Semver {
  major: number;
  minor: number;
  patch: number;
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)$/;

export function parseSemver(input: string): Semver | null {
  const match = SEMVER.exec(input.trim());
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]) };
}

export function formatSemver(v: Semver): string {
  return `${v.major}.${v.minor}.${v.patch}`;
}

export function compareSemver(a: string, b: string): number {
  const left = parseSemver(a);
  const right = parseSemver(b);
  if (!left || !right) return 0;
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch;
}

/** Highest vX.Y.Z tag, or null when the repository has none yet. */
export function latestTag(tags: string[]): string | null {
  const valid = tags.filter((t) => parseSemver(t) !== null);
  if (valid.length === 0) return null;
  return valid.sort(compareSemver).at(-1) ?? null;
}

export function bumpSemver(version: string, kind: ReleaseKind): string {
  const current = parseSemver(version) ?? { major: 0, minor: 0, patch: 0 };
  if (kind === "major") return formatSemver({ major: current.major + 1, minor: 0, patch: 0 });
  if (kind === "minor")
    return formatSemver({ major: current.major, minor: current.minor + 1, patch: 0 });
  return formatSemver({ ...current, patch: current.patch + 1 });
}

const BREAKING_SUBJECT = /^[a-zA-Z]+(\([^)]+\))?!:/;
const FEAT_SUBJECT = /^feat(\([^)]+\))?:/;
const PATCH_SUBJECT = /^(fix|perf|revert)(\([^)]+\))?:/;
const NO_RELEASE_SUBJECT = /^(docs|chore|test|style|ci|build)(\([^)]+\))?:/;
const MERGE_SUBJECT = /^Merge /;

/**
 * The smallest release that honestly describes the commits:
 * a breaking change is major, a feature is minor, a fix/perf/revert is patch,
 * and docs/chore/test/style/ci/build alone cut no release at all.
 *
 * A commit that follows no convention at all counts as a patch: the project
 * does not lose a deploy because someone wrote "Add tablet rails" instead of
 * "feat: add tablet rails". Merge commits are ignored.
 */
export function releaseKindForCommits(commits: CommitSummary[]): ReleaseKind | null {
  let kind: ReleaseKind | null = null;
  for (const commit of commits) {
    const subject = commit.subject.trim();
    const body = commit.body ?? "";
    if (BREAKING_SUBJECT.test(subject) || /BREAKING[ -]CHANGE:/.test(body)) {
      return "major";
    }
    if (FEAT_SUBJECT.test(subject)) {
      kind = "minor";
    } else if (PATCH_SUBJECT.test(subject)) {
      kind = kind ?? "patch";
    } else if (!NO_RELEASE_SUBJECT.test(subject) && !MERGE_SUBJECT.test(subject) && kind === null) {
      kind = "patch";
    }
  }
  return kind;
}
