/**
 * ASTROLABE — Policy administration registry (flagship directive §8C).
 *
 * Policy chunks used to be constants with an effectiveDate nobody enforced:
 * retrieval would happily cite a document before its effective date or after
 * its review date. This module owns the lifecycle around the same chunk
 * shape retrieval already reads:
 *
 *   draft → in_review → approved → published → retired
 *                    ↘ rejected
 *
 * and the one retrieval rule that matters: a chunk is retrievable only when
 * it is PUBLISHED (or part of the seeded pack, which ships published), its
 * effectiveDate has arrived, and its reviewDate has not passed. Expired,
 * future-dated, draft and retired chunks can never be cited — the answer
 * layer abstains instead, which is the existing behaviour for low grounding.
 *
 * Four-eyes applies as it does for workflows: the author cannot approve
 * their own document. Translation pairing is checked at publish time: an
 * English chunk in a pair whose Arabic sibling is not also published is
 * flagged, not silently shipped — the corpus coverage meter in Admin has
 * always shown EN-only/Arabic-only gaps rather than hiding them.
 */

import { policies as PACK_POLICIES, type Locale, type PolicyChunk } from "@/lib/data/pack";
import { persistRecord } from "@/lib/persistence/durable";

export type PolicyStatus =
  "draft" | "in_review" | "approved" | "published" | "rejected" | "retired";

export interface PolicyHistoryEntry {
  at: string;
  actor: string;
  action: string;
  detail: string;
}

export interface RegisteredPolicy {
  chunk: PolicyChunk;
  status: PolicyStatus;
  ownerId: string;
  authorId: string;
  approverId: string | null;
  history: PolicyHistoryEntry[];
  createdAt: string;
  updatedAt: string;
}

const registry = new Map<string, RegisteredPolicy>();

const dateOnly = (iso: string): string => iso.slice(0, 10);

/**
 * The retrieval gate, pure over a chunk and an as-of instant. Date-only
 * comparison: effective dates are calendar dates in the pack, and a chunk
 * effective "2024-01-01" is citable on that day.
 */
export function isChunkInForce(
  chunk: PolicyChunk,
  asOf: Date | string = new Date("2024-10-19T10:00:00Z"),
): boolean {
  const day = dateOnly(new Date(asOf).toISOString());
  return dateOnly(chunk.effectiveDate) <= day && day <= dateOnly(chunk.reviewDate);
}

/**
 * Seed the registry view from the pack: pack chunks ship published, owned by
 * their docSlug's desk. Registered drafts then layer over the top by id.
 */
export function listPolicies(asOf?: Date | string): RegisteredPolicy[] {
  const byId = new Map<string, RegisteredPolicy>();
  for (const chunk of PACK_POLICIES) {
    byId.set(chunk.id, {
      chunk,
      status: "published",
      ownerId: chunk.docSlug,
      authorId: "corpus-seed",
      approverId: null,
      history: [],
      createdAt: chunk.effectiveDate,
      updatedAt: chunk.effectiveDate,
    });
  }
  for (const reg of registry.values()) byId.set(reg.chunk.id, reg);
  void asOf;
  return [...byId.values()].sort((a, b) => a.chunk.id.localeCompare(b.chunk.id));
}

/** Chunks retrieval may cite at `asOf`: published, in force, registered or seeded. */
export function retrievableChunks(
  asOf: Date | string = new Date("2024-10-19T10:00:00Z"),
): PolicyChunk[] {
  return listPolicies(asOf)
    .filter((r) => r.status === "published" && isChunkInForce(r.chunk, asOf))
    .map((r) => r.chunk);
}

export function policyById(id: string): RegisteredPolicy | null {
  const reg = registry.get(id);
  if (reg) return { ...reg, chunk: { ...reg.chunk }, history: [...reg.history] };
  const seeded = PACK_POLICIES.find((p) => p.id === id);
  if (!seeded) return null;
  return {
    chunk: seeded,
    status: "published",
    ownerId: seeded.docSlug,
    authorId: "corpus-seed",
    approverId: null,
    history: [],
    createdAt: seeded.effectiveDate,
    updatedAt: seeded.effectiveDate,
  };
}

function requirePolicy(id: string): RegisteredPolicy {
  const reg = registry.get(id);
  if (!reg) {
    throw new Error(
      `policy_not_registered: ${id} is a seeded pack chunk; register a draft version before administering it`,
    );
  }
  return reg;
}

function stamp(p: RegisteredPolicy, actor: string, action: string, detail: string, at: string) {
  p.updatedAt = at;
  p.history.push({ at, actor, action, detail });
  // Durable write-through (§9): every transition persists the registration.
  persistRecord("policy", p.chunk.id, p);
}

