/**
 * ASTROLABE — Emirates Operations Centre aggregation (flagship directive §8A/D).
 *
 * One deterministic read model over the event log, the request ledger and the
 * escalation store: request volumes, SLA breaches, pending acknowledgements,
 * outstanding tasks, queue health, bottlenecks, escalations and resolution
 * history. Every number is derived at `asOf` from data the platform already
 * owns — nothing here is stored twice, and replaying the same inputs yields
 * byte-identical output.
 *
 * Privacy shape (unchanged from the rest of the platform): bottlenecks are
 * owner GROUPS and queues, never ranked people; band distribution is an
 * aggregate process-health count with no employee attached. The route that
 * serves this is role-gated (`ops.dashboard`) and audited.
 */

import {
  employees as PACK_EMPLOYEES,
  type Employee,
  type Owner,
  type ServiceRequest,
} from "@/lib/data/pack";
import { assess, packData, type EngineData } from "@/lib/engine/assess";
import { buildGraph } from "@/lib/engine/graph";
import { computeStepStates } from "@/lib/engine/state";
import { addWorkingHours, calendarFor } from "@/lib/engine/calendar";
import {
  GROUP_OWNERS,
  personById,
  activeDirectory,
  ownerAvailability,
  backupFor,
} from "@/lib/requests/directory";
import { requestTimeline, acknowledgeLatency, resolveLatency } from "@/lib/requests/lifecycle";
import { currentPublishedWorkflow } from "@/lib/ops/workflows";

export interface EscalationSummary {
  id: string;
  employeeId: string;
  createdAt: string;
  ackDeadlineAt: string;
  acknowledgedAt: string | null;
  reroutedAt: string | null;
}

export interface QueueHealth {
  ownerGroup: string;
  primary: { id: string; name: string } | null;
  backup: { id: string; name: string } | null;
  openRequests: number;
  breachedRequests: number;
  pendingAcknowledgement: number;
  reassignedRequests: number;
}

export interface Bottleneck {
  ownerGroup: string;
  stage: string;
  openSteps: number;
  breachedSteps: number;
  /** Median working hours open over clocked steps; null when none is clocked. */
  medianWorkingHoursOpen: number | null;
  clockedSteps: number;
  employeesAffected: number;
}

export interface OpsDashboard {
  asOf: string;
  employees: { total: number; onboarding: number; mobility: number };
  /** Process-health bands across the pack — friction of the journey, not of a person. */
  bandDistribution: Record<string, number>;
  requests: {
    total: number;
    open: number;
    resolved: number;
    byStatus: Record<string, number>;
    slaBreached: number;
    pendingAcknowledgement: number;
    reassigned: number;
    /** Submitted and still not acknowledged by any owner. */
    neverAcknowledged: number;
    /**
     * Requests whose named owner is away right now, and who is covering. The
     * absence is configuration in the versioned directory, so this is a
     * routing fact rather than an opinion.
     */
    ownerAway: {
      ref: string;
      ownerId: string;
      ownerName: string;
      coveringId: string | null;
      coveringName: string | null;
      until: string | null;
      reason: string | null;
    }[];
    /** Newest resolutions first — the resolution history an operator audits. */
    resolutionHistory: {
      ref: string;
      type: string;
      ownerGroup: string;
      resolvedAt: string;
      status: string;
      /** Working hours from submission to the terminal event, when measurable. */
      resolvedInWorkingHours: number | null;
      /** Working hours from submission to the first acknowledgement. */
      acknowledgedInWorkingHours: number | null;
    }[];
  };
  escalations: {
    total: number;
    active: number;
    pendingAcknowledgement: number;
    acknowledgementBreached: number;
    reroutedToBackup: number;
    acknowledged: number;
  };
  outstandingTasks: { openSteps: number; breachedSteps: number; hardBreachedSteps: number };
  queueHealth: QueueHealth[];
  bottlenecks: Bottleneck[];
  generatedFrom: {
    mapVersion: string;
    /** Hot-swapped workflow version currently live, or null when the pack map is live. */
    publishedWorkflowId: string | null;
    events: number;
    requests: number;
  };
}

const OPEN_REQUEST_STATUSES = new Set([
  "draft",
  "validated",
  "submitted",
  "acknowledged",
  "in_progress",
  "waiting_employee",
  "returned",
  "reassigned",
  "reopened",
]);

