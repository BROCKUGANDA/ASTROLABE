/**
 * External identifiers and source-of-truth resolution (directive §4, §9).
 *
 * The two rules that keep integrations honest:
 *   - an external id is bound to a canonical id, and the binding is
 *     refused if a second system claims the same id for another record;
 *   - when two systems disagree, the OWNER of the field wins — not the
 *     newer arrival, and never over ASTROLABE's own derived state.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  bindExternalId,
  classificationFor,
  clearIdentifierMap,
  defaultCanonicalId,
  externalRefsFor,
  mapToCanonical,
  readPath,
  resolveExternalId,
  resolveField,
  sourceOfTruthSystem,
} from "../../src/lib/integrations/mapping";

afterEach(() => {
  clearIdentifierMap();
});

describe("identifier binding", () => {
  test("an external id resolves to a canonical id", () => {
    const result = bindExternalId({
      canonicalId: "ast-1",
      system: "hris",
      externalId: "EMP-9",
    });
    expect(result.ok).toBe(true);
    expect(resolveExternalId("hris", "EMP-9")).toBe("ast-1");
  });

  test("one system claiming one external id for two records is refused", () => {
    bindExternalId({ canonicalId: "ast-1", system: "hris", externalId: "EMP-9" });
    const second = bindExternalId({ canonicalId: "ast-2", system: "hris", externalId: "EMP-9" });
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.reason).toContain("already bound");
  });

  test("two systems may use the same id string for different things", () => {
    // "EMP-9" in the HRIS and "EMP-9" in the ITSM are not the same record, so
    // the binding is keyed on the system as well as the id.
    expect(bindExternalId({ canonicalId: "ast-1", system: "hris", externalId: "EMP-9" }).ok).toBe(
      true,
    );
    expect(bindExternalId({ canonicalId: "ast-2", system: "itsm", externalId: "EMP-9" }).ok).toBe(
      true,
    );
    expect(resolveExternalId("hris", "EMP-9")).toBe("ast-1");
    expect(resolveExternalId("itsm", "EMP-9")).toBe("ast-2");
  });

  test("a canonical id is never the external id", () => {
    const canonicalId = defaultCanonicalId("EMP-9");
    expect(canonicalId).not.toBe("EMP-9");
    expect(canonicalId.startsWith("ast-")).toBe(true);
  });

  test("the source of truth is the system that owns the record", () => {
    bindExternalId({
      canonicalId: "ast-1",
      system: "hris",
      externalId: "EMP-9",
      sourceOfTruth: true,
    });
    bindExternalId({ canonicalId: "ast-1", system: "identity", externalId: "ID-9" });
    expect(sourceOfTruthSystem("ast-1")).toBe("hris");
    expect(externalRefsFor("ast-1")).toHaveLength(2);
  });
});

describe("source-of-truth resolution", () => {
  test("ASTROLABE's own derived state is never overwritten", () => {
    const outcome = resolveField(
      "journey_milestone",
      "state",
      { value: "waiting_owner", system: "astrolabe", observedAt: "2026-01-01T00:00:00Z" },
      { value: "done", system: "itsm", observedAt: "2026-06-01T00:00:00Z" },
    );
    expect(outcome.value).toBe("waiting_owner");
    expect(outcome.refused[0].reason).toContain("ASTROLabe owns this field");
  });

  test("the owner's value survives a newer arrival from a system that does not own it", () => {
    const outcome = resolveField(
      "employee",
      "jobTitle",
      { value: "Engineer", system: "hris", observedAt: "2026-01-01T00:00:00Z" },
      { value: "Senior Engineer", system: "itsm", observedAt: "2026-06-01T00:00:00Z" },
    );
    expect(outcome.value).toBe("Engineer");
    expect(outcome.keptFrom).toBe("hris");
    expect(outcome.refused).toHaveLength(1);
  });

  test("a rightful owner does overwrite a non-owner", () => {
    const outcome = resolveField(
      "employee",
      "jobTitle",
      { value: "Engineer", system: "itsm", observedAt: "2026-06-01T00:00:00Z" },
      { value: "Senior Engineer", system: "hris", observedAt: "2026-01-01T00:00:00Z" },
    );
    expect(outcome.value).toBe("Senior Engineer");
    expect(outcome.keptFrom).toBe("hris");
  });

  test("within the owner, the newer observation wins", () => {
    const outcome = resolveField(
      "employee",
      "jobTitle",
      { value: "Engineer", system: "hris", observedAt: "2026-01-01T00:00:00Z" },
      { value: "Senior Engineer", system: "hris", observedAt: "2026-06-01T00:00:00Z" },
    );
    expect(outcome.value).toBe("Senior Engineer");
    expect(outcome.refused).toHaveLength(0);
  });

  test("a field that is not in the contract is kept but flagged for mapping review", () => {
    const outcome = resolveField("employee", "salary", null, {
      value: 1,
      system: "hris",
      observedAt: "2026-01-01T00:00:00Z",
    });
    expect(outcome.value).toBe(1);
    expect(outcome.refused[0].reason).toContain("mapping review");
  });
});

describe("mapping an upstream payload", () => {
  const mapping = {
    kind: "employee" as const,
    externalIdPath: "worker.id",
    externalSystem: "hris",
    sourceOfTruth: true,
    rules: [
      { field: "displayName", from: "worker.name" },
      { field: "jobTitle", from: "worker.title" },
      { field: "orgUnitId", from: "worker.unit.id" },
      { field: "location", from: "worker.site" },
      { field: "employmentStatus", from: "worker.status", constant: "active" },
    ],
  };

  test("a payload becomes a canonical record with an external reference", () => {
    const result = mapToCanonical(mapping, {
      worker: {
        id: "EMP-9",
        name: "A Person",
        title: "Engineer",
        unit: { id: "OU-1" },
        site: "Dubai",
      },
    });
    expect(result.ok).toBe(true);
    expect(result.record?.canonicalId).not.toBe("EMP-9");
    expect(result.record?.externalRefs[0].externalId).toBe("EMP-9");
    expect(result.record?.fields.displayName).toBe("A Person");
    expect(result.record?.classification).toBe("restricted");
  });

  test("a payload with no external id is refused: it cannot be reconciled", () => {
    const result = mapToCanonical(mapping, { worker: { name: "A Person" } });
    expect(result.ok).toBe(false);
    expect(result.issues[0].field).toBe("worker.id");
  });

  test("a payload missing a required field is refused with the field named", () => {
    const result = mapToCanonical(mapping, {
      worker: { id: "EMP-9", name: "A Person", title: "Engineer", site: "Dubai" },
    });
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.field === "orgUnitId")).toBe(true);
  });

  test("a mapping that invents a field is refused by the contract", () => {
    const result = mapToCanonical(
      {
        ...mapping,
        rules: [...mapping.rules, { field: "salary", from: "worker.salary" }],
      },
      {
        worker: {
          id: "EMP-9",
          name: "A Person",
          title: "Engineer",
          unit: { id: "OU-1" },
          site: "Dubai",
          salary: 1,
        },
      },
    );
    expect(result.ok).toBe(false);
    expect(result.issues.some((i) => i.field === "salary")).toBe(true);
  });

  test("the record's classification follows its strictest field", () => {
    expect(classificationFor("employee", { displayName: "x" })).toBe("confidential");
    expect(classificationFor("org_unit", { name: "x" })).toBe("internal");
  });
});

describe("reading upstream paths", () => {
  test("dotted paths and array indices resolve", () => {
    const payload = { worker: { unit: { id: "OU-1" }, items: [{ code: "A" }, { code: "B" }] } };
    expect(readPath(payload, "worker.unit.id")).toBe("OU-1");
    expect(readPath(payload, "worker.items[1].code")).toBe("B");
    expect(readPath(payload, "worker.missing.id")).toBeUndefined();
    expect(readPath(payload, "")).toBeUndefined();
  });
});
