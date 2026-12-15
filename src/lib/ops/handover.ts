/**
 * ASTROLABE — Handover record (§9, Handover Centre).
 *
 * The client administrator's own handover state: who fills each ownership
 * role, which training items were completed, and who signed off each
 * acceptance checklist item. It used to live in this browser's localStorage,
 * which made "signed off" a claim about one browser rather than about the
 * platform. Here it is server state, written through the durable seam like
 * every other store, so it survives a restart and is the same for every
 * administrator.
 *
 * Validation is deliberately strict about what a sign-off means: an item is
 * either done with a named signer and a timestamp, or it is not done. The
 * server assigns the timestamp; a client cannot back-date a sign-off.
 */

import { persistRecord } from "@/lib/persistence/durable";

export interface HandoverSignOff {
  done: boolean;
  by: string;
  at: string | null;
}

export interface HandoverRecord {
  roster: Record<string, string>;
  training: Record<string, boolean>;
  checklist: Record<string, HandoverSignOff>;
  updatedAt: string | null;
  updatedBy: string | null;
}

const EMPTY: HandoverRecord = {
  roster: {},
  training: {},
  checklist: {},
  updatedAt: null,
  updatedBy: null,
};

let current: HandoverRecord = { ...EMPTY };

export function handoverRecord(): HandoverRecord {
  return {
    roster: { ...current.roster },
    training: { ...current.training },
    checklist: Object.fromEntries(Object.entries(current.checklist).map(([k, v]) => [k, { ...v }])),
    updatedAt: current.updatedAt,
    updatedBy: current.updatedBy,
  };
}

export interface HandoverPatch {
  roster?: Record<string, string>;
  training?: Record<string, boolean>;
  checklist?: Record<string, boolean>;
}

function stringMap(input: unknown, field: string): Record<string, string> {
  if (input === undefined) return {};
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error(`${field} must be an object of string values`);
  }
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (typeof v !== "string") throw new Error(`${field}.${k} must be a string`);
    out[k.slice(0, 64)] = v.slice(0, 200);
  }
  return out;
}

function boolMap(input: unknown, field: string): Record<string, boolean> {
  if (input === undefined) return {};
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error(`${field} must be an object of boolean values`);
  }
  const out: Record<string, boolean> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (typeof v !== "boolean") throw new Error(`${field}.${k} must be a boolean`);
    out[k.slice(0, 64)] = v;
  }
  return out;
}

/**
 * Merge a patch into the record. `actor` is the signed-in administrator, and
 * the server stamps the time: a sign-off records who claimed it and when the
 * server agreed, not when the browser said so.
 */
export function applyHandoverPatch(patch: HandoverPatch, actor: string): HandoverRecord {
  const roster = stringMap(patch.roster, "roster");
  const training = boolMap(patch.training, "training");
  const checklist = boolMap(patch.checklist, "checklist");
  const at = new Date().toISOString();

  const nextChecklist: Record<string, HandoverSignOff> = { ...current.checklist };
  for (const [id, done] of Object.entries(checklist)) {
    nextChecklist[id] = done ? { done: true, by: actor, at } : { done: false, by: actor, at: null };
  }

  current = {
    roster: { ...current.roster, ...roster },
    training: { ...current.training, ...training },
    checklist: nextChecklist,
    updatedAt: at,
    updatedBy: actor,
  };
  persistRecord("handover", "record", current);
  return handoverRecord();
}

/** Boot restore from the durable backend. */
export function restoreHandoverRecord(restored: HandoverRecord | null | undefined): void {
  if (!restored) {
    current = { ...EMPTY };
    return;
  }
  current = {
    roster: restored.roster ?? {},
    training: restored.training ?? {},
    checklist: restored.checklist ?? {},
    updatedAt: restored.updatedAt ?? null,
    updatedBy: restored.updatedBy ?? null,
  };
}

export function clearHandoverForTesting(): void {
  current = { ...EMPTY };
}
