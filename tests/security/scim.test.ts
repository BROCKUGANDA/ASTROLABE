import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  authorizeScim,
  clearScimForTesting,
  createGroup,
  createUser,
  deactivateUser,
  effectiveRoles,
  listGroups,
  setGroupMembers,
  setUserActive,
  userById,
} from "../../src/lib/auth/scim";

const TOKEN = "scim-bearer-token-value";

beforeEach(() => {
  clearScimForTesting();
  process.env.ASTROLABE_SCIM_TOKEN = TOKEN;
});

afterEach(() => {
  clearScimForTesting();
  delete process.env.ASTROLABE_SCIM_TOKEN;
});

describe("SCIM provisioning", () => {
  test("an unset token matches nothing, including an empty bearer", () => {
    delete process.env.ASTROLABE_SCIM_TOKEN;
    expect(authorizeScim("Bearer ")).toBe(false);
    expect(authorizeScim(`Bearer ${TOKEN}`)).toBe(false);
    expect(authorizeScim(null)).toBe(false);
  });

  test("only the exact bearer token is accepted", () => {
    expect(authorizeScim(`Bearer ${TOKEN}`)).toBe(true);
    expect(authorizeScim(`Bearer ${TOKEN}x`)).toBe(false);
    expect(authorizeScim(TOKEN)).toBe(false);
    expect(authorizeScim("Basic abc")).toBe(false);
  });

  test("deprovisioning ends access: the user is inactive and sessions are revoked", () => {
    const user = createUser({ userName: "E-1042" });
    const result = setUserActive(user.id, false);
    expect(result.user.active).toBe(false);
    expect(result.sessionsRevoked).toBe(true);
  });

  test("DELETE is a deactivation, never a hard delete", () => {
    const user = createUser({ userName: "E-1043" });
    const after = deactivateUser(user.id);
    expect(after.active).toBe(false);
    // The record still exists, so the audit trail keeps its subject.
    expect(userById(user.id)).not.toBeNull();
  });

  test("a role comes only from group membership, filtered to the allowlist", () => {
    const hr = createUser({ userName: "HRBP-1" });
    const unknown = createUser({ userName: "X-1" });
    const group = createGroup({
      displayName: "ASTROLABE HR",
      members: [hr.id, unknown.id],
      roles: ["hrbp", "superuser", "admin"],
    });
    // "superuser" is not an ASTROLABE role and is dropped, not guessed at.
    expect(group.roles).toEqual(["hrbp", "admin"]);
    expect(effectiveRoles(hr.id)).toEqual(["hrbp", "admin"]);
    // Membership is the grant: removing the member removes the roles.
    setGroupMembers(group.id, [unknown.id]);
    expect(effectiveRoles(hr.id)).toEqual([]);
  });

  test("groups are listed with their members", () => {
    const u = createUser({ userName: "M-1" });
    createGroup({ displayName: "ASTROLABE Managers", members: [u.id], roles: ["manager"] });
    const groups = listGroups();
    expect(groups).toHaveLength(1);
    expect(groups[0].members).toEqual([u.id]);
  });
});
