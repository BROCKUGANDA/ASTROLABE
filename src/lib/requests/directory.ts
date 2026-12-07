/**
 * ASTROLABE — Versioned owner directory (PRD §12 routing, §23 edge case 21).
 *
 * Why this exists as data and not as code: routing is configuration. A demo has
 * to be able to say "the AUH IT desk is a different human from the DXB IT desk,
 * and every role has a named backup" without touching a matcher. Every person
 * referenced here is an id that already exists in the pack's owner set
 * (`owners` / `managers` / `hrbps`), because an assignee outside that set is
 * unroutable and the engine fires RQ-05 on it.
 *
 * Resolution rungs (in order, first hit wins — the whole path is returned so a
 * reviewer can see which rung decided, not just who was chosen):
 *   1. step owner          — a step with a standing named owner (visa, payroll)
 *   2. location queue      — the queue that works this (request_type, location)
 *   3. functional fallback — the group that owns the request type functionally
 *   4. HRBP of record      — the employee's own HRBP
 *   5. E_NO_OWNER          — nobody resolvable; the response names who was told
 *                            instead, so the employee never gets a bare error.
 *
 * Every rung carries a backup so an unanswered escalation can be re-routed to a
 * named second human (see src/lib/escalations/store.ts).
 */

import {
  getOwner,
  hrbps as ALL_HRBPS,
  type Employee,
  type Location,
  type Owner,
  type RequestType,
} from "@/lib/data/pack";
import { persistRecord } from "@/lib/persistence/durable";
import { engineNow } from "@/lib/engine/clock";

export const OWNER_DIRECTORY_VERSION = "owner-directory-1.2.0";

/** A routing slot: the named primary and the named human behind them. */
export interface OwnerSlot {
  primary: string;
  backup: string;
  /** Who actually answers, for the audit trail ("IT counter, Dubai"). */
  queue?: string;
}

/**
 * A window in which a named person is not at their desk (flagship directive
 * §7 — owner availability handling and backup routing).
 *
 * Availability is part of the directory, not a note in someone's inbox, so it
 * is versioned, reviewed by a second human and rolled back with everything
 * else. While a window is open, the primary's named backup covers the queue —
 * and the resolution records both, so the trail says "Omar Farouk is away
 * until 22 Oct; Fatima Al-Mansouri is covering" rather than quietly swapping
 * a name.
 */
export interface AvailabilityWindow {
  from: string;
  to: string;
  reason: string;
}

/** Rung 3 — the group that owns each request type when no queue matches. */
export const FUNCTIONAL_GROUP: Record<RequestType, Owner["group"]> = {
  it_kit: "IT",
  system_access: "IT",
  visa: "Immigration",
  relocation: "Mobility",
  payroll: "Payroll",
  training: "Learning",
  facilities: "Facilities",
  manager_handover: "HR",
};

/** Owner-group primaries. A group with no entry here cannot be routed. */
export const GROUP_OWNERS: Record<Owner["group"], OwnerSlot> = {
  IT: { primary: "O-IT-1", backup: "O-IT-2" },
  HR: { primary: "O-HR-1", backup: "O-HR-2" },
  Learning: { primary: "O-LEARN-1", backup: "O-HR-1" },
  Facilities: { primary: "O-FAC-1", backup: "O-HR-1" },
  Mobility: { primary: "O-HR-2", backup: "O-HR-1" },
  Payroll: { primary: "O-PAY-1", backup: "O-HR-1" },
  Immigration: { primary: "O-IMM-1", backup: "O-HR-1" },
};

/**
 * Rung 1 — steps with a STANDING named owner. Immigration is the single owner of
 * visa status in every emirate (relocation-policy/immigration-policy#timeline),
 * so a visa step must not be re-queued by location. Steps absent from this table
 * are counter work and fall to the location queue — that is the point.
 */
export const STEP_OWNERS: Record<string, OwnerSlot> = {
  ob_visa_application: {
    primary: "O-IMM-1",
    backup: "O-HR-1",
    queue: "Immigration desk — single owner of visa status",
  },
  ob_relocation_allowance: {
    primary: "O-HR-2",
    backup: "O-HR-1",
    queue: "Mobility desk — allowance",
  },
  mb_payroll_change: { primary: "O-PAY-1", backup: "O-HR-1", queue: "Payroll — transfer cutoff" },
};

/**
 * Rung 2 — the queue that works a (request_type, location) pair. Deliberately
 * sparse: SHJ and REMOTE have no on-the-ground IT, facilities or access counter
 * in the pack, so those keys are ABSENT and resolution falls through to the
 * functional fallback with the miss recorded in the path. That fall-through is
 * the auditable difference between "we know who does this here" and "we guessed".
 */
