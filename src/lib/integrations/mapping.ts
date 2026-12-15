/**
 * ASTROLABE — external identifier mapping and source-of-truth resolution
 * (enterprise directive §4 and §9).
 *
 * Two problems, one module:
 *
 *  1. IDENTIFIERS. An external system knows a person as "EMP-88213"; this
 *     platform knows them as "E-1042". The mapping between the two is
 *     explicit, reversible, and keeps the external reference attached to the
 *     record for the whole of its life. The external id never becomes the
 *     internal one — not even temporarily.
 *
 *  2. CONFLICTS. Two systems will disagree. The rule is not "newest wins":
 *     it is "the owner wins, and within the owner the newer observation
 *     wins". A stale HRIS record must never overwrite fresh identity data,
 *     and ASTROLABE's own derived state must never be overwritten at all.
 *
 * Both are pure and testable; the connector framework calls them.
 */

import {
  FIELD_OWNERSHIP,
  contractClassification,
  strictestClassification,
  validateCanonical,
  type CanonicalKind,
  type Classification,
  type ExternalRef,
  type SystemKind,
} from "./contracts";
import { persistRecord } from "@/lib/persistence/durable";

/* ============================================================
   External identifier map
   ============================================================ */

export interface IdentifierBinding {
  /** ASTROLABE's canonical id. */
  canonicalId: string;
  /** The system that issued the external id. */
  system: string;
  /** The id the external system uses. */
  externalId: string;
  /** Whether the external system is the source of truth for this record. */
  sourceOfTruth: boolean;
  /** When the binding was first seen. */
  firstSeenAt: string;
  /** When the external record was last observed. */
  lastSeenAt: string;
}

export interface IdentifierMapSnapshot {
  size: number;
  bindings: IdentifierBinding[];
}

const bindings = new Map<string, IdentifierBinding>();

/**
 * Bindings are keyed by tenant first. This deployment runs as one tenant
 * ("default"), but the key shape is what keeps two tenants' identical
 * external ids from ever resolving to each other's records.
 */
function key(tenantId: string, system: string, externalId: string): string {
  return `${tenantId}:${system}:${externalId}`;
}

/**
 * Bind an external id to a canonical id, or confirm the existing binding.
 *
 * Two systems claiming the same external id for different canonical records
 * is a genuine conflict, not something to paper over: it means one of the
 * two systems is wrong about an identity. The binding is refused and the
 * caller is told, so a human can reconcile it.
 */
export function bindExternalId(input: {
  canonicalId: string;
  system: string;
  externalId: string;
  sourceOfTruth?: boolean;
  now?: string;
  tenantId?: string;
}): { ok: true; binding: IdentifierBinding } | { ok: false; reason: string } {
  const now = input.now ?? new Date().toISOString();
  const tenantId = input.tenantId ?? "default";
  const k = key(tenantId, input.system, input.externalId);
  const existing = bindings.get(k);
  if (existing && existing.canonicalId !== input.canonicalId) {
    return {
      ok: false,
      reason: `external id ${input.externalId} in ${input.system} is already bound to ${existing.canonicalId}`,
    };
  }
  const binding: IdentifierBinding = existing
    ? {
        ...existing,
        sourceOfTruth: input.sourceOfTruth ?? existing.sourceOfTruth,
        lastSeenAt: now,
      }
    : {
        canonicalId: input.canonicalId,
        system: input.system,
        externalId: input.externalId,
        sourceOfTruth: input.sourceOfTruth ?? false,
        firstSeenAt: now,
        lastSeenAt: now,
      };
  bindings.set(k, binding);
  persistRecord("identifier_binding", k, binding);
  return { ok: true, binding };
}

/** The canonical id an external id resolves to. */
export function resolveExternalId(
  system: string,
  externalId: string,
  tenantId = "default",
): string | null {
  return bindings.get(key(tenantId, system, externalId))?.canonicalId ?? null;
}

/** Every external reference attached to a canonical record. */
export function externalRefsFor(canonicalId: string, tenantId = "default"): ExternalRef[] {
  return [...bindings.entries()]
    .filter(([k]) => k.startsWith(`${tenantId}:`))
    .map(([, b]) => b)
    .filter((b) => b.canonicalId === canonicalId)
    .map((b) => ({
      system: b.system,
      externalId: b.externalId,
      sourceOfTruth: b.sourceOfTruth,
      observedAt: b.lastSeenAt,
    }));
}

/** Which external system is the source of truth for a canonical record. */
export function sourceOfTruthSystem(canonicalId: string): string | null {
  const truth = [...bindings.values()].find(
    (b) => b.canonicalId === canonicalId && b.sourceOfTruth,
  );
  return truth?.system ?? null;
}