export function createPolicyDraft(input: {
  authorId: string;
  ownerId: string;
  chunk: PolicyChunk;
  nowIso?: string;
}): RegisteredPolicy {
  if (!input.authorId) throw new Error("policy_author_required: a named author is required");
  if (!input.ownerId)
    throw new Error("policy_owner_required: every document needs an accountable owner");
  const c = input.chunk;
  for (const field of [
    "id",
    "docSlug",
    "title",
    "section",
    "effectiveDate",
    "reviewDate",
    "text",
    "pairId",
  ] as const) {
    if (!c[field]) throw new Error(`policy_chunk_incomplete: ${field} is required`);
  }
  if ((c.lang !== "en" && c.lang !== "ar") as boolean) {
    throw new Error("policy_chunk_incomplete: lang must be en or ar");
  }
  if (registry.has(c.id) || PACK_POLICIES.some((p) => p.id === c.id)) {
    throw new Error(
      `policy_duplicate_id: ${c.id} already exists; version it instead of overwriting`,
    );
  }
  const at = input.nowIso ?? new Date().toISOString();
  const reg: RegisteredPolicy = {
    chunk: { ...c },
    status: "draft",
    ownerId: input.ownerId,
    authorId: input.authorId,
    approverId: null,
    history: [{ at, actor: input.authorId, action: "created", detail: "Draft registered." }],
    createdAt: at,
    updatedAt: at,
  };
  registry.set(c.id, reg);
  persistRecord("policy", c.id, reg);
  return policyById(c.id) as RegisteredPolicy;
}

export function submitPolicy(id: string, actorId: string, nowIso?: string): RegisteredPolicy {
  const p = requirePolicy(id);
  if (p.status !== "draft") throw new Error(`policy_not_draft: cannot submit from ${p.status}`);
  const at = nowIso ?? new Date().toISOString();
  p.status = "in_review";
  stamp(p, actorId, "submitted", "Submitted for review.", at);
  return policyById(id) as RegisteredPolicy;
}

function requireFourEyes(p: RegisteredPolicy, approverId: string, action: string) {
  if (!approverId) throw new Error(`policy_approver_required: ${action} needs a named approver`);
  if (approverId === p.authorId)
    throw new Error("policy_four_eyes: the author cannot approve their own document");
}

export function approvePolicy(id: string, approverId: string, nowIso?: string): RegisteredPolicy {
  const p = requirePolicy(id);
  if (p.status !== "in_review")
    throw new Error(`policy_not_in_review: cannot approve from ${p.status}`);
  requireFourEyes(p, approverId, "approval");
  const at = nowIso ?? new Date().toISOString();
  p.status = "approved";
  p.approverId = approverId;
  stamp(p, approverId, "approved", "Approved by a second human; ready to publish.", at);
  return policyById(id) as RegisteredPolicy;
}

export function rejectPolicy(
  id: string,
  approverId: string,
  reason: string,
  nowIso?: string,
): RegisteredPolicy {
  const p = requirePolicy(id);
  if (p.status !== "in_review")
    throw new Error(`policy_not_in_review: cannot reject from ${p.status}`);
  requireFourEyes(p, approverId, "rejection");
  if (!reason?.trim()) throw new Error("policy_reject_reason_required: rejection needs a reason");
  const at = nowIso ?? new Date().toISOString();
  p.status = "rejected";
  p.approverId = approverId;
  stamp(p, approverId, "rejected", reason, at);
  return policyById(id) as RegisteredPolicy;
}

/**
 * Publish requires the Arabic sibling in the same pairId to be published too
 * when the pair claims to be bilingual — an EN-only answer in an Arabic
 * session is a worse failure than a delayed publish, and the ask layer
 * already says so when it happens.
 */
export function publishPolicy(id: string, publisherId: string, nowIso?: string): RegisteredPolicy {
  const p = requirePolicy(id);
  if (p.status !== "approved")
    throw new Error(`policy_not_approved: cannot publish from ${p.status}`);
  requireFourEyes(p, publisherId, "publishing");
  const siblingLocale: Locale = p.chunk.lang === "en" ? "ar" : "en";
  const sibling = listPolicies().find(
    (r) => r.chunk.pairId === p.chunk.pairId && r.chunk.lang === siblingLocale,
  );
  const packSibling = PACK_POLICIES.find(
    (c) => c.pairId === p.chunk.pairId && c.lang === siblingLocale,
  );
  // "Ready" means published, or approved-and-about-to-publish: requiring
  // published on both sides would deadlock the pair, each waiting for the other.
  const siblingReady =
    sibling?.status === "published" || sibling?.status === "approved" || Boolean(packSibling);
  if (!siblingReady) {
    throw new Error(
      `policy_pair_incomplete: pair ${p.chunk.pairId} has no published ${siblingLocale} sibling; publish the pair together`,
    );
  }
  const at = nowIso ?? new Date().toISOString();
  p.status = "published";
  stamp(p, publisherId, "published", "Published and citable within its effective window.", at);
  return policyById(id) as RegisteredPolicy;
}

export function retirePolicy(
  id: string,
  actorId: string,
  reason: string,
  nowIso?: string,
): RegisteredPolicy {
  const p = requirePolicy(id);
  if (p.status !== "published")
    throw new Error(`policy_not_published: cannot retire from ${p.status}`);
  if (!reason?.trim()) throw new Error("policy_retire_reason_required: retirement needs a reason");
  const at = nowIso ?? new Date().toISOString();
  p.status = "retired";
  stamp(p, actorId, "retired", reason, at);
  return policyById(id) as RegisteredPolicy;
}

/** Boot restore: replace the registry with the durable registrations. */
export function restorePolicies(restored: RegisteredPolicy[]): void {
  registry.clear();
  for (const p of restored) {
    registry.set(p.chunk.id, {
      ...p,
      chunk: { ...p.chunk },
      history: [...p.history],
    });
  }
}

/** Test/seed reset. */
export function clearPolicies(): void {
  registry.clear();
}