export const LOCATION_QUEUES: Record<string, OwnerSlot> = {
  "it_kit:DXB": { primary: "O-IT-1", backup: "O-IT-2", queue: "IT counter — Dubai (DXB)" },
  "it_kit:AUH": { primary: "O-IT-2", backup: "O-IT-1", queue: "IT counter — Abu Dhabi (AUH)" },
  "system_access:DXB": { primary: "O-IT-2", backup: "O-IT-1", queue: "Access desk — Dubai (DXB)" },
  "system_access:AUH": {
    primary: "O-IT-1",
    backup: "O-IT-2",
    queue: "Access desk — Abu Dhabi (AUH)",
  },
  "facilities:DXB": {
    primary: "O-FAC-1",
    backup: "O-HR-1",
    queue: "Facilities counter — Dubai (DXB)",
  },
  "facilities:AUH": {
    primary: "O-FAC-1",
    backup: "O-HR-2",
    queue: "Facilities counter — Abu Dhabi (AUH)",
  },
  "visa:DXB": { primary: "O-IMM-1", backup: "O-HR-1", queue: "Immigration desk — Dubai (DXB)" },
  "visa:AUH": { primary: "O-IMM-1", backup: "O-HR-2", queue: "Immigration desk — Abu Dhabi (AUH)" },
  "relocation:DXB": { primary: "O-HR-2", backup: "O-HR-1", queue: "Mobility desk — Dubai (DXB)" },
  "relocation:AUH": {
    primary: "O-HR-2",
    backup: "HRBP-2",
    queue: "Mobility desk — Abu Dhabi (AUH)",
  },
  "payroll:DXB": { primary: "O-PAY-1", backup: "O-HR-1", queue: "Payroll — Dubai (DXB)" },
  "payroll:AUH": { primary: "O-PAY-1", backup: "HRBP-2", queue: "Payroll — Abu Dhabi (AUH)" },
  "training:DXB": { primary: "O-LEARN-1", backup: "O-HR-1", queue: "Learning — Dubai (DXB)" },
  "training:AUH": { primary: "O-LEARN-1", backup: "HRBP-2", queue: "Learning — Abu Dhabi (AUH)" },
  "manager_handover:DXB": {
    primary: "MGR-1",
    backup: "HRBP-1",
    queue: "People team — Dubai (DXB)",
  },
  "manager_handover:AUH": {
    primary: "MGR-2",
    backup: "HRBP-2",
    queue: "People team — Abu Dhabi (AUH)",
  },
};

/**
 * Rung 4 — the HRBP backup rotation. An escalation sits with the HRBP of record;
 * if that person does not acknowledge inside the SLA it moves to their named
 * backup, not to "the HR team".
 */
export const HRBP_ROTATION: Record<string, string> = {
  "HRBP-1": "HRBP-2",
  "HRBP-2": "HRBP-1",
};

/** Rung 5 — who is told when no rung above resolves. */
export const DUTY_CONTACT: OwnerSlot = { primary: "HRBP-1", backup: "HRBP-2" };

/**
 * Who is away, and when (flagship directive §7). This is configuration in the
 * directory so it is reviewed and rolled back like every other change. The
 * default ships one live absence and one planned one, so the cover behaviour
 * is demonstrable without an administrator having to configure anything.
 */
export const OWNER_AVAILABILITY: Record<string, AvailabilityWindow[]> = {
  "O-FAC-1": [
    {
      from: "2024-10-18T00:00:00Z",
      to: "2024-10-22T00:00:00Z",
      reason: "Annual leave",
    },
  ],
  "O-PAY-1": [
    {
      from: "2024-10-21T00:00:00Z",
      to: "2024-10-24T00:00:00Z",
      reason: "Planned leave — cover confirmed",
    },
  ],
};

/** The shape a resolver reads, so a test can hand in a hole-ridden copy. */
export interface OwnerDirectory {
  version: string;
  stepOwners: Record<string, OwnerSlot>;
  groupOwners: Record<string, OwnerSlot>;
  locationQueues: Record<string, OwnerSlot>;
  hrbpRotation: Record<string, string>;
  /** null models a directory with no duty rota at all — the true terminal case. */
  dutyContact: OwnerSlot | null;
  /** Windows in which a named person is away. Absent means everybody is at their desk. */
  availability?: Record<string, AvailabilityWindow[]>;
}

export const DEFAULT_DIRECTORY: OwnerDirectory = {
  version: OWNER_DIRECTORY_VERSION,
  stepOwners: STEP_OWNERS,
  groupOwners: GROUP_OWNERS,
  locationQueues: LOCATION_QUEUES,
  hrbpRotation: HRBP_ROTATION,
  dutyContact: DUTY_CONTACT,
  availability: OWNER_AVAILABILITY,
};