const RESOLVED_REQUEST_STATUSES = new Set(["resolved", "closed"]);

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const value = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  return Math.round(value * 10) / 10;
}

function personLabel(id: string): { id: string; name: string } | null {
  const p: Owner | null = personById(id);
  return p ? { id: p.id, name: p.name } : { id, name: id };
}

export function buildOpsDashboard(opts?: {
  asOf?: Date | string;
  data?: EngineData;
  employeeList?: Employee[];
  escalations?: EscalationSummary[];
}): OpsDashboard {
  const data = opts?.data ?? packData();
  const employeeList = opts?.employeeList ?? PACK_EMPLOYEES;
  const asOf = opts?.asOf ? new Date(opts.asOf) : new Date("2024-10-19T10:00:00Z");
  const escalations = opts?.escalations ?? [];
  const byId = new Map(employeeList.map((e) => [e.id, e]));

  // A request breaches when its working-calendar SLA deadline (its own
  // slaHours on the employee's location calendar) has passed while open.
  const requestDeadline = (r: ServiceRequest): string => {
    const emp = byId.get(r.employeeId);
    const cal = calendarFor(emp?.location ?? "DXB");
    const pauses = (emp?.leaveWindows ?? []).map((l) => ({
      from: l.from,
      to: l.to,
      reason: l.reason,
    }));
    return addWorkingHours(r.openedAt, r.slaHours, cal, pauses, new Date(r.openedAt));
  };
  const isOpen = (r: ServiceRequest) => OPEN_REQUEST_STATUSES.has(r.status);
  const isBreached = (r: ServiceRequest) =>
    isOpen(r) && new Date(requestDeadline(r)).getTime() <= asOf.getTime();

  const byStatus: Record<string, number> = {};
  for (const r of data.requests) byStatus[r.status] = (byStatus[r.status] ?? 0) + 1;

  // The resolution history is read from the request lifecycle log, so the
  // timestamp is when the request actually reached a terminal state and the
  // durations are measured rather than re-labelled open timestamps.
  const resolutionHistory = data.requests
    .filter((r) => RESOLVED_REQUEST_STATUSES.has(r.status))
    .map((r) => {
      const timeline = requestTimeline(r.id);
      const terminal = [...timeline]
        .reverse()
        .find((e) => e.kind === "resolved" || e.kind === "closed");
      const ack = acknowledgeLatency(r.id);
      const res = resolveLatency(r.id);
      return {
        ref: r.ref,
        type: r.type,
        ownerGroup: r.ownerGroup,
        resolvedAt: terminal?.occurredAt ?? r.openedAt,
        status: r.status,
        resolvedInWorkingHours: res?.workingHours ?? null,
        acknowledgedInWorkingHours: ack?.workingHours ?? null,
      };
    })
    .sort((a, b) => b.resolvedAt.localeCompare(a.resolvedAt))
    .slice(0, 20);

  // Owners who are away right now, and the requests sitting with them.
  const directory = activeDirectory();
  const ownerAway = data.requests
    .filter((r) => isOpen(r))
    .map((r) => {
      const status = ownerAvailability(directory, r.assignee, asOf);
      if (status.available) return null;
      // The named backup in the directory is the human who covers the queue.
      const cover = backupFor(directory, r.assignee);
      return {
        ref: r.ref,
        ownerId: r.assignee,
        ownerName: personById(r.assignee)?.name ?? r.assignee,
        coveringId: cover?.id ?? null,
        coveringName: cover?.name ?? null,
        until: status.until,
        reason: status.reason,
      };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);

  // Step-level outstanding work, derived per employee from the event log.
  const graph = buildGraph(data.steps);
  const bottleneckMap = new Map<string, Bottleneck & { hours: number[]; employees: Set<string> }>();
  let openSteps = 0;
  let breachedSteps = 0;
  let hardBreachedSteps = 0;
  for (const emp of employeeList) {
    const empEvents = data.events.filter((e) => e.employeeId === emp.id);
    const states = computeStepStates(emp, data.steps, empEvents, asOf, graph);
    for (const step of data.steps) {
      if (step.journeyType !== emp.journeyType) continue;
      const state = states.get(step.key);
      if (!state || state.status === "done" || state.status === "skipped") continue;
      openSteps += 1;
      const breached = state.breachLevel === "breached" || state.breachLevel === "hard";
      if (state.breachLevel === "breached") breachedSteps += 1;
      if (state.breachLevel === "hard") hardBreachedSteps += 1;
      const key = `${step.stage}|${step.ownerGroup}`;
      const cell =
        bottleneckMap.get(key) ??
        ({
          ownerGroup: step.ownerGroup,
          stage: step.stage,
          openSteps: 0,
          breachedSteps: 0,
          medianWorkingHoursOpen: null,
          clockedSteps: 0,
          employeesAffected: 0,
          hours: [],
          employees: new Set<string>(),
        } as Bottleneck & { hours: number[]; employees: Set<string> });
      cell.openSteps += 1;
      if (breached) cell.breachedSteps += 1;
      if (state.startedAt && !state.untimed) {
        cell.hours.push(state.workingElapsedHours);
        cell.clockedSteps += 1;
      }
      cell.employees.add(emp.id);
      bottleneckMap.set(key, cell);
    }
  }
  const bottlenecks: Bottleneck[] = [...bottleneckMap.values()]
    .map(({ hours, employees: affected, ...rest }) => ({
      ...rest,
      medianWorkingHoursOpen: median(hours),
      employeesAffected: affected.size,
    }))
    .sort((a, b) => b.breachedSteps - a.breachedSteps || b.openSteps - a.openSteps);

  const queueHealth: QueueHealth[] = Object.entries(GROUP_OWNERS).map(([group, slot]) => {
    const groupRequests = data.requests.filter((r) => r.ownerGroup === group);
    return {
      ownerGroup: group,
      primary: personLabel(slot.primary),
      backup: personLabel(slot.backup),
      openRequests: groupRequests.filter(isOpen).length,
      breachedRequests: groupRequests.filter(isBreached).length,
      pendingAcknowledgement: groupRequests.filter((r) => r.status === "submitted").length,
      reassignedRequests: groupRequests.filter((r) => r.reassignCount > 0).length,
    };
  });

  const bandDistribution: Record<string, number> = {};
  for (const emp of employeeList) {
    const band = assess(emp, asOf, data).band;
    bandDistribution[band] = (bandDistribution[band] ?? 0) + 1;
  }

  return {
    asOf: asOf.toISOString(),
    employees: {
      total: employeeList.length,
      onboarding: employeeList.filter((e) => e.journeyType === "onboarding").length,
      mobility: employeeList.filter((e) => e.journeyType === "mobility").length,
    },
    bandDistribution,
    requests: {
      total: data.requests.length,
      open: data.requests.filter(isOpen).length,
      resolved: data.requests.filter((r) => RESOLVED_REQUEST_STATUSES.has(r.status)).length,
      byStatus,
      slaBreached: data.requests.filter(isBreached).length,
      pendingAcknowledgement: data.requests.filter((r) => r.status === "submitted").length,
      reassigned: data.requests.filter((r) => r.reassignCount > 0).length,
      neverAcknowledged: data.requests.filter(
        (r) =>
          isOpen(r) &&
          requestTimeline(r.id).some((e) => e.kind === "submitted") &&
          !requestTimeline(r.id).some((e) => e.kind === "acknowledged"),
      ).length,
      ownerAway,
      resolutionHistory,
    },
    escalations: {
      total: escalations.length,
      active: escalations.filter((e) => !e.acknowledgedAt).length,
      pendingAcknowledgement: escalations.filter((e) => !e.acknowledgedAt).length,
      acknowledgementBreached: escalations.filter(
        (e) => !e.acknowledgedAt && new Date(e.ackDeadlineAt).getTime() <= asOf.getTime(),
      ).length,
      reroutedToBackup: escalations.filter((e) => e.reroutedAt !== null).length,
      acknowledged: escalations.filter((e) => e.acknowledgedAt !== null).length,
    },
    outstandingTasks: { openSteps, breachedSteps, hardBreachedSteps },
    queueHealth,
    bottlenecks,
    generatedFrom: {
      mapVersion: "map-1.0.0",
      publishedWorkflowId: currentPublishedWorkflow()?.id ?? null,
      events: data.events.length,
      requests: data.requests.length,
    },
  };
}
