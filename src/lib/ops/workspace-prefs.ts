/**
 * ASTROLABE — Workspace preferences (world-class programme, Pass 1).
 *
 * Two stores that used to be browser-session illusions:
 *
 *   - Manager 30-60-90 outlines: a manager's plan for a joiner. The toast
 *     used to admit "not saved to a system of record" while the UI said
 *     "Outline saved". Here it is server state, keyed by manager + employee,
 *     written through the durable seam like the handover record.
 *   - Service-owner weekly capacity + notification-channel preferences:
 *     the owner's own declarations. Persisted server-side per subject so a
 *     capacity declaration survives a restart and is the same on every
 *     device. (Per-day "committed" counts are deliberately NOT stored —
 *     nothing measures them; the screen derives utilisation from the live
 *     queue instead.)
 *
 * Validation is strict about shape: an outline is three string lists and a
 * buddy name; capacity is seven numbers in [0, 20]; leave is seven booleans.
 * The server assigns `updatedAt`; a client cannot back-date a declaration.
 */

import { persistRecord } from "@/lib/persistence/durable";

export interface Outline3090 {
  day30: string[];
  day60: string[];
  day90: string[];
  buddy: string;
}

export interface ManagerOutlineRecord {
  managerId: string;
  employeeId: string;
  outline: Outline3090;
  updatedAt: string;
  updatedBy: string;
}

export interface ServicePrefsRecord {
  subject: string;
  capacityByDay: number[];
  leaveByDay: boolean[];
  /** Notification-channel preference object, stored as supplied (validated
      JSON-serialisable by the route). Opaque to this store by design. */
  notifications: unknown;
  updatedAt: string;
  updatedBy: string;
}

const outlines = new Map<string, ManagerOutlineRecord>();
const servicePrefs = new Map<string, ServicePrefsRecord>();

function outlineKey(managerId: string, employeeId: string): string {
  return `${managerId}:${employeeId}`;
}

function stringList(input: unknown, field: string): string[] {
  if (!Array.isArray(input)) throw new Error(`outline.${field} must be an array of strings`);
  if (input.length > 50) throw new Error(`outline.${field} has too many entries (max 50)`);
  for (const item of input) {
    if (typeof item !== "string" || item.length > 500) {
      throw new Error(`outline.${field} entries must be strings of at most 500 characters`);
    }
  }
  return [...input] as string[];
}

export function validateOutline(input: unknown): Outline3090 {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    throw new Error("outline must be an object");
  }
  const o = input as Record<string, unknown>;
  const buddy = o.buddy;
  if (typeof buddy !== "string" || buddy.length > 200) {
    throw new Error("outline.buddy must be a string of at most 200 characters");
  }
  return {
    day30: stringList(o.day30, "day30"),
    day60: stringList(o.day60, "day60"),
    day90: stringList(o.day90, "day90"),
    buddy,
  };
}

export function getManagerOutline(
  managerId: string,
  employeeId: string,
): ManagerOutlineRecord | null {
  return outlines.get(outlineKey(managerId, employeeId)) ?? null;
}

export function setManagerOutline(
  managerId: string,
  employeeId: string,
  outlineInput: unknown,
  actor: string,
): ManagerOutlineRecord {
  const outline = validateOutline(outlineInput);
  const record: ManagerOutlineRecord = {
    managerId,
    employeeId,
    outline,
    updatedAt: new Date().toISOString(),
    updatedBy: actor,
  };
  outlines.set(outlineKey(managerId, employeeId), record);
  persistRecord("manager_outline", outlineKey(managerId, employeeId), record);
  return record;
}

function validateCapacity(input: unknown): number[] {
  if (!Array.isArray(input) || input.length !== 7) {
    throw new Error("capacityByDay must be an array of 7 numbers");
  }
  for (const v of input) {
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > 20) {
      throw new Error("capacityByDay entries must be integers between 0 and 20");
    }
  }
  return [...input] as number[];
}

function validateLeave(input: unknown): boolean[] {
  if (!Array.isArray(input) || input.length !== 7) {
    throw new Error("leaveByDay must be an array of 7 booleans");
  }
  for (const v of input) {
    if (typeof v !== "boolean") throw new Error("leaveByDay entries must be booleans");
  }
  return [...input] as boolean[];
}

export function getServicePrefs(subject: string): ServicePrefsRecord | null {
  return servicePrefs.get(subject) ?? null;
}

export interface ServicePrefsPatch {
  capacityByDay?: unknown;
  leaveByDay?: unknown;
  notifications?: unknown;
}

export function setServicePrefs(
  subject: string,
  patch: ServicePrefsPatch,
  actor: string,
): ServicePrefsRecord {
  const prev = servicePrefs.get(subject);
  const record: ServicePrefsRecord = {
    subject,
    capacityByDay:
      patch.capacityByDay !== undefined
        ? validateCapacity(patch.capacityByDay)
        : (prev?.capacityByDay ?? [3, 3, 3, 3, 3, 3, 3]),
    leaveByDay:
      patch.leaveByDay !== undefined
        ? validateLeave(patch.leaveByDay)
        : (prev?.leaveByDay ?? [false, false, false, false, false, false, false]),
    notifications:
      patch.notifications !== undefined ? patch.notifications : (prev?.notifications ?? null),
    updatedAt: new Date().toISOString(),
    updatedBy: actor,
  };
  servicePrefs.set(subject, record);
  persistRecord("service_prefs", subject, record);
  return record;
}

/** Boot restore from the durable backend. */
export function restoreWorkspacePrefs(input: {
  outlines: ManagerOutlineRecord[];
  servicePrefs: ServicePrefsRecord[];
}): { outlines: number; servicePrefs: number } {
  outlines.clear();
  for (const r of input.outlines) {
    if (r && typeof r.managerId === "string" && typeof r.employeeId === "string") {
      outlines.set(outlineKey(r.managerId, r.employeeId), r);
    }
  }
  servicePrefs.clear();
  for (const r of input.servicePrefs) {
    if (r && typeof r.subject === "string") servicePrefs.set(r.subject, r);
  }
  return { outlines: outlines.size, servicePrefs: servicePrefs.size };
}

export function clearWorkspacePrefsForTesting(): void {
  outlines.clear();
  servicePrefs.clear();
}