/**
 * Is this person at their desk at this instant?
 *
 * A window with no `to` is open-ended — an absence that started and has no
 * published end. The answer carries the covering human so the caller can
 * route the work and explain the route at the same time.
 */
export interface AvailabilityStatus {
  ownerId: string;
  available: boolean;
  /** When the current absence ends, when it is known. */
  until: string | null;
  reason: string | null;
  /** The window that applies, when one does. */
  window: AvailabilityWindow | null;
}

export function ownerAvailability(
  directory: OwnerDirectory,
  ownerId: string | null | undefined,
  at: Date = engineNow(),
): AvailabilityStatus {
  const base: AvailabilityStatus = {
    ownerId: ownerId ?? "",
    available: true,
    until: null,
    reason: null,
    window: null,
  };
  if (!ownerId) return base;
  const windows = directory.availability?.[ownerId] ?? [];
  const stamp = at.getTime();
  for (const window of windows) {
    const from = new Date(window.from).getTime();
    const to = window.to ? new Date(window.to).getTime() : Number.POSITIVE_INFINITY;
    if (stamp >= from && stamp < to) {
      return {
        ownerId,
        available: false,
        until: window.to || null,
        reason: window.reason,
        window,
      };
    }
  }
  return base;
}

/** Every owner with a recorded absence, for the service directory's view. */
export function availabilityRows(
  directory: OwnerDirectory = activeDirectory(),
  at: Date = engineNow(),
): {
  ownerId: string;
  name: string;
  available: boolean;
  until: string | null;
  reason: string | null;
  window: AvailabilityWindow | null;
}[] {
  return Object.entries(directory.availability ?? {}).map(([ownerId, windows]) => {
    const status = ownerAvailability(directory, ownerId, at);
    return {
      ownerId,
      name: personById(ownerId)?.name ?? ownerId,
      available: status.available,
      until: status.until,
      reason: status.reason,
      window: status.window ?? windows[0] ?? null,
    };
  });
}

export function queueKey(type: RequestType, location: Location | string): string {
  return `${type}:${location}`;
}

/** Resolve an id to a named human. Returns null when the directory cannot name anyone. */
export function personById(id: string | null | undefined): Owner | null {
  if (!id) return null;
  return getOwner(id) ?? null;
}

export function slotPeople(slot: OwnerSlot | null | undefined): {
  owner: Owner | null;
  backup: Owner | null;
} {
  if (!slot) return { owner: null, backup: null };
  return { owner: personById(slot.primary), backup: personById(slot.backup) };
}

/**
 * The named second human behind an owner. Searches the slots that name that id
 * as primary, then the HRBP rotation. Used by the acknowledgement re-route so a
 * lapsed escalation lands on a person, not on a queue.
 */
export function backupFor(directory: OwnerDirectory, ownerId: string): Owner | null {
  const slots: (OwnerSlot | undefined)[] = [
    ...Object.values(directory.stepOwners),
    ...Object.values(directory.locationQueues),
    ...Object.values(directory.groupOwners),
  ];
  for (const slot of slots) {
    if (slot && slot.primary === ownerId && slot.backup) return personById(slot.backup);
  }
  const rotated = directory.hrbpRotation[ownerId];
  if (rotated) return personById(rotated);
  return null;
}

export type ResolutionRung =
  "step_owner" | "location_queue" | "functional_fallback" | "hrbp_of_record" | "no_owner";

export interface NoOwnerInfo {
  code: "E_NO_OWNER";
  /** The named human who was told instead, or null when nobody could be named. */
  toldInstead: { name: string; role: string; email: string } | null;
  /** Operations-facing: what the routing did and why. */
  message: string;
  /** Employee-facing, grade 6, EN/AR pair. */
  employeeMessage: { en: string; ar: string };
}

export interface OwnerResolution {
  owner: Owner | null;
  backup: Owner | null;
  /** Every rung visited, including the misses — this is the audit trail. */
  path: string[];
  rung: ResolutionRung;
  fallbackUsed: boolean;
  queueLabel?: string;
  directoryVersion: string;
  /**
   * Set when the slot's primary is away and a backup is covering. The
   * resolution names both humans: accountability stays with the primary, the
   * work goes to the cover.
   */
  cover?: {
    primaryId: string;
    coveringId: string | null;
    until: string | null;
    reason: string | null;
  };
  noOwner?: NoOwnerInfo;
}

/**
 * Walk the rungs. Pure: takes the request type, the employee (for location and
 * HRBP of record) and the step the request came from, and returns the named
 * owner, the named backup and the full path taken.
 */
