/**
 * The canonical data model (enterprise directive §4).
 *
 * The rules being pinned here are the ones that keep a vendor from becoming
 * the product's shape:
 *   - every canonical kind carries its own id, and an external id is never
 *     promoted to an internal one;
 *   - every field has an owner, a precedence, a classification, a permitted
 *     purpose and a sync direction — no field without a registry entry;
 *   - a payload that does not satisfy its contract is rejected with a
 *     reason, not repaired.
 */
import { describe, expect, test } from "bun:test";
import {
  FIELD_OWNERSHIP,
  contractClassification,
  fieldOwner,
  strictestClassification,
  validateCanonical,
  type CanonicalKind,
} from "../../src/lib/integrations/contracts";

const KINDS = Object.keys(FIELD_OWNERSHIP) as CanonicalKind[];

describe("the field registry", () => {
  test("every kind carries a canonical id, and the kinds that came from somewhere carry a source", () => {
    // A record that arrived from a system must say which system, so it can
    // be reconciled. A notification ASTROLABE wrote itself has no upstream.
    const fromSomewhere = KINDS.filter((k) => k !== "notification" && k !== "integration_event");
    for (const kind of KINDS) {
      const fields = FIELD_OWNERSHIP[kind].map((f) => f.field);
      // An event is identified by its event id; every other kind by its
      // canonical id.
      expect(fields).toContain(kind === "integration_event" ? "eventId" : "canonicalId");
    }
    for (const kind of fromSomewhere) {
      expect(FIELD_OWNERSHIP[kind].map((f) => f.field)).toContain("externalRefs");
    }
    expect(FIELD_OWNERSHIP.notification.map((f) => f.field)).not.toContain("externalRefs");
  });

  test("no field is declared twice, and every field has an owner", () => {
    for (const kind of KINDS) {
      const fields = FIELD_OWNERSHIP[kind].map((f) => f.field);
      expect(new Set(fields).size).toBe(fields.length);
      for (const spec of FIELD_OWNERSHIP[kind]) {
        expect(spec.owner.length).toBeGreaterThan(0);
        expect(spec.precedence).toBeGreaterThan(0);
        expect(spec.purposes.length).toBeGreaterThan(0);
        expect(spec.classification).toMatch(/internal|confidential|restricted/);
        expect(spec.syncDirection).toMatch(/inbound|outbound|bidirectional|none/);
      }
    }
  });

  test("ASTROLABE owns its own derived fields at the top precedence band", () => {
    for (const kind of KINDS) {
      for (const spec of FIELD_OWNERSHIP[kind]) {
        if (spec.owner === "astrolabe") {
          expect(spec.precedence).toBeGreaterThanOrEqual(100);
          // Nothing is ever written INTO a field ASTROLABE owns.
          expect(spec.syncDirection).not.toBe("inbound");
        }
      }
    }
  });

  test("who owns a field is a lookup, not a debate", () => {
    expect(fieldOwner("employee", "jobTitle")?.owner).toBe("hris");
    expect(fieldOwner("employee", "displayName")?.owner).toBe("identity_provider");
    expect(fieldOwner("employee", "nothingLikeThis")).toBeNull();
  });

  test("a record is as sensitive as its strictest field", () => {
    expect(contractClassification("employee")).toBe("restricted");
    expect(strictestClassification("internal", "restricted")).toBe("restricted");
    expect(strictestClassification("confidential", "internal")).toBe("confidential");
  });
});

describe("admission", () => {
  const valid = {
    canonicalId: "ast-0000001-p",
    externalRefs: [
      {
        system: "hris",
        externalId: "EMP-1",
        sourceOfTruth: true,
        observedAt: "2026-01-01T00:00:00Z",
      },
    ],
    classification: "confidential",
    fields: {
      displayName: "A Person",
      jobTitle: "Engineer",
      orgUnitId: "OU-1",
      location: "Dubai",
      employmentStatus: "active",
    },
  };

  test("a contract-shaped record is admitted", () => {
    const result = validateCanonical("employee", valid);
    expect(result.ok).toBe(true);
    expect(result.issues).toHaveLength(0);
  });

  test("a record without an external reference is refused: it cannot be traced", () => {
    const result = validateCanonical("employee", { ...valid, externalRefs: [] });
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.code === "external_refs")).toBe(true);
  });

  test("a record without a canonical id is refused", () => {
    const result = validateCanonical("employee", { ...valid, canonicalId: "" });
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.field === "canonicalId")).toBe(true);
  });

  test("a missing required field is named, not silently defaulted", () => {
    const result = validateCanonical("employee", {
      ...valid,
      fields: { ...valid.fields, location: undefined },
    });
    expect(result.ok).toBe(false);
    const issue = result.issues.find((i) => i.field === "location");
    expect(issue?.code).toBe("required");
  });

  test("a field that is not in the contract is refused rather than stored", () => {
    const result = validateCanonical("employee", {
      ...valid,
      fields: { ...valid.fields, salary: 120000 },
    });
    expect(result.ok).toBe(false);
    const issue = result.issues.find((i) => i.field === "salary");
    expect(issue?.code).toBe("unknown_field");
  });

  test("the wrong type is refused", () => {
    const result = validateCanonical("employee", {
      ...valid,
      fields: { ...valid.fields, displayName: 42 },
    });
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.code === "type")).toBe(true);
  });

  test("an undeclared classification is refused", () => {
    const result = validateCanonical("employee", { ...valid, classification: "public" });
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.code === "classification")).toBe(true);
  });
});
