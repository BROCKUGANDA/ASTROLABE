/**
 * ASTROLABE — canonical data contracts (enterprise directive §4).
 *
 * The point of this module is that no external system is allowed to become
 * ASTROLABE's shape. Every inbound record is translated into one of the
 * canonical kinds below before it is allowed near the engine, and every
 * canonical record keeps the external reference it came from.
 *
 * Three rules are encoded here rather than left to prose:
 *
 *  1. AN EXTERNAL ID IS NEVER THE INTERNAL ID. A canonical record carries
 *     `externalRefs` — the system it came from and the id it has there. The
 *     canonical id is ASTROLABE's own and stays stable even when the source
 *     system renumbers its people.
 *
 *  2. FIELD OWNERSHIP IS EXPLICIT. For every field there is one owning
 *     system, a precedence, a classification, a permitted processing purpose
 *     and a sync direction. "Who owns this field" is a lookup, not a debate.
 *
 *  3. INBOUND DATA IS VALIDATED BEFORE IT IS ADMITTED. A payload that does
 *     not satisfy its contract is rejected with a reason, not quietly
 *     repaired.
 *
 * What is implemented here: the contracts, the field registry, and the
 * validator. What is NOT here: the mappings for any particular vendor — those
 * are configuration, supplied by whoever connects the system, and they are
 * validated against the field registry before they are used.
 */

export type CanonicalKind =
  | "employee"
  | "org_unit"
  | "service_request"
  | "journey_milestone"
  | "policy_document"
  | "training_record"
  | "notification"
  | "integration_event";

/** The systems a field can be owned by. Generic by design — no vendor names. */
export type SystemKind =
  | "astrolabe"
  | "employee"
  | "identity_provider"
  | "hris"
  | "itsm"
  | "hsm"
  | "lms"
  | "document_repository"
  | "email"
  | "calendar"
  | "analytics";

/** How sensitive a field is. Drives masking, export rules and audit. */
export type Classification = "internal" | "confidential" | "restricted";

/** Which way a field may travel. */
export type SyncDirection = "inbound" | "outbound" | "bidirectional" | "none";

export interface FieldOwnership {
  /** The canonical field name. */
  field: string;
  /**
   * The type of the value. Registry fields are strings unless a kind says
   * otherwise; the type is what lets admission reject a number where a name
   * belongs.
   */
  type?: "string" | "boolean" | "number";
  /** The system that owns the truth for this field. */
  owner: SystemKind;
  /**
   * Precedence when two systems disagree. Higher wins. ASTROLABE's own
   * derived values sit above the systems, because they are computed from
   * admitted events rather than copied from anywhere.
   */
  precedence: number;
  classification: Classification;
  syncDirection: SyncDirection;
  /** The processing purposes this field may be used for. */
  purposes: string[];
  /** How fresh the value is expected to be, and how it is derived. */
  freshness: string;
  /** Whether the field is required on a canonical record. */
  required: boolean;
}

/**
 * The field registry.
 *
 * Precedence bands, so the numbers mean something:
 *   100 — derived inside ASTROLABE from admitted events (the journey band,
 *          the step state, the owner). Nothing upstream overwrites these.
 *    80 — the system of record for the person (identity provider for the
 *          identity, HRIS for the employment record).
 *    60 — a workflow system's opinion of the same fact (ITSM's ticket state
 *          for a request ASTROLABE also tracks).
 *    40 — a learning or document system's copy of a training record.
 */