export function resolveOwnerFromDirectory(
  type: RequestType,
  employee: Employee,
  options: {
    /** The journey step that produced this request, when there is one. */
    stepKey?: string | null;
    directory?: OwnerDirectory;
    /** Explicit location — the intake form's delivery-location / site answer. */
    location?: Location | string;
    /** The instant the availability of an owner is judged at. */
    asOf?: Date;
  } = {},
): OwnerResolution {
  const directory = options.directory ?? activeDirectory();
  const location = (options.location ?? employee.location) as Location | string;
  const path: string[] = [`directory:${directory.version}`];
  const asOf = options.asOf ?? engineNow();

  /**
   * Choose the human for a slot, honouring availability. The primary keeps
   * accountability; when they are away the named backup covers, and the path
   * says so. When nobody can cover, the primary still gets the work — an
   * absent owner is a slow owner, not an unroutable one.
   */
  const choose = (
    slot: OwnerSlot | undefined,
  ): {
    owner: Owner | null;
    backup: Owner | null;
    cover?: OwnerResolution["cover"];
    queueLabel?: string;
  } | null => {
    if (!slot) return null;
    const { owner, backup } = slotPeople(slot);
    if (!owner) return null;
    const status = ownerAvailability(directory, owner.id, asOf);
    if (status.available) {
      return { owner, backup, queueLabel: slot.queue };
    }
    const backupStatus = backup ? ownerAvailability(directory, backup.id, asOf) : null;
    if (backup && backupStatus?.available) {
      path.push(`availability_cover:${owner.id}→${backup.id}(${status.reason ?? "away"})`);
      return {
        owner: backup,
        backup: owner,
        cover: {
          primaryId: owner.id,
          coveringId: backup.id,
          until: status.until,
          reason: status.reason,
        },
        queueLabel: slot.queue,
      };
    }
    path.push(`availability_uncovered:${owner.id}(${status.reason ?? "away"})`);
    return {
      owner,
      backup,
      cover: {
        primaryId: owner.id,
        coveringId: null,
        until: status.until,
        reason: status.reason,
      },
      queueLabel: slot.queue,
    };
  };

  // Rung 1 — a step with a standing named owner.
  const stepKey = options.stepKey ?? null;
  const stepSlot = stepKey ? directory.stepOwners[stepKey] : undefined;
  if (stepSlot) {
    const chosen = choose(stepSlot);
    if (chosen?.owner) {
      path.push(`1_step_owner:${stepKey}→${chosen.owner.id}`);
      return {
        owner: chosen.owner,
        backup: chosen.backup,
        path,
        rung: "step_owner",
        fallbackUsed: false,
        queueLabel: chosen.queueLabel,
        directoryVersion: directory.version,
        cover: chosen.cover,
      };
    }
    path.push(`1_step_owner:${stepKey}→unresolvable(${stepSlot.primary})`);
  } else {
    path.push(`1_step_owner:${stepKey ?? "no_step"}→miss`);
  }

  // Rung 2 — the queue that works (request_type, location). The location is part
  // of the key, so DXB and AUH can be different humans on purpose.
  const key = queueKey(type, location);
  const queueSlot = directory.locationQueues[key];
  if (queueSlot) {
    const chosen = choose(queueSlot);
    if (chosen?.owner) {
      path.push(`2_location_queue:${key}→${chosen.owner.id}`);
      return {
        owner: chosen.owner,
        backup: chosen.backup,
        path,
        rung: "location_queue",
        fallbackUsed: false,
        queueLabel: chosen.queueLabel,
        directoryVersion: directory.version,
        cover: chosen.cover,
      };
    }
    path.push(`2_location_queue:${key}→unresolvable(${queueSlot.primary})`);
  } else {
    path.push(`2_location_queue:${key}→miss`);
  }

  // Rung 3 — functional fallback: whichever group owns this type.
  const functionalGroup = FUNCTIONAL_GROUP[type];
  const fallbackSlot = functionalGroup ? directory.groupOwners[functionalGroup] : undefined;
  const fallback = choose(fallbackSlot);
  if (fallback?.owner) {
    path.push(`3_functional_fallback:${functionalGroup}→${fallback.owner.id}`);
    return {
      owner: fallback.owner,
      backup: fallback.backup,
      path,
      rung: "functional_fallback",
      fallbackUsed: true,
      queueLabel: fallback.queueLabel,
      directoryVersion: directory.version,
      cover: fallback.cover,
    };
  }
  path.push(`3_functional_fallback:${functionalGroup ?? "none"}→miss`);

  // Rung 4 — the HRBP of record. When they are away, their named rotation
  // partner covers — the escalation still names a person.
  const hrbp = personById(employee.hrbpId);
  if (hrbp) {
    const hrbpStatus = ownerAvailability(directory, hrbp.id, asOf);
    const rotated = personById(directory.hrbpRotation[hrbp.id]);
    const rotatedStatus = rotated ? ownerAvailability(directory, rotated.id, asOf) : null;
    if (!hrbpStatus.available && rotated && rotatedStatus?.available) {
      path.push(`4_hrbp_of_record:${hrbp.id}→cover:${rotated.id}(${hrbpStatus.reason ?? "away"})`);
      return {
        owner: rotated,
        backup: hrbp,
        path,
        rung: "hrbp_of_record",
        fallbackUsed: true,
        queueLabel: `HRBP of record — ${employee.team}`,
        directoryVersion: directory.version,
        cover: {
          primaryId: hrbp.id,
          coveringId: rotated.id,
          until: hrbpStatus.until,
          reason: hrbpStatus.reason,
        },
      };
    }
    path.push(`4_hrbp_of_record:${hrbp.id}`);
    return {
      owner: hrbp,
      backup: personById(directory.hrbpRotation[hrbp.id]),
      path,
      rung: "hrbp_of_record",
      fallbackUsed: true,
      queueLabel: `HRBP of record — ${employee.team}`,
      directoryVersion: directory.version,
      cover: hrbpStatus.available
        ? undefined
        : {
            primaryId: hrbp.id,
            coveringId: null,
            until: hrbpStatus.until,
            reason: hrbpStatus.reason,
          },
    };
  }
  path.push(`4_hrbp_of_record:${employee.hrbpId || "none"}→miss`);

  // Rung 5 — explicit E_NO_OWNER that names who was told instead.
  const duty = slotPeople(directory.dutyContact);
  const toldInstead = duty.owner
    ? { name: duty.owner.name, role: duty.owner.role, email: duty.owner.email }
    : null;
  path.push(
    toldInstead ? `5_no_owner:told_instead=${duty.owner?.id}` : "5_no_owner:nobody_to_tell",
  );

  const message = toldInstead
    ? `No service owner could be resolved for ${type} at ${location}. The case was handed to ${toldInstead.name} (${toldInstead.role}, ${toldInstead.email}).`
    : `No service owner could be resolved for ${type} at ${location}, and the directory names no duty contact. The case is parked in the HR queue with no named owner.`;

  return {
    owner: null,
    backup: duty.backup,
    path,
    rung: "no_owner",
    fallbackUsed: true,
    directoryVersion: directory.version,
    noOwner: {
      code: "E_NO_OWNER",
      toldInstead,
      message,
      employeeMessage: {
        en: toldInstead
          ? `We could not find the team that handles ${TYPE_PLAIN[type]}. ${toldInstead.name} in HR has it now and will come back to you.`
          : `We could not find the team that handles ${TYPE_PLAIN[type]}, and we have no named person yet. Your request is saved and someone in HR will come back to you.`,
        ar: toldInstead
          ? `لم نجد الفريق الذي يتعامل مع ${TYPE_PLAIN_AR[type]}. القضية الآن عند ${toldInstead.name} من الموارد البشرية، وسيعود إليك.`
          : `لم نجد الفريق الذي يتعامل مع ${TYPE_PLAIN_AR[type]}، وليس لدينا شخص مسمّى بعد. طلبك محفوظ وسيعود إليك شخص من الموارد البشرية.`,
      },
    },
  };
}

