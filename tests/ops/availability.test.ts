/**
 * Owner availability and backup routing (flagship directive §7).
 *
 * The rule under test: when a named owner is away, the work goes to their
 * named backup and BOTH humans are named in the trail. When nobody can cover,
 * the work still goes to a named person — an absent owner is a slow owner,
 * never an unroutable one.
 */
import { describe, expect, test } from "bun:test";
import {
  DEFAULT_DIRECTORY,
  cloneDirectory,
  ownerAvailability,
  resolveOwnerFromDirectory,
  validateDirectory,
  type OwnerDirectory,
} from "../../src/lib/requests/directory";
import { employees } from "../../src/lib/data/pack";

const AWAY = new Date("2024-10-19T10:00:00Z");

function employeeAt(location: string) {
  const emp = employees.find((e) => e.location === location);
  if (!emp) throw new Error(`no employee at ${location}`);
  return emp;
}

describe("owner availability", () => {
  test("the shipped directory records the facilities owner as away", () => {
    const status = ownerAvailability(DEFAULT_DIRECTORY, "O-FAC-1", AWAY);
    expect(status.available).toBe(false);
    expect(status.reason).toBeTruthy();
    expect(status.until).toBeTruthy();
  });

  test("an owner with no window is available", () => {
    const status = ownerAvailability(DEFAULT_DIRECTORY, "O-IMM-1", AWAY);
    expect(status.available).toBe(true);
    expect(status.until).toBeNull();
  });

  test("a window that has not started yet does not make the owner unavailable", () => {
    const status = ownerAvailability(DEFAULT_DIRECTORY, "O-PAY-1", AWAY);
    expect(status.available).toBe(true);
  });

  test("the window that has started does", () => {
    const later = new Date("2024-10-22T10:00:00Z");
    const status = ownerAvailability(DEFAULT_DIRECTORY, "O-PAY-1", later);
    expect(status.available).toBe(false);
  });

  test("routing to a queue whose owner is away goes to the named backup", () => {
    const emp = employeeAt("DXB");
    const resolution = resolveOwnerFromDirectory("facilities", emp, { asOf: AWAY });
    // Omar Farouk (O-FAC-1) is away; the backup covers.
    expect(resolution.owner?.id).not.toBe("O-FAC-1");
    expect(resolution.cover?.primaryId).toBe("O-FAC-1");
    expect(resolution.cover?.coveringId).toBe(resolution.owner?.id);
    expect(resolution.path.join(" ")).toContain("availability_cover");
  });

  test("routing to a queue whose owner is at their desk is unchanged", () => {
    const emp = employeeAt("DXB");
    const resolution = resolveOwnerFromDirectory("it_kit", emp, { asOf: AWAY });
    expect(resolution.owner?.id).toBe("O-IT-1");
    expect(resolution.cover).toBeUndefined();
  });

  test("an unavailable owner with no available backup still names a human", () => {
    const directory: OwnerDirectory = cloneDirectory(DEFAULT_DIRECTORY);
    directory.availability = {
      "O-FAC-1": [
        { from: "2024-10-01T00:00:00Z", to: "2024-11-01T00:00:00Z", reason: "Long leave" },
      ],
      "O-HR-1": [
        { from: "2024-10-01T00:00:00Z", to: "2024-11-01T00:00:00Z", reason: "Long leave" },
      ],
    };
    const emp = employeeAt("DXB");
    const resolution = resolveOwnerFromDirectory("facilities", emp, {
      asOf: AWAY,
      directory,
    });
    expect(resolution.owner).not.toBeNull();
    expect(resolution.cover?.primaryId).toBe("O-FAC-1");
    expect(resolution.cover?.coveringId).toBeNull();
    expect(resolution.path.join(" ")).toContain("availability_uncovered");
  });

  test("a directory with an impossible window is refused before it can ship", () => {
    const directory = cloneDirectory(DEFAULT_DIRECTORY);
    directory.availability = {
      "O-IT-1": [{ from: "2024-10-20T00:00:00Z", to: "2024-10-10T00:00:00Z", reason: "Backwards" }],
    };
    const problems = validateDirectory(directory);
    expect(problems.some((p) => p.includes("ends before it starts"))).toBe(true);
  });

  test("an absence with no reason is refused", () => {
    const directory = cloneDirectory(DEFAULT_DIRECTORY);
    directory.availability = {
      "O-IT-1": [{ from: "2024-10-18T00:00:00Z", to: "2024-10-20T00:00:00Z", reason: "  " }],
    };
    const problems = validateDirectory(directory);
    expect(problems.some((p) => p.includes("why they are away"))).toBe(true);
  });

  test("the shipped directory validates", () => {
    expect(validateDirectory(DEFAULT_DIRECTORY)).toEqual([]);
  });
});