export const FIELD_OWNERSHIP: Record<CanonicalKind, FieldOwnership[]> = {
  employee: [
    {
      field: "canonicalId",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["identification", "journey_navigation"],
      freshness: "Assigned once; stable for the life of the record.",
      required: true,
    },
    {
      field: "externalRefs",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["integration_reconciliation"],
      freshness: "Updated on every inbound delivery.",
      required: true,
    },
    {
      field: "displayName",
      owner: "identity_provider",
      precedence: 80,
      classification: "confidential",
      syncDirection: "inbound",
      purposes: ["journey_navigation", "service_delivery"],
      freshness: "On every sign-in and every HRIS delta.",
      required: true,
    },
    {
      field: "jobTitle",
      owner: "hris",
      precedence: 80,
      classification: "confidential",
      syncDirection: "inbound",
      purposes: ["service_delivery"],
      freshness: "On every HRIS delta.",
      required: false,
    },
    {
      field: "orgUnitId",
      owner: "hris",
      precedence: 80,
      classification: "confidential",
      syncDirection: "inbound",
      purposes: ["routing", "aggregate_reporting"],
      freshness: "On every HRIS delta.",
      required: true,
    },
    {
      field: "managerId",
      owner: "hris",
      precedence: 80,
      classification: "confidential",
      syncDirection: "inbound",
      purposes: ["routing", "escalation"],
      freshness: "On every HRIS delta.",
      required: false,
    },
    {
      field: "location",
      owner: "hris",
      precedence: 80,
      classification: "confidential",
      syncDirection: "inbound",
      purposes: ["routing", "working_hours"],
      freshness: "On every HRIS delta.",
      required: true,
    },
    {
      field: "employmentStatus",
      owner: "hris",
      precedence: 80,
      classification: "restricted",
      syncDirection: "inbound",
      purposes: ["access_control", "deprovisioning"],
      freshness: "On every HRIS delta; the last word on access.",
      required: true,
    },
    {
      field: "email",
      owner: "identity_provider",
      precedence: 80,
      classification: "confidential",
      syncDirection: "inbound",
      purposes: ["service_delivery"],
      freshness: "On every sign-in.",
      required: false,
    },
  ],
  org_unit: [
    {
      field: "canonicalId",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["routing"],
      freshness: "Assigned once.",
      required: true,
    },
    {
      field: "externalRefs",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["integration_reconciliation"],
      freshness: "Updated on every inbound delivery.",
      required: true,
    },
    {
      field: "name",
      owner: "hris",
      precedence: 80,
      classification: "internal",
      syncDirection: "inbound",
      purposes: ["routing"],
      freshness: "On every HRIS delta.",
      required: true,
    },
    {
      field: "parentOrgUnitId",
      owner: "hris",
      precedence: 80,
      classification: "internal",
      syncDirection: "inbound",
      purposes: ["routing"],
      freshness: "On every HRIS delta.",
      required: true,
    },
    {
      field: "location",
      owner: "hris",
      precedence: 80,
      classification: "internal",
      syncDirection: "inbound",
      purposes: ["routing"],
      freshness: "On every HRIS delta.",
      required: false,
    },
  ],
  service_request: [
    {
      field: "canonicalId",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["identification"],
      freshness: "Assigned once; never the external ticket id.",
      required: true,
    },
    {
      field: "externalRefs",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["integration_reconciliation"],
      freshness: "Updated on every delivery.",
      required: true,
    },
    {
      field: "employeeId",
      owner: "astrolabe",
      precedence: 100,
      classification: "confidential",
      syncDirection: "none",
      purposes: ["service_delivery"],
      freshness: "Fixed at creation.",
      required: true,
    },
    {
      field: "category",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["routing"],
      freshness: "Fixed at creation.",
      required: true,
    },
    {
      field: "status",
      owner: "itsm",
      precedence: 60,
      classification: "internal",
      syncDirection: "bidirectional",
      purposes: ["service_delivery"],
      freshness: "Webhook-first, reconciled on a schedule.",
      required: true,
    },
    {
      field: "ownerOrgUnitId",
      owner: "itsm",
      precedence: 60,
      classification: "internal",
      syncDirection: "inbound",
      purposes: ["routing"],
      freshness: "Webhook-first, reconciled on a schedule.",
      required: false,
    },
    {
      field: "summary",
      owner: "employee",
      precedence: 100,
      classification: "confidential",
      syncDirection: "outbound",
      purposes: ["service_delivery"],
      freshness: "Written once by the employee; not overwritten by a system.",
      required: true,
    },
  ],
  journey_milestone: [
    {
      field: "canonicalId",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["identification"],
      freshness: "Assigned once.",
      required: true,
    },
    {
      field: "employeeId",
      owner: "astrolabe",
      precedence: 100,
      classification: "confidential",
      syncDirection: "none",
      purposes: ["journey_navigation"],
      freshness: "Fixed at creation.",
      required: true,
    },
    {
      field: "stepKey",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["journey_navigation"],
      freshness: "Fixed at creation.",
      required: true,
    },
    {
      field: "state",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["journey_navigation"],
      freshness: "Derived from admitted events only.",
      required: true,
    },
    {
      field: "externalRefs",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["integration_reconciliation"],
      freshness: "Updated on every delivery.",
      required: true,
    },
  ],
  policy_document: [
    {
      field: "canonicalId",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["identification"],
      freshness: "Assigned once.",
      required: true,
    },
    {
      field: "externalRefs",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["integration_reconciliation"],
      freshness: "Updated on every delivery.",
      required: true,
    },
    {
      field: "title",
      owner: "document_repository",
      precedence: 80,
      classification: "internal",
      syncDirection: "inbound",
      purposes: ["policy_citation"],
      freshness: "On every document delta.",
      required: true,
    },
    {
      field: "body",
      owner: "document_repository",
      precedence: 80,
      classification: "confidential",
      syncDirection: "inbound",
      purposes: ["policy_citation"],
      freshness: "On every document delta.",
      required: true,
    },
    {
      field: "effectiveFrom",
      owner: "document_repository",
      precedence: 80,
      classification: "internal",
      syncDirection: "inbound",
      purposes: ["policy_citation"],
      freshness: "On every document delta.",
      required: true,
    },
  ],
  training_record: [
    {
      field: "canonicalId",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["identification"],
      freshness: "Assigned once.",
      required: true,
    },
    {
      field: "externalRefs",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["integration_reconciliation"],
      freshness: "Updated on every delivery.",
      required: true,
    },
    {
      field: "employeeId",
      owner: "astrolabe",
      precedence: 100,
      classification: "confidential",
      syncDirection: "none",
      purposes: ["journey_navigation"],
      freshness: "Fixed at creation.",
      required: true,
    },
    {
      field: "courseCode",
      owner: "lms",
      precedence: 60,
      classification: "internal",
      syncDirection: "inbound",
      purposes: ["journey_navigation"],
      freshness: "On every learning delta.",
      required: true,
    },
    {
      field: "completionState",
      owner: "lms",
      precedence: 60,
      classification: "internal",
      syncDirection: "inbound",
      purposes: ["journey_navigation"],
      freshness: "On every learning delta.",
      required: true,
    },
  ],
  notification: [
    {
      field: "canonicalId",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["identification"],
      freshness: "Assigned once.",
      required: true,
    },
    {
      field: "recipientId",
      owner: "astrolabe",
      precedence: 100,
      classification: "confidential",
      syncDirection: "none",
      purposes: ["service_delivery"],
      freshness: "Fixed at creation.",
      required: true,
    },
    {
      field: "channel",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "outbound",
      purposes: ["service_delivery"],
      freshness: "Written by ASTROLABE; delivery is confirmed on the dispatch record.",
      required: true,
    },
    {
      field: "body",
      owner: "astrolabe",
      precedence: 100,
      classification: "confidential",
      syncDirection: "outbound",
      purposes: ["service_delivery"],
      freshness: "Written once.",
      required: true,
    },
  ],
  integration_event: [
    {
      field: "eventId",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["identification", "traceability"],
      freshness: "Assigned once; derived deterministically for webhooks.",
      required: true,
    },
    {
      field: "eventType",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["routing"],
      freshness: "Assigned once.",
      required: true,
    },
    {
      field: "schemaVersion",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["compatibility"],
      freshness: "Assigned once.",
      required: true,
    },
    {
      field: "source",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["traceability"],
      freshness: "Assigned once.",
      required: true,
    },
    {
      field: "aggregateId",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["correlation"],
      freshness: "Assigned once.",
      required: true,
    },
    {
      field: "correlationId",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["traceability"],
      freshness: "Assigned once.",
      required: true,
    },
    {
      field: "causationId",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["traceability"],
      freshness: "Assigned once.",
      required: true,
    },
    {
      field: "tenantId",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["isolation"],
      freshness: "Assigned once.",
      required: true,
    },
    {
      field: "actor",
      owner: "astrolabe",
      precedence: 100,
      classification: "confidential",
      syncDirection: "none",
      purposes: ["audit", "accountability"],
      freshness: "Assigned once.",
      required: true,
    },
    {
      field: "payloadClassification",
      owner: "astrolabe",
      precedence: 100,
      classification: "internal",
      syncDirection: "none",
      purposes: ["policy_enforcement"],
      freshness: "Assigned once.",
      required: true,
    },
  ],
};