const TYPE_PLAIN: Record<RequestType, string> = {
  it_kit: "your laptop and phone",
  system_access: "your system access",
  visa: "your visa",
  relocation: "your move",
  payroll: "your pay",
  training: "your training",
  facilities: "your badge and desk",
  manager_handover: "your handover",
};

const TYPE_PLAIN_AR: Record<RequestType, string> = {
  it_kit: "حاسوبك وهاتفك",
  system_access: "الوصول إلى أنظمتك",
  visa: "تأشيرتك",
  relocation: "انتقالك",
  payroll: "رواتبك",
  training: "تدريبك",
  facilities: "بطاقتك ومكتبك",
  manager_handover: "تسليم عملك",
};

/** Every id the directory can name — used to keep routing honest in tests. */
export function directoryKnownIds(directory: OwnerDirectory = activeDirectory()): string[] {
  const ids = new Set<string>();
  const slots = [
    ...Object.values(directory.stepOwners),
    ...Object.values(directory.groupOwners),
    ...Object.values(directory.locationQueues),
  ];
  for (const slot of slots) {
    if (personById(slot.primary)) ids.add(slot.primary);
    if (personById(slot.backup)) ids.add(slot.backup);
  }
  for (const [id, backup] of Object.entries(directory.hrbpRotation)) {
    if (personById(id)) ids.add(id);
    if (personById(backup)) ids.add(backup);
  }
  if (directory.dutyContact) {
    if (personById(directory.dutyContact.primary)) ids.add(directory.dutyContact.primary);
    if (personById(directory.dutyContact.backup)) ids.add(directory.dutyContact.backup);
  }
  return [...ids];
}

