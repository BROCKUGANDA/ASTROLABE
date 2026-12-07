import { describe, expect, test } from "bun:test";
import { buildAnalytics } from "../../src/lib/ops/analytics";

const AS_OF = "2024-10-19T10:00:00Z";

describe("operational analytics", () => {
  test("is labelled synthetic and deterministic for the same filters", () => {
    const a = buildAnalytics({ asOf: AS_OF });
    const b = buildAnalytics({ asOf: AS_OF });
    expect(a.synthetic).toBe(true);
    expect(a.asOf).toBe("2024-10-19T10:00:00.000Z");
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  test("journey filter narrows the population and never widens it", () => {
    const all = buildAnalytics({ asOf: AS_OF });
    const onboarding = buildAnalytics({ asOf: AS_OF, journeyType: "onboarding" });
    const mobility = buildAnalytics({ asOf: AS_OF, journeyType: "mobility" });
    expect(onboarding.population.employees).toBeLessThan(all.population.employees);
    expect(mobility.population.employees).toBeLessThan(all.population.employees);
    expect(onboarding.population.employees + mobility.population.employees).toBe(
      all.population.employees,
    );
    expect(onboarding.filters.journeyType).toBe("onboarding");
  });

  test("owner filter scopes workload and dependency rows", () => {
    const it = buildAnalytics({ asOf: AS_OF, ownerGroup: "IT" });
    expect(it.serviceWorkload.length).toBe(1);
    expect(it.serviceWorkload[0]?.ownerGroup).toBe("IT");
    expect(it.dependencies.every((d) => d.ownerGroup === "IT")).toBe(true);
  });

  test("percentages stay in range and suppression is self-consistent", () => {
    const result = buildAnalytics({ asOf: AS_OF });
    for (const value of [
      result.journey.completionRate,
      result.requests.slaAttainment,
      result.requests.firstTimeCompleteness,
      result.requests.reassignmentFrequency,
      result.assistant.abstainRate,
    ]) {
      if (value !== null) {
        expect(value).toBeGreaterThanOrEqual(0);
        expect(value).toBeLessThanOrEqual(100);
      }
    }
    for (const row of result.dependencies) {
      expect(row.suppressed).toBe(row.employeesAffected === null);
      if (row.suppressed) expect(row.employeesAffected).toBeNull();
    }
  });

  test("unsupported metrics are declared, not estimated", () => {
    const result = buildAnalytics({ asOf: AS_OF });
    const metrics = result.notMeasured.map((n) => n.metric).join(" ");
    // Acknowledgement and resolution latency moved OUT of this list when the
    // request lifecycle log made them measurable; what still cannot be measured
    // (no historical baseline, no human-labelled gold set) is declared here.
    expect(metrics).toContain("Trend");
    expect(metrics).toContain("Citation correctness");
    expect(metrics).not.toContain("acknowledgement");
    for (const entry of result.notMeasured) expect(entry.reason.length).toBeGreaterThan(20);
  });

  test("latency is reported with the sample it rests on, never as a bare average", () => {
    const result = buildAnalytics({ asOf: AS_OF });
    for (const stats of [result.requests.timeToAcknowledge, result.requests.timeToResolve]) {
      expect(stats.unit).toBe("working_hours");
      expect(typeof stats.sampleSize).toBe("number");
      if (stats.sampleSize === 0) expect(stats.median).toBeNull();
    }
  });
});
