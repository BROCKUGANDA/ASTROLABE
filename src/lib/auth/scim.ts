/**
 * ASTROLABE — SCIM 2.0 provisioning (integration directive §5).
 *
 * An enterprise IdP provisions and DEPROVISIONS people through SCIM. What
 * matters for this platform is the second half: when someone leaves, their
 * access must actually end, not linger until a session expires.
 *
 *   POST   /Users            create (or re-activate) a provisioned user
 *   PATCH  /Users/:id        set active=false (deprovision) or true
 *   GET    /Users            list
 *   POST   /Groups           create a group carrying ASTROLABE roles
 *   PATCH  /Groups/:id       replace the member list
 *
 * Rules:
 *  - authentication is a bearer token resolved through the secret provider
 *    (never a query parameter, never a cookie), compared in constant time;
 *  - deprovisioning revokes the subject's sessions immediately and marks the
 *    user inactive;
 *  - a role comes from group membership, mapped through an explicit
 *    allowlist of ASTROLABE roles; an unknown role value is dropped, never
 *    guessed at;
 *  - there is no hard delete: a SCIM DELETE deactivates, so the audit trail
 *    keeps its subject.
 *
 * HTTP plumbing is intentionally thin (see src/app/api/v1/scim/v2/...); the
 * logic here is what the tests pin.
 */

import { timingSafeEqual } from "node:crypto";
import { resolveSecret } from "@/lib/integrations/secrets";
import { revokeSessionsFor } from "@/lib/privacy/session-store";
import { appendAudit, type ActorRole } from "@/lib/privacy/audit";
import { persistRecord } from "@/lib/persistence/durable";

export const SCIM_AUTH_SECRET_REF = "ASTROLABE_SCIM_TOKEN";

const VALID_ROLES: ActorRole[] = ["employee", "hrbp", "manager", "service_owner", "admin", "judge"];