/** HRBP ids in the pack — kept here so consumers do not re-derive them. */
export function allHrbpIds(): string[] {
  return ALL_HRBPS.map((h) => h.id);
}

/* ============================================================
   Versioned directory registry (flagship directive §5/§8D)

   The directory above is configuration, and configuration that can only
   change in code is not administration. This registry keeps immutable
   versions with a draft → in_review → approved → published lifecycle,
   four-eyes approval, rollback and the same append-only history shape the
   workflow and policy registries use. Routing reads `activeDirectory()`.
   ============================================================ */

export type DirectoryVersionStatus =
  "draft" | "in_review" | "approved" | "published" | "superseded" | "rejected" | "rolled_back";

export interface DirectoryHistoryEntry {
  at: string;
  actor: string;
  action: string;
  detail: string;
}

export interface DirectoryVersion {
  id: string;
  version: string;
  status: DirectoryVersionStatus;
  directory: OwnerDirectory;
  note: string;
  authorId: string;
  approverId: string | null;
  createdAt: string;
  updatedAt: string;
  history: DirectoryHistoryEntry[];
}

const directoryVersions = new Map<string, DirectoryVersion>();
let activeDirectoryRef: OwnerDirectory = DEFAULT_DIRECTORY;
let directorySequence = 0;

function cloneSlot(slot: OwnerSlot): OwnerSlot {
  return { ...slot };
}

export function cloneDirectory(d: OwnerDirectory): OwnerDirectory {
  const map = (source: Record<string, OwnerSlot>): Record<string, OwnerSlot> =>
    Object.fromEntries(Object.entries(source).map(([k, v]) => [k, cloneSlot(v)]));
  return {
    version: d.version,
    stepOwners: map(d.stepOwners),
    groupOwners: map(d.groupOwners),
    locationQueues: map(d.locationQueues),
    hrbpRotation: { ...d.hrbpRotation },
    dutyContact: d.dutyContact ? cloneSlot(d.dutyContact) : null,
    availability: Object.fromEntries(
      Object.entries(d.availability ?? {}).map(([k, windows]) => [
        k,
        windows.map((w) => ({ ...w })),
      ]),
    ),
  };
}

function cloneVersion(v: DirectoryVersion): DirectoryVersion {
  return {
    ...v,
    directory: cloneDirectory(v.directory),
    history: v.history.map((h) => ({ ...h })),
  };
}

/** The directory routing actually reads. Starts as the shipped default. */
export function activeDirectory(): OwnerDirectory {
  return cloneDirectory(activeDirectoryRef);
}

export function listDirectoryVersions(): DirectoryVersion[] {
  return [...directoryVersions.values()]
    .map(cloneVersion)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
}

export function directoryVersionById(id: string): DirectoryVersion | null {
  const v = directoryVersions.get(id);
  return v ? cloneVersion(v) : null;
}

export function currentPublishedDirectory(): DirectoryVersion | null {
  const found = [...directoryVersions.values()].find((v) => v.status === "published");
  return found ? cloneVersion(found) : null;
}

/** Every slot the directory can name, with a human label for the editor. */
export interface DirectorySlotRow {
  kind: "group" | "queue" | "step" | "duty";
  key: string;
  label: string;
  primary: string;
  backup: string;
}

export function directorySlotRows(d: OwnerDirectory = activeDirectoryRef): DirectorySlotRow[] {
  const rows: DirectorySlotRow[] = [];
  for (const [key, slot] of Object.entries(d.groupOwners)) {
    rows.push({ kind: "group", key, label: `Group · ${key}`, ...slot });
  }
  for (const [key, slot] of Object.entries(d.locationQueues)) {
    rows.push({ kind: "queue", key, label: `Queue · ${slot.queue ?? key}`, ...slot });
  }
  for (const [key, slot] of Object.entries(d.stepOwners)) {
    rows.push({ kind: "step", key, label: `Step · ${key}`, ...slot });
  }
  if (d.dutyContact) {
    rows.push({ kind: "duty", key: "duty", label: "Duty contact", ...d.dutyContact });
  }
  return rows;
}

