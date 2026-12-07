import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  DEFAULT_DIRECTORY,
  activeDirectory,
  approveDirectoryVersion,
  clearDirectoryForTesting,
  cloneDirectory,
  createDirectoryDraft,
  listDirectoryVersions,
  publishDirectoryVersion,
  rejectDirectoryVersion,
  restoreDirectoryVersions,
  rollbackDirectoryVersion,
  submitDirectoryVersion,
  validateDirectory,
} from "../../src/lib/requests/directory";

beforeEach(() => {
  clearDirectoryForTesting();
});

afterEach(() => {
  clearDirectoryForTesting();
});

function rotated(): ReturnType<typeof cloneDirectory> {
  const d = cloneDirectory(DEFAULT_DIRECTORY);
  d.groupOwners.IT = { primary: "O-IT-2", backup: "O-IT-1" };
  return d;
}

describe("versioned owner directory", () => {
  test("validation refuses a shared primary/backup and unknown people", () => {
    const shared = cloneDirectory(DEFAULT_DIRECTORY);
    shared.groupOwners.IT.backup = shared.groupOwners.IT.primary;
    expect(validateDirectory(shared).join(" ")).toContain("different human");

    const unknown = cloneDirectory(DEFAULT_DIRECTORY);
    unknown.groupOwners.HR.primary = "NOBODY-9";
    expect(validateDirectory(unknown).join(" ")).toContain("NOBODY-9");

    expect(validateDirectory(cloneDirectory(DEFAULT_DIRECTORY))).toEqual([]);
  });

  test("draft → submit → approve → publish, with four eyes enforced", () => {
    const draft = createDirectoryDraft({
      authorId: "ADMIN-A",
      note: "rotate IT primary",
      directory: rotated(),
      nowIso: "2024-10-19T10:00:00Z",
    });
    expect(draft.status).toBe("draft");
    expect(listDirectoryVersions().length).toBe(1);
    expect(activeDirectory().groupOwners.IT.primary).toBe("O-IT-1");

    const submitted = submitDirectoryVersion(draft.id, "ADMIN-A", "2024-10-19T10:05:00Z");
    expect(submitted.status).toBe("in_review");

    expect(() => approveDirectoryVersion(draft.id, "ADMIN-A")).toThrow(/four_eyes/);
    const approved = approveDirectoryVersion(draft.id, "ADMIN-B", "2024-10-19T10:10:00Z");
    expect(approved.status).toBe("approved");

    const published = publishDirectoryVersion(draft.id, "ADMIN-B", "2024-10-19T10:15:00Z");
    expect(published.status).toBe("published");
    expect(activeDirectory().groupOwners.IT.primary).toBe("O-IT-2");
    expect(activeDirectory().version).toBe(draft.version);
  });

  test("a draft needs a note and a valid directory", () => {
    expect(() => createDirectoryDraft({ authorId: "A", note: "", directory: rotated() })).toThrow(
      /note_required/,
    );
    const invalid = cloneDirectory(DEFAULT_DIRECTORY);
    invalid.groupOwners.IT.backup = invalid.groupOwners.IT.primary;
    expect(() => createDirectoryDraft({ authorId: "A", note: "bad", directory: invalid })).toThrow(
      /directory_invalid/,
    );
  });

  test("rejection is terminal and keeps history", () => {
    const draft = createDirectoryDraft({ authorId: "A", note: "x", directory: rotated() });
    submitDirectoryVersion(draft.id, "A");
    const rejected = rejectDirectoryVersion(draft.id, "B", "not this quarter");
    expect(rejected.status).toBe("rejected");
    expect(rejected.history.map((h) => h.action)).toContain("rejected");
    expect(() => publishDirectoryVersion(draft.id, "B")).toThrow(/not_approved/);
  });

  test("rollback restores a prior published version", () => {
    const v1 = createDirectoryDraft({ authorId: "A", note: "v1", directory: rotated() });
    submitDirectoryVersion(v1.id, "A");
    approveDirectoryVersion(v1.id, "B");
    publishDirectoryVersion(v1.id, "B");
    expect(activeDirectory().groupOwners.IT.primary).toBe("O-IT-2");

    const v2dir = cloneDirectory(activeDirectory());
    v2dir.groupOwners.IT = { primary: "O-IT-1", backup: "O-IT-2" };
    const v2 = createDirectoryDraft({ authorId: "A", note: "v2", directory: v2dir });
    submitDirectoryVersion(v2.id, "A");
    approveDirectoryVersion(v2.id, "B");
    publishDirectoryVersion(v2.id, "B");
    expect(activeDirectory().groupOwners.IT.primary).toBe("O-IT-1");
    expect(v2.version).not.toBe(v1.version);

    rollbackDirectoryVersion(v1.id, "C");
    expect(activeDirectory().groupOwners.IT.primary).toBe("O-IT-2");
    expect(listDirectoryVersions().find((v) => v.id === v2.id)?.status).toBe("rolled_back");
  });

  test("restore rebuilds the registry and the live directory", () => {
    const draft = createDirectoryDraft({ authorId: "A", note: "x", directory: rotated() });
    submitDirectoryVersion(draft.id, "A");
    approveDirectoryVersion(draft.id, "B");
    publishDirectoryVersion(draft.id, "B");
    const rows = listDirectoryVersions();

    clearDirectoryForTesting();
    expect(activeDirectory().groupOwners.IT.primary).toBe("O-IT-1");
    const restoredId = restoreDirectoryVersions(rows);
    expect(restoredId).toBe(draft.id);
    expect(activeDirectory().groupOwners.IT.primary).toBe("O-IT-2");
  });
});