/** A reference to a record in an external system. */
export interface ExternalRef {
  /** The connector that delivered it. */
  system: string;
  /** The id the external system uses. Never ASTROLABE's internal id. */
  externalId: string;
  /** Whether the external system is the source of truth for this record. */
  sourceOfTruth: boolean;
  /** When it was last seen from the source. */
  observedAt: string;
}

/** The shape every canonical record shares. */
export interface CanonicalRecord {
  kind: CanonicalKind;
  canonicalId: string;
  externalRefs: ExternalRef[];
  /** The classification of the whole record, which is the strictest field. */
  classification: Classification;
  observedAt: string;
  fields: Record<string, unknown>;
}

/* ============================================================
   Validation
   ============================================================ */

export interface ValidationIssue {
  field: string;
  code:
    | "required"
    | "type"
    | "classification"
    | "unknown_field"
    | "external_refs";
  detail: string;
}

export interface ValidationResult {
  ok: boolean;
  issues: ValidationIssue[];
}

/** The classification order — a record is as sensitive as its worst field. */
const CLASSIFICATION_ORDER: Classification[] = ["internal", "confidential", "restricted"];

export function strictestClassification(a: Classification, b: Classification): Classification {
  return CLASSIFICATION_ORDER.indexOf(a) >= CLASSIFICATION_ORDER.indexOf(b) ? a : b;
}