/** Problems a version would ship, as plain sentences. Empty means publishable. */
export function validateDirectory(d: OwnerDirectory): string[] {
  const problems: string[] = [];
  const checkSlot = (label: string, slot: OwnerSlot) => {
    if (!slot.primary) {
      problems.push(`${label}: a primary owner is required.`);
    } else if (!personById(slot.primary)) {
      problems.push(`${label}: primary "${slot.primary}" is not a person the pack knows.`);
    }
    if (slot.backup && !personById(slot.backup)) {
      problems.push(`${label}: backup "${slot.backup}" is not a person the pack knows.`);
    }
    if (slot.backup && slot.backup === slot.primary) {
      problems.push(`${label}: the backup must be a different human from the primary.`);
    }
  };
  for (const [k, s] of Object.entries(d.groupOwners)) checkSlot(`group ${k}`, s);
  for (const [k, s] of Object.entries(d.locationQueues)) checkSlot(`queue ${k}`, s);
  for (const [k, s] of Object.entries(d.stepOwners)) checkSlot(`step ${k}`, s);
  if (d.dutyContact) checkSlot("duty contact", d.dutyContact);
  else problems.push("duty contact: a terminal contact is required when no rung resolves.");
  for (const [who, backup] of Object.entries(d.hrbpRotation)) {
    if (!personById(who)) problems.push(`HRBP rotation: "${who}" is not a known person.`);
    if (!personById(backup)) problems.push(`HRBP rotation: backup "${backup}" is not known.`);
  }
  for (const [who, windows] of Object.entries(d.availability ?? {})) {
    if (!personById(who)) {
      problems.push(`availability: "${who}" is not a person the pack knows.`);
    }
    for (const window of windows) {
      const from = new Date(window.from).getTime();
      const to = window.to ? new Date(window.to).getTime() : Number.POSITIVE_INFINITY;
      if (!Number.isFinite(from)) {
        problems.push(`availability for ${who}: "${window.from}" is not a date.`);
      }
      if (Number.isFinite(to) && to <= from) {
        problems.push(`availability for ${who}: the window ends before it starts.`);
      }
      if (!window.reason?.trim()) {
        problems.push(`availability for ${who}: say why they are away.`);
      }
    }
  }
  if (Object.keys(d.groupOwners).length === 0)
    problems.push("at least one owner group is required.");
  return problems;
}

function versionTriple(v: string): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)$/.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function nextVersionString(): string {
  const candidates = [
    activeDirectoryRef.version,
    ...[...directoryVersions.values()].map((v) => v.version),
  ]
    .map(versionTriple)
    .filter((t): t is [number, number, number] => t !== null)
    .sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  const max = candidates[candidates.length - 1] ?? [1, 1, 0];
  const prefix = activeDirectoryRef.version.replace(/\d+\.\d+\.\d+$/, "");
  return `${prefix}${max[0]}.${max[1] + 1}.0`;
}

function stampVersion(
  v: DirectoryVersion,
  actor: string,
  action: string,
  detail: string,
  at: string,
): void {
  v.updatedAt = at;
  v.history.push({ at, actor, action, detail });
  persistRecord("directory", v.id, v);
}

export function createDirectoryDraft(input: {
  authorId: string;
  note: string;
  directory: OwnerDirectory;
  nowIso?: string;
}): DirectoryVersion {
  if (!input.authorId) throw new Error("directory_author_required: a named author is required");
  if (!input.note?.trim()) throw new Error("directory_note_required: describe the change");
  const problems = validateDirectory(input.directory);
  if (problems.length > 0) {
    throw new Error(`directory_invalid: ${problems.join(" ")}`);
  }
  const at = input.nowIso ?? new Date().toISOString();
  const id = `DIR-${String(++directorySequence).padStart(4, "0")}`;
  const draft: DirectoryVersion = {
    id,
    version: nextVersionString(),
    status: "draft",
    directory: cloneDirectory(input.directory),
    note: input.note.trim(),
    authorId: input.authorId,
    approverId: null,
    createdAt: at,
    updatedAt: at,
    history: [{ at, actor: input.authorId, action: "created", detail: input.note.trim() }],
  };
  directoryVersions.set(id, draft);
  persistRecord("directory", id, draft);
  return cloneVersion(draft);
}

function requireDirectoryVersion(id: string): DirectoryVersion {
  const v = directoryVersions.get(id);
  if (!v) throw new Error(`directory_version_not_found: ${id}`);
  return v;
}

export function submitDirectoryVersion(
  id: string,
  actorId: string,
  nowIso?: string,
): DirectoryVersion {
  const v = requireDirectoryVersion(id);
  if (v.status !== "draft") throw new Error(`directory_not_draft: cannot submit from ${v.status}`);
  const at = nowIso ?? new Date().toISOString();
  v.status = "in_review";
  stampVersion(v, actorId, "submitted", "Submitted for a second human to review.", at);
  return cloneVersion(v);
}

