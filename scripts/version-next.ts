#!/usr/bin/env bun
/**
 * Work out the next ASTROLABE version from the commits since the last tag,
 * and (with --apply) create the annotated tag.
 *
 *   bun run scripts/version-next.ts             # print the next version, tag nothing
 *   bun run scripts/version-next.ts --apply     # create the tag locally
 *   bun run scripts/version-next.ts --minor     # force a kind (major|minor|patch)
 *
 * The pipeline pushes the tag, so a release is: green main, one tag, one deploy.
 * Writing to package.json is deliberately not done: the tag is the release
 * record, and the app version is stamped into the build from it (Dockerfile).
 *
 * When GITHUB_OUTPUT is set the values are also written there for the workflow:
 *   version=1.2.0
 *   tag=v1.2.0
 *   released=true|false
 */
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import {
  bumpSemver,
  latestTag,
  releaseKindForCommits,
  type CommitSummary,
  type ReleaseKind,
} from "../src/lib/ops/versioning";

function git(args: string[]): string {
  return execFileSync("git", args, { encoding: "utf8" }).trim();
}

function setOutput(key: string, value: string): void {
  console.log(`${key}=${value}`);
  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(process.env.GITHUB_OUTPUT, `${key}=${value}\n`);
  }
}

function commitsSince(ref: string | null): CommitSummary[] {
  const range = ref ? `${ref}..HEAD` : "HEAD";
  // %x1f separates subject from body, %x1e separates records.
  const raw = git(["log", range, "--format=%s%x1f%b%x1e"]);
  return raw
    .split("\x1e")
    .map((record) => record.trim())
    .filter(Boolean)
    .map((record) => {
      const [subject, body = ""] = record.split("\x1f");
      return { subject: subject.trim(), body };
    });
}

function main(): void {
  const args = process.argv.slice(2);
  const apply = args.includes("--apply");
  const forced = (["major", "minor", "patch"] as ReleaseKind[]).find((k) =>
    args.includes(`--${k}`),
  );

  const tag = latestTag(git(["tag", "--list", "v*"]).split("\n").filter(Boolean));
  const current = tag ? tag.replace(/^v/, "") : "0.0.0";
  const kind = forced ?? releaseKindForCommits(commitsSince(tag));

  if (!kind) {
    console.log(`no release-worthy commits since ${tag ?? "the beginning"}`);
    setOutput("released", "false");
    return;
  }

  const version = bumpSemver(current, kind);
  const nextTag = `v${version}`;

  if (apply) {
    git(["tag", "-a", nextTag, "-m", `ASTROLABE ${nextTag}`]);
    console.log(`tagged ${nextTag} (${kind})`);
  } else {
    console.log(`next: ${nextTag} (${kind})`);
  }

  setOutput("version", version);
  setOutput("tag", nextTag);
  setOutput("released", "true");
}

main();