export function identifierMapSnapshot(): IdentifierMapSnapshot {
  return { size: bindings.size, bindings: [...bindings.values()] };
}

export function clearIdentifierMap(): void {
  bindings.clear();
}

/** Boot restore: replay durable bindings under their tenant-qualified keys. */
export function restoreIdentifierBindings(
  rows: { key: string; payload: IdentifierBinding }[],
): number {
  for (const row of rows) {
    if (!row || typeof row.key !== "string" || !row.payload) continue;
    bindings.set(row.key, row.payload);
  }
  return bindings.size;
}

/* ============================================================
   Source-of-truth resolution
   ============================================================ */

export interface FieldValue {
  value: unknown;
  /** The system that supplied it. */
  system: string;
  /** When it was observed. */
  observedAt: string;
}

export interface ResolutionOutcome {
  value: unknown;
  /** Which system's value was kept. */
  keptFrom: string;
  /** Which system's value was refused, and why. */
  refused: { system: string; reason: string }[];
}

/**
 * Decide which value survives when two systems disagree about a field.
 *
 * The rule, in order:
 *   1. If the field's owner is ASTROLABE, nothing overwrites it. ASTROLABE's
 *      derived state is not a copy of anybody's truth.
 *   2. If only one system supplied a value, it survives.
 *   3. If the incoming system is not the field's owner, and the owner has
 *      already supplied a value, the owner's value stays — even if the
 *      incoming one is newer. A stale authoritative record must not win
 *      because it arrived late; the reconciliation job is what fixes a
 *      genuine disagreement, not the arrival order.
 *   4. Within the owner, the newer observation wins.
 */
export function resolveField(
  kind: CanonicalKind,
  field: string,
  current: FieldValue | null,
  incoming: FieldValue,
): ResolutionOutcome {
  const spec = FIELD_OWNERSHIP[kind].find((f) => f.field === field);
  if (!spec) {
    return {
      value: incoming.value,
      keptFrom: incoming.system,
      refused: [
        {
          system: incoming.system,
          reason: "field is not in the contract; accepted as-is and flagged for mapping review",
        },
      ],
    };
  }

  if (spec.owner === "astrolabe") {
    if (!current) {
      return { value: incoming.value, keptFrom: incoming.system, refused: [] };
    }
    return {
      value: current.value,
      keptFrom: current.system,
      refused: [{ system: incoming.system, reason: "ASTROLabe owns this field" }],
    };
  }

  if (!current) {
    return { value: incoming.value, keptFrom: incoming.system, refused: [] };
  }

  if (current.system !== incoming.system) {
    const ownerIsCurrent = current.system === spec.owner;
    const ownerIsIncoming = incoming.system === spec.owner;
    if (ownerIsCurrent && !ownerIsIncoming) {
      return {
        value: current.value,
        keptFrom: current.system,
        refused: [
          {
            system: incoming.system,
            reason: `${spec.owner} owns this field; ${incoming.system} does not`,
          },
        ],
      };
    }
    if (ownerIsIncoming && !ownerIsCurrent) {
      return {
        value: incoming.value,
        keptFrom: incoming.system,
        refused: [
          {
            system: current.system,
            reason: `${spec.owner} owns this field; ${current.system} does not`,
          },
        ],
      };
    }
    // Neither is the declared owner: the newer observation wins, and the
    // disagreement is recorded for reconciliation.
    const newer = incoming.observedAt >= current.observedAt ? incoming : current;
    const loser = newer === incoming ? current : incoming;
    return {
      value: newer.value,
      keptFrom: newer.system,
      refused: [
        {
          system: loser.system,
          reason:
            "neither system is the declared owner; the newer observation was kept and the difference is queued for reconciliation",
        },
      ],
    };
  }

  if (incoming.observedAt >= current.observedAt) {
    return { value: incoming.value, keptFrom: incoming.system, refused: [] };
  }
  return {
    value: current.value,
    keptFrom: current.system,
    refused: [{ system: incoming.system, reason: "older observation from the same owner" }],
  };
}

/* ============================================================
   Mapping a raw payload into a canonical record
   ============================================================ */

export interface FieldMappingRule {
  /** The canonical field. */
  field: string;
  /** The path in the upstream payload, e.g. "worker.displayName" or "items[0].id". */
  from: string;
  /** An optional constant, used when the upstream has no such field. */
  constant?: unknown;
  /** Whether the value is left as a string. Numbers and booleans are not guessed. */
  asString?: boolean;
}