function requireDirectoryFourEyes(v: DirectoryVersion, actorId: string, action: string): void {
  if (!actorId) throw new Error(`directory_approver_required: ${action} needs a named human`);
  if (actorId === v.authorId) {
    throw new Error("directory_four_eyes: the author cannot approve or publish their own change");
  }
}

export function approveDirectoryVersion(
  id: string,
  approverId: string,
  nowIso?: string,
): DirectoryVersion {
  const v = requireDirectoryVersion(id);
  if (v.status !== "in_review")
    throw new Error(`directory_not_in_review: cannot approve from ${v.status}`);
  requireDirectoryFourEyes(v, approverId, "approval");
  const at = nowIso ?? new Date().toISOString();
  v.status = "approved";
  v.approverId = approverId;
  stampVersion(v, approverId, "approved", "Approved by a second human.", at);
  return cloneVersion(v);
}

export function rejectDirectoryVersion(
  id: string,
  approverId: string,
  reason: string,
  nowIso?: string,
): DirectoryVersion {
  const v = requireDirectoryVersion(id);
  if (v.status !== "in_review")
    throw new Error(`directory_not_in_review: cannot reject from ${v.status}`);
  requireDirectoryFourEyes(v, approverId, "rejection");
  if (!reason?.trim()) throw new Error("directory_reject_reason_required: give a reason");
  const at = nowIso ?? new Date().toISOString();
  v.status = "rejected";
  v.approverId = approverId;
  stampVersion(v, approverId, "rejected", reason.trim(), at);
  return cloneVersion(v);
}

export function publishDirectoryVersion(
  id: string,
  publisherId: string,
  nowIso?: string,
): DirectoryVersion {
  const v = requireDirectoryVersion(id);
  if (v.status !== "approved")
    throw new Error(`directory_not_approved: cannot publish from ${v.status}`);
  requireDirectoryFourEyes(v, publisherId, "publishing");
  const problems = validateDirectory(v.directory);
  if (problems.length > 0) throw new Error(`directory_invalid: ${problems.join(" ")}`);
  const at = nowIso ?? new Date().toISOString();
  for (const other of directoryVersions.values()) {
    if (other.id !== v.id && other.status === "published") {
      other.status = "superseded";
      stampVersion(other, publisherId, "superseded", `Replaced by ${v.id}.`, at);
    }
  }
  v.status = "published";
  v.directory = { ...cloneDirectory(v.directory), version: v.version };
  activeDirectoryRef = cloneDirectory(v.directory);
  stampVersion(v, publisherId, "published", "Live for routing in this process.", at);
  return cloneVersion(v);
}

export function rollbackDirectoryVersion(
  id: string,
  actorId: string,
  nowIso?: string,
): DirectoryVersion {
  const target = requireDirectoryVersion(id);
  if (!["superseded", "rolled_back", "published"].includes(target.status)) {
    throw new Error(`directory_not_rollbackable: ${id} is ${target.status}`);
  }
  const at = nowIso ?? new Date().toISOString();
  for (const other of directoryVersions.values()) {
    if (other.id !== target.id && other.status === "published") {
      other.status = "rolled_back";
      stampVersion(other, actorId, "rolled_back", `Rolled back to ${target.id}.`, at);
    }
  }
  target.status = "published";
  target.directory = { ...cloneDirectory(target.directory), version: target.version };
  activeDirectoryRef = cloneDirectory(target.directory);
  stampVersion(target, actorId, "rolled_back_to", "Restored as the live directory.", at);
  return cloneVersion(target);
}

/** Boot restore from the durable journal. Returns the live version id, if any. */
export function restoreDirectoryVersions(rows: DirectoryVersion[]): string | null {
  directoryVersions.clear();
  activeDirectoryRef = DEFAULT_DIRECTORY;
  for (const v of rows) {
    directoryVersions.set(v.id, cloneVersion(v));
    const n = Number(v.id.replace(/\D/g, ""));
    if (Number.isFinite(n)) directorySequence = Math.max(directorySequence, n);
  }
  const published = [...directoryVersions.values()].find((v) => v.status === "published");
  if (published) activeDirectoryRef = cloneDirectory(published.directory);
  return published?.id ?? null;
}

/** Test/seed reset. Production code never clears the registry. */
export function clearDirectoryForTesting(): void {
  directoryVersions.clear();
  activeDirectoryRef = DEFAULT_DIRECTORY;
  directorySequence = 0;
}