function typeMatches(expected: "string" | "boolean" | "number", value: unknown): boolean {
  if (expected === "string") return typeof value === "string";
  if (expected === "boolean") return typeof value === "boolean";
  return typeof value === "number" && Number.isFinite(value);
}

/**
 * The fields a record carries around its payload: the canonical id and the
 * external references. They live on the record, not inside `fields`, so the
 * validator checks them there and skips them in the field loop.
 */
const ENVELOPE_FIELDS = new Set(["canonicalId", "externalRefs"]);

/**
 * Validate a payload against a canonical contract.
 *
 * The check is deliberately narrow: it verifies the shape, the required
 * fields, the classifications and that the external references are present.
 * It does not try to understand the values — that is the mapping's job, and a
 * mapping that produces a contract-valid payload has done its work.
 */
export function validateCanonical(
  kind: CanonicalKind,
  payload: {
    canonicalId?: unknown;
    externalRefs?: unknown;
    fields?: unknown;
    classification?: unknown;
  },
): ValidationResult {
  const contract = FIELD_OWNERSHIP[kind];
  const issues: ValidationIssue[] = [];

  if (typeof payload.canonicalId !== "string" || payload.canonicalId.length === 0) {
    issues.push({
      field: "canonicalId",
      code: "required",
      detail: "A canonical id is required and must be ASTROLABE's own.",
    });
  }

  // A kind that declares no external references (a notification ASTROLABE
  // wrote itself) needs none; a kind that declares them needs a valid one.
  const declaresRefs = contract.some((f) => f.field === "externalRefs");
  if (declaresRefs) {
    if (!Array.isArray(payload.externalRefs) || payload.externalRefs.length === 0) {
      issues.push({
        field: "externalRefs",
        code: "external_refs",
        detail:
          "At least one external reference is required: an inbound record without a source is not traceable.",
      });
    } else {
      for (const ref of payload.externalRefs as unknown[]) {
        const r = ref as Partial<ExternalRef>;
        if (!r || typeof r.system !== "string" || typeof r.externalId !== "string") {
          issues.push({
            field: "externalRefs",
            code: "external_refs",
            detail: "Each reference needs a system and an external id.",
          });
          break;
        }
      }
    }
  }

  const fields = (payload.fields ?? {}) as Record<string, unknown>;
  const known = new Set(contract.map((f) => f.field));

  for (const spec of contract) {
    if (ENVELOPE_FIELDS.has(spec.field)) continue;
    const value = fields[spec.field];
    if (value === undefined || value === null || value === "") {
      if (spec.required) {
        issues.push({
          field: spec.field,
          code: "required",
          detail: `Required by the ${kind} contract.`,
        });
      }
      continue;
    }
    const expected = spec.type ?? "string";
    if (!typeMatches(expected, value)) {
      issues.push({
        field: spec.field,
        code: "type",
        detail: `Expected ${expected}.`,
      });
    }
  }

  for (const key of Object.keys(fields)) {
    if (!known.has(key)) {
      issues.push({
        field: key,
        code: "unknown_field",
        detail: "Not part of the contract. Map it, or do not send it.",
      });
    }
  }

  const recordClassification = payload.classification;
  if (
    typeof recordClassification !== "string" ||
    !CLASSIFICATION_ORDER.includes(recordClassification as Classification)
  ) {
    issues.push({
      field: "classification",
      code: "classification",
      detail: `Must be one of ${CLASSIFICATION_ORDER.join(", ")}.`,
    });
  }

  return { ok: issues.length === 0, issues };
}

/**
 * The strictest classification a record of this kind may carry, given the
 * fields it holds. Used to check that a caller has not under-declared a
 * record's sensitivity.
 */
export function contractClassification(kind: CanonicalKind): Classification {
  return FIELD_OWNERSHIP[kind].reduce<Classification>(
    (acc, spec) => strictestClassification(acc, spec.classification),
    "internal",
  );
}

/**
 * Which system owns a field, and with what precedence. A field not in the
 * registry has no owner — which is how a mapping that invents a field is
 * caught.
 */
export function fieldOwner(
  kind: CanonicalKind,
  field: string,
): FieldOwnership | null {
  return FIELD_OWNERSHIP[kind].find((f) => f.field === field) ?? null;
}