export interface ConnectorMapping {
  kind: CanonicalKind;
  /** The upstream path to the external id. */
  externalIdPath: string;
  /** The upstream path to the source system's own name, for reference. */
  externalSystem: string;
  rules: FieldMappingRule[];
  /** Whether this connector is the source of truth for the records it sends. */
  sourceOfTruth: boolean;
}

export interface MappingResult {
  ok: boolean;
  record: {
    kind: CanonicalKind;
    canonicalId: string;
    externalRefs: ExternalRef[];
    classification: Classification;
    observedAt: string;
    fields: Record<string, unknown>;
  } | null;
  issues: { field: string; detail: string }[];
}

/** Read a dotted path out of a payload. Array indices are supported. */
export function readPath(source: unknown, path: string): unknown {
  if (!path) return undefined;
  let cursor: unknown = source;
  for (const rawSegment of path.split(".")) {
    const segment = rawSegment.replace(/\[\d+\]$/, "");
    const indexMatch = rawSegment.match(/\[(\d+)\]$/);
    if (cursor === null || cursor === undefined) return undefined;
    if (typeof cursor !== "object") return undefined;
    cursor = (cursor as Record<string, unknown>)[segment];
    if (indexMatch && Array.isArray(cursor)) {
      cursor = cursor[Number(indexMatch[1])];
    } else if (indexMatch) {
      return undefined;
    }
  }
  return cursor;
}

/**
 * Translate an upstream payload into a canonical record.
 *
 * The canonical id is minted here — never taken from the payload — and the
 * upstream id is bound to it. A payload whose canonical id is already bound
 * to a different record is refused.
 */
export function mapToCanonical(
  mapping: ConnectorMapping,
  payload: unknown,
  options: { now?: string; canonicalIdFactory?: (externalId: string) => string } = {},
): MappingResult {
  const now = options.now ?? new Date().toISOString();
  const issues: { field: string; detail: string }[] = [];
  const externalId = readPath(payload, mapping.externalIdPath);

  if (typeof externalId !== "string" || externalId.length === 0) {
    return {
      ok: false,
      record: null,
      issues: [
        {
          field: mapping.externalIdPath,
          detail: "The payload carries no external id, so it cannot be identified or reconciled.",
        },
      ],
    };
  }

  const factory = options.canonicalIdFactory ?? defaultCanonicalId;
  const canonicalId = factory(externalId);
  const bound = bindExternalId({
    canonicalId,
    system: mapping.externalSystem,
    externalId,
    sourceOfTruth: mapping.sourceOfTruth,
    now,
  });
  if (!bound.ok) {
    return { ok: false, record: null, issues: [{ field: "externalRefs", detail: bound.reason }] };
  }

  const fields: Record<string, unknown> = {};
  for (const rule of mapping.rules) {
    const raw = rule.constant !== undefined ? rule.constant : readPath(payload, rule.from);
    if (raw === undefined) {
      issues.push({ field: rule.field, detail: `no value at "${rule.from}"` });
      continue;
    }
    fields[rule.field] = rule.asString ? String(raw) : raw;
  }

  const classification = contractClassification(mapping.kind);
  const record = {
    kind: mapping.kind,
    canonicalId,
    externalRefs: externalRefsFor(canonicalId),
    classification,
    observedAt: now,
    fields,
  };

  const validation = validateCanonical(mapping.kind, record);
  if (!validation.ok) {
    return {
      ok: false,
      record,
      issues: validation.issues.map((i) => ({ field: i.field, detail: i.detail })),
    };
  }

  return { ok: true, record, issues };
}

/**
 * The default canonical id: derived from the external id but unmistakably
 * ours, so an external id can never be mistaken for an internal one.
 */
export function defaultCanonicalId(externalId: string): string {
  let hash = 0;
  for (let i = 0; i < externalId.length; i++) {
    hash = (hash * 31 + externalId.charCodeAt(i)) >>> 0;
  }
  return `ast-${hash.toString(36).padStart(7, "0")}-${externalId.length.toString(36)}`;
}

/**
 * The classification a record must carry, given the fields it holds. A
 * caller cannot under-declare: the strictest field wins.
 */
export function classificationFor(
  kind: CanonicalKind,
  fields: Record<string, unknown>,
): Classification {
  return FIELD_OWNERSHIP[kind].reduce<Classification>((acc, spec) => {
    if (fields[spec.field] === undefined) return acc;
    return strictestClassification(acc, spec.classification);
  }, "internal");
}

/** The systems that may be declared as the owner of a field. */
export function knownSystems(): SystemKind[] {
  return Array.from(
    new Set(
      Object.values(FIELD_OWNERSHIP)
        .flat()
        .map((spec) => spec.owner)
        .filter((o): o is SystemKind => typeof o === "string"),
    ),
  );
}