export interface ScimUser {
  id: string;
  userName: string;
  displayName: string;
  active: boolean;
  externalId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ScimGroup {
  id: string;
  displayName: string;
  members: string[];
  /** The ASTROLABE roles this group grants, filtered to the allowlist. */
  roles: ActorRole[];
  createdAt: string;
  updatedAt: string;
}

const users = new Map<string, ScimUser>();
const groups = new Map<string, ScimGroup>();
let userSeq = 0;
let groupSeq = 0;

/* ── authentication ─────────────────────────────────────────────────── */

/**
 * Constant-time bearer-token check against the secret provider. An unset
 * secret matches nothing, including the empty string.
 */
export function authorizeScim(authorization: string | null): boolean {
  const expected = resolveSecret(SCIM_AUTH_SECRET_REF);
  if (!expected) return false;
  const match = /^Bearer (.+)$/.exec(authorization ?? "");
  if (!match) return false;
  const provided = Buffer.from(match[1]);
  const wanted = Buffer.from(expected);
  if (provided.length !== wanted.length) return false;
  return timingSafeEqual(provided, wanted);
}

/* ── users ─────────────────────────────────────────────────────────── */

export interface ScimUserInput {
  userName: string;
  displayName?: string;
  externalId?: string | null;
  active?: boolean;
}

export function createUser(input: ScimUserInput, now: Date = new Date()): ScimUser {
  if (!input.userName?.trim()) throw new Error("userName is required");
  const existing = [...users.values()].find((u) => u.userName === input.userName);
  const at = now.toISOString();
  if (existing) {
    // SCIM conflicts are 409; a re-create of an inactive user is how some IdPs
    // re-activate, so that is the one case we honour in place.
    if (existing.active) throw new Error("user_already_exists");
    existing.active = true;
    existing.updatedAt = at;
    persistRecord("scim_user", existing.id, existing);
    return { ...existing };
  }
  userSeq += 1;
  const user: ScimUser = {
    id: `scim-u-${userSeq}`,
    userName: input.userName.trim(),
    displayName: input.displayName ?? input.userName,
    active: input.active ?? true,
    externalId: input.externalId ?? null,
    createdAt: at,
    updatedAt: at,
  };
  users.set(user.id, user);
  persistRecord("scim_user", user.id, user);
  return { ...user };
}

export function userById(id: string): ScimUser | null {
  const u = users.get(id);
  return u ? { ...u } : null;
}

export function userByUserName(userName: string): ScimUser | null {
  const u = [...users.values()].find((x) => x.userName === userName);
  return u ? { ...u } : null;
}

export function listUsers(): ScimUser[] {
  return [...users.values()].map((u) => ({ ...u }));
}

/**
 * Set a user's active flag. Deactivation revokes their sessions in the same
 * step: SCIM's promise is that access ends, and an in-memory session that
 * outlives the directory is exactly the gap this closes.
 */
export function setUserActive(
  id: string,
  active: boolean,
  now: Date = new Date(),
): { user: ScimUser; sessionsRevoked: boolean } {
  const user = users.get(id);
  if (!user) throw new Error("user_not_found");
  user.active = active;
  user.updatedAt = now.toISOString();
  if (!active) revokeSessionsFor(user.userName);
  persistRecord("scim_user", user.id, user);
  return { user: { ...user }, sessionsRevoked: !active };
}

/** DELETE is a deactivation: the audit trail keeps its subject. */
export function deactivateUser(id: string, now: Date = new Date()): ScimUser {
  return setUserActive(id, false, now).user;
}

/* ── groups ────────────────────────────────────────────────────────── */

function rolesFrom(values: string[]): ActorRole[] {
  // The IdP sends group display names or role values; only the explicit
  // ASTROLABE role names are honoured, and an unknown value is dropped.
  return values
    .map((v) => v.trim().toLowerCase())
    .filter((v): v is ActorRole => (VALID_ROLES as string[]).includes(v));
}

export function createGroup(
  input: { displayName: string; members?: string[]; roles?: string[] },
  now: Date = new Date(),
): ScimGroup {
  if (!input.displayName?.trim()) throw new Error("displayName is required");
  groupSeq += 1;
  const at = now.toISOString();
  const group: ScimGroup = {
    id: `scim-g-${groupSeq}`,
    displayName: input.displayName.trim(),
    members: [...new Set(input.members ?? [])],
    roles: rolesFrom(input.roles ?? []),
    createdAt: at,
    updatedAt: at,
  };
  groups.set(group.id, group);
  persistRecord("scim_group", group.id, group);
  return { ...group, members: [...group.members], roles: [...group.roles] };
}

export function setGroupMembers(id: string, members: string[], now: Date = new Date()): ScimGroup {
  const group = groups.get(id);
  if (!group) throw new Error("group_not_found");
  group.members = [...new Set(members)];
  group.updatedAt = now.toISOString();
  persistRecord("scim_group", group.id, group);
  return { ...group, members: [...group.members], roles: [...group.roles] };
}

export function listGroups(): ScimGroup[] {
  return [...groups.values()].map((g) => ({ ...g, members: [...g.members], roles: [...g.roles] }));
}

export function groupById(id: string): ScimGroup | null {
  const g = groups.get(id);
  return g ? { ...g, members: [...g.members], roles: [...g.roles] } : null;
}

/** The roles a user holds through group membership, in allowlist order. */
export function effectiveRoles(userId: string): ActorRole[] {
  const held = new Set<ActorRole>();
  for (const group of groups.values()) {
    if (group.members.includes(userId)) for (const role of group.roles) held.add(role);
  }
  return VALID_ROLES.filter((r) => held.has(r));
}

/** The SCIM resource shape a client expects back. */
export function userResource(user: ScimUser): Record<string, unknown> {
  return {
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:User"],
    id: user.id,
    userName: user.userName,
    displayName: user.displayName,
    active: user.active,
    externalId: user.externalId,
    meta: {
      resourceType: "User",
      created: user.createdAt,
      lastModified: user.updatedAt,
    },
  };
}

export function groupResource(group: ScimGroup): Record<string, unknown> {
  return {
    schemas: ["urn:ietf:params:scim:schemas:core:2.0:Group"],
    id: group.id,
    displayName: group.displayName,
    members: group.members.map((value) => ({ value })),
    // The roles a group carries are the reason it exists; a client that
    // cannot see them cannot reconcile what it provisioned.
    roles: [...group.roles],
    meta: {
      resourceType: "Group",
      created: group.createdAt,
      lastModified: group.updatedAt,
    },
  };
}

/** One audit row per SCIM mutation, so provisioning has a trail too. */
export function scimAudit(action: string, subject: string, purpose = "provisioning"): void {
  appendAudit({
    actor: "scim",
    actorRole: "system",
    action: `scim.${action}`,
    subject,
    lawfulBasis: "legitimate_interests",
    purpose,
  });
}

/** Boot restore from the durable journal. */
export function restoreScim(input: { users: ScimUser[]; groups: ScimGroup[] }): {
  users: number;
  groups: number;
} {
  for (const u of input.users) {
    if (u && typeof u.id === "string") users.set(u.id, u);
  }
  for (const g of input.groups) {
    if (g && typeof g.id === "string") groups.set(g.id, g);
  }
  const maxSeq = (ids: string[], re: RegExp): number =>
    ids.reduce((max, id) => {
      const m = re.exec(id);
      const n = m ? Number(m[1]) : 0;
      return Number.isFinite(n) && n > max ? n : max;
    }, 0);
  userSeq = Math.max(userSeq, maxSeq([...users.keys()], /^scim-u-(\d+)$/));
  groupSeq = Math.max(groupSeq, maxSeq([...groups.keys()], /^scim-g-(\d+)$/));
  return { users: users.size, groups: groups.size };
}

export function clearScimForTesting(): void {
  users.clear();
  groups.clear();
  userSeq = 0;
  groupSeq = 0;
}
