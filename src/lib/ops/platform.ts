/**
 * ASTROLABE — Platform administration read model (§8E).
 *
 * Pure-ish aggregation over configuration the process already holds: release
 * identity, environment separation, durable-persistence mode, async-worker
 * state, SQLite backup status, configured-secret booleans, audit integrity and
 * the RBAC matrix. The only I/O is a `stat` of the database file.
 *
 * It never returns a secret value, an absolute database path or a stack trace.
 * Release history lives in git and the container registry, so this reports the
 * CURRENT release honestly instead of inventing a changelog.
 */

import { stat } from "node:fs/promises";
import { basename, resolve } from "node:path";
import { PERMISSIONS, type Resource } from "@/lib/privacy/access";
import { auditCount, verifyChain } from "@/lib/privacy/audit";
import { getDurableBackend } from "@/lib/persistence/durable";
import { executionSnapshot } from "@/lib/execution/queue";
import { isSsoEnabled } from "@/lib/auth/federation";
import { config } from "@/lib/config";
import { CORPUS_VERSION, ENGINE_VERSION, PACK_VERSION } from "@/lib/data/pack";

export interface PlatformSnapshot {
  release: {
    name: string;
    version: string;
    engineVersion: string;
    packVersion: string;
    corpusVersion: string;
    gitSha: string;
  };
  environment: {
    nodeEnv: string;
    isProduction: boolean;
    persistence: string;
    asyncWorker: boolean;
    clock: "live" | "frozen_demo";
    siteUrl: string;
  };
  database: {
    kind: "sqlite" | "external" | "none";
    file: string | null;
    exists: boolean;
    sizeBytes: number | null;
    modifiedAt: string | null;
  };
  secretsConfigured: {
    sessionSecret: boolean;
    adminToken: boolean;
    judgeKey: boolean;
    webhookSecret: boolean;
    sso: boolean;
  };
  audit: {
    rows: number;
    chainValid: boolean;
    brokenAt: number | null;
  };
  access: {
    roles: string[];
    resources: Resource[];
    matrix: Record<string, string[]>;
  };
}

async function databaseStatus(): Promise<PlatformSnapshot["database"]> {
  const url = config.databaseUrl;
  if (!url) return { kind: "none", file: null, exists: false, sizeBytes: null, modifiedAt: null };
  if (!url.startsWith("file:")) {
    // A server database (Postgres): report the kind, never the connection string.
    return { kind: "external", file: null, exists: true, sizeBytes: null, modifiedAt: null };
  }
  const raw = url.slice("file:".length);
  // Prisma resolves a relative SQLite path against prisma/schema.prisma.
  const absolute = /^([A-Za-z]:[\\/]|\/)/.test(raw) ? raw : resolve(process.cwd(), "prisma", raw);
  try {
    const info = await stat(absolute);
    return {
      kind: "sqlite",
      file: basename(absolute),
      exists: true,
      sizeBytes: info.size,
      modifiedAt: info.mtime.toISOString(),
    };
  } catch {
    return {
      kind: "sqlite",
      file: basename(absolute),
      exists: false,
      sizeBytes: null,
      modifiedAt: null,
    };
  }
}

export async function buildPlatformSnapshot(): Promise<PlatformSnapshot> {
  const chain = verifyChain();
  return {
    release: {
      name: "ASTROLABE",
      version: config.version,
      engineVersion: ENGINE_VERSION,
      packVersion: PACK_VERSION,
      corpusVersion: CORPUS_VERSION,
      gitSha: process.env.ASTROLABE_GIT_SHA ?? "prototype",
    },
    environment: {
      nodeEnv: config.nodeEnv,
      isProduction: config.isProd,
      persistence: getDurableBackend().name,
      asyncWorker: executionSnapshot().worker.running,
      clock: process.env.ASTROLABE_LIVE_CLOCK === "1" ? "live" : "frozen_demo",
      siteUrl: process.env.SITE_URL ?? "https://astrolabe.svalley.tech",
    },
    database: await databaseStatus(),
    secretsConfigured: {
      sessionSecret: Boolean(process.env.SESSION_SECRET),
      adminToken: Boolean(process.env.ASTROLABE_ADMIN_TOKEN),
      judgeKey: Boolean(process.env.ASTROLABE_JUDGE_KEY),
      webhookSecret: Boolean(process.env.ASTROLABE_WEBHOOK_SECRET),
      sso: isSsoEnabled(),
    },
    audit: { rows: auditCount(), chainValid: chain.valid, brokenAt: chain.brokenAt },
    access: {
      roles: ["employee", "hrbp", "manager", "service_owner", "admin", "judge"],
      resources: Object.keys(PERMISSIONS) as Resource[],
      matrix: PERMISSIONS as unknown as Record<string, string[]>,
    },
  };
}
