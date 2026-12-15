import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseScorecard } from "../../src/lib/ops/platform";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

describe("backtest scorecard parsing", () => {
  test("the committed scorecard parses into its real gates", () => {
    const markdown = readFileSync(join(root, "tool-results", "backtest-scorecard.md"), "utf8");
    const parsed = parseScorecard(markdown);
    expect(parsed.gates.length).toBeGreaterThanOrEqual(10);
    expect(parsed.verdict).toBe("PASS");
    expect(parsed.generatedAt).toBeTruthy();
    // Every gate carries a threshold and a value; a FAIL would be surfaced as one.
    for (const gate of parsed.gates) {
      expect(gate.threshold.length).toBeGreaterThan(0);
      expect(gate.value.length).toBeGreaterThan(0);
      expect(["PASS", "FAIL"]).toContain(gate.state);
    }
  });

  test("a gate marked FAIL is reported as failed, not dropped or shown as pass", () => {
    const markdown = [
      "| Metric | Value | Threshold | Margin | State | Detail |",
      "| --- | --- | --- | --- | --- | --- |",
      "| Routing accuracy | 0.7 | >= 0.900 | -0.200 | FAIL | 9/12 routed |",
      "**SCORECARD: FAIL (1 gates red)**",
    ].join("\n");
    const parsed = parseScorecard(markdown);
    expect(parsed.gates).toHaveLength(1);
    expect(parsed.gates[0].state).toBe("FAIL");
    expect(parsed.verdict).toBe("FAIL");
  });

  test("an empty document yields no gates and no verdict, never a passing default", () => {
    const parsed = parseScorecard("");
    expect(parsed.gates).toHaveLength(0);
    expect(parsed.verdict).toBeNull();
  });
});
