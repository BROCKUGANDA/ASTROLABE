/**
 * ASTROLABE — Operational analytics read model (flagship directive §8).
 *
 * Every figure here is computed at request time from the synthetic pack, the
 * request ledger, the answer log and the escalation store. Nothing is a
 * hard-coded trend, and nothing claims an improvement: the pack is a
 * point-in-time snapshot with no comparison baseline, so deltas are simply
 * not shown. Where the data cannot support a metric (request acknowledgement
 * and resolution times have no transition timestamps in this build), the
 * metric is reported as not measured with the reason rather than estimated.
 *
 * Privacy shape: per-owner breakdowns expose a count of affected employees
 * only when at least five distinct people are behind it. Below that the cell
 * says so, matching the k≥5 rule used everywhere else.
 */

import {
  employees as PACK_EMPLOYEES,
  serviceRequests as PACK_REQUESTS,
  answerLog as PACK_ANSWERS,
  type Employee,
} from "@/lib/data/pack";
import { packData } from "@/lib/engine/assess";
import { buildGraph } from "@/lib/engine/graph";
import { computeStepStates } from "@/lib/engine/state";
import { addWorkingHours, calendarFor } from "@/lib/engine/calendar";
import { engineNow } from "@/lib/engine/clock";
import { GROUP_OWNERS, personById } from "@/lib/requests/directory";
import { acknowledgementSamples, resolutionSamples, requestTimeline } from "@/lib/requests/lifecycle";
import { allEscalations } from "@/lib/escalations/store";

export const MIN_GROUP_SIZE = 5;

export type JourneyFilter = "all" | "onboarding" | "mobility";

export interface AnalyticsFilters {
  asOf?: Date | string;
  journeyType?: JourneyFilter;
  ownerGroup?: string;
}

export interface OwnerBreakdown {
  ownerGroup: string;
  openSteps: number;
  breachedSteps: number;
  medianWorkingHoursOpen: number | null;
  employeesAffected: number | null;
  suppressed: boolean;
}

export interface LatencyStats {
  /** Median chargeable (working) hours. */
  median: number | null;
  /** The slowest sample — the case an operator actually worries about. */
  max: number | null;
  /** How many requests the figure is computed from. */
  sampleSize: number;
  unit: "working_hours";
}

export interface AnalyticsResult {
  asOf: string;
  filters: { journeyType: JourneyFilter; ownerGroup: string };
  synthetic: true;
  population: { employees: number; requests: number; answers: number };
  journey: {
    completionRate: number | null;
    fullyComplete: number;
    openSteps: number;
    breachedSteps: number;
    hardBreachedSteps: number;
    byJourneyType: { journeyType: string; employees: number; completionRate: number | null }[];
  };
  requests: {
    total: number;
    open: number;
    resolved: number;
    firstTimeCompleteness: number | null;
    slaAttainment: number | null;
    reassignmentFrequency: number | null;
    timeToAcknowledge: LatencyStats;
    timeToResolve: LatencyStats;
    unacknowledged: number;
    escalations: number;
    escalationsAwaitingAck: number;
    escalationsAckBreached: number;
  };
  assistant: {
    logged: number;
    answered: number;
    abstained: number;
    abstainRate: number | null;
    meanGrounding: number | null;
    byIntent: { intent: string; count: number; abstained: number }[];
  };
  dependencies: OwnerBreakdown[];
  serviceWorkload: {
    ownerGroup: string;
    primary: string | null;
    backup: string | null;
    open: number;
    breached: number;
    pendingAcknowledgement: number;
    reassigned: number;
  }[];
  notMeasured: { metric: string; reason: string }[];
  notes: string[];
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

function round(value: number, digits = 1): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function ratio(numerator: number, denominator: number): number | null {
  return denominator === 0 ? null : round((numerator / denominator) * 100, 1);
}

function median(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return round(
    sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid],
    1,
  );
}

/**
 * A latency figure with its own denominator attached. A median over two
 * requests is not a measurement of the organisation; it is a measurement of
 * two requests, and the sample size says so on the face of the card.
 */
function latencyStats(values: number[]): LatencyStats {
  if (values.length === 0) {
    return { median: null, max: null, sampleSize: 0, unit: "working_hours" };
  }
  return {
    median: median(values),
    max: round(Math.max(...values), 1),
    sampleSize: values.length,
    unit: "working_hours",
  };
}

export function buildAnalytics(filters: AnalyticsFilters = {}): AnalyticsResult {
  const asOf = filters.asOf ? new Date(filters.asOf) : engineNow();
  const journeyType: JourneyFilter = filters.journeyType ?? "all";
  const ownerGroup = filters.ownerGroup ?? "all";
  const data = packData();

  const employeeList = PACK_EMPLOYEES.filter(
    (e) => journeyType === "all" || e.journeyType === journeyType,
  );
  const byEmployee = new Map<string, Employee>(PACK_EMPLOYEES.map((e) => [e.id, e]));
  const inPopulation = (employeeId: string): boolean => {
    const emp = byEmployee.get(employeeId);
    return Boolean(emp) && (journeyType === "all" || emp?.journeyType === journeyType);
  };

  // ── Journey completion and outstanding work ──────────────────────────────
  const graph = buildGraph(data.steps);
  const completionByEmployee: number[] = [];
  const dependencyMap = new Map<
    string,
    { hours: number[]; employees: Set<string>; open: number; breached: number }
  >();
  let openSteps = 0;
  let breachedSteps = 0;
  let hardBreachedSteps = 0;

  for (const emp of employeeList) {
    const empEvents = data.events.filter((e) => e.employeeId === emp.id);
    const states = computeStepStates(emp, data.steps, empEvents, asOf, graph);
    const journeySteps = data.steps.filter((s) => s.journeyType === emp.journeyType);
    let done = 0;
    for (const step of journeySteps) {
      const state = states.get(step.key);
      if (!state) continue;
      if (state.status === "done" || state.status === "skipped") {
        done += 1;
        continue;
      }
      openSteps += 1;
      const breached = state.breachLevel === "breached" || state.breachLevel === "hard";
      if (state.breachLevel === "breached") breachedSteps += 1;
      if (state.breachLevel === "hard") hardBreachedSteps += 1;
      const cell =
        dependencyMap.get(step.ownerGroup) ??
        { hours: [] as number[], employees: new Set<string>(), open: 0, breached: 0 };
      cell.open += 1;
      if (breached) cell.breached += 1;
      if (state.startedAt && !state.untimed) cell.hours.push(state.workingElapsedHours);
      cell.employees.add(emp.id);
      dependencyMap.set(step.ownerGroup, cell);
    }
    completionByEmployee.push(journeySteps.length === 0 ? 0 : done / journeySteps.length);
  }

  const completionRate =
    completionByEmployee.length === 0
      ? null
      : round(
          (completionByEmployee.reduce((a, b) => a + b, 0) / completionByEmployee.length) * 100,
          1,
        );

  const byJourneyType = (["onboarding", "mobility"] as const).map((type) => {
    const subset = completionByEmployee.filter((_, i) => employeeList[i]?.journeyType === type);
    return {
      journeyType: type,
      employees: subset.length,
      completionRate:
        subset.length === 0
          ? null
          : round((subset.reduce((a, b) => a + b, 0) / subset.length) * 100, 1),
    };
  });

  // ── Requests ─────────────────────────────────────────────────────────────
  const requestDeadline = (r: (typeof PACK_REQUESTS)[number]): string => {
    const emp = byEmployee.get(r.employeeId);
    const cal = calendarFor(emp?.location ?? "DXB");
    const pauses = (emp?.leaveWindows ?? []).map((l) => ({
      from: l.from,
      to: l.to,
      reason: l.reason,
    }));
    return addWorkingHours(r.openedAt, r.slaHours, cal, pauses, new Date(r.openedAt));
  };
  const relevantRequests = PACK_REQUESTS.filter(
    (r) =>
      inPopulation(r.employeeId) && (ownerGroup === "all" || r.ownerGroup === ownerGroup),
  );
  const openRequests = relevantRequests.filter((r) => OPEN_REQUEST_STATUSES.has(r.status));
  const resolvedRequests = relevantRequests.filter((r) => RESOLVED_REQUEST_STATUSES.has(r.status));
  const breachedOpen = openRequests.filter(
    (r) => new Date(requestDeadline(r)).getTime() <= asOf.getTime(),
  );
  const returned = relevantRequests.filter((r) => r.returnCount > 0);
  const reassigned = relevantRequests.filter((r) => r.reassignCount > 0);

  const escalations = allEscalations().filter(
    (e) =>
      inPopulation(e.packet.employeeId) &&
      (ownerGroup === "all" || e.packet.namedOwner.id === ownerGroup),
  );
  const ackBreached = escalations.filter(
    (e) => !e.acknowledgedAt && new Date(e.ackDeadlineAt).getTime() <= asOf.getTime(),
  );

  // ── Acknowledgement and resolution latency ───────────────────────────────
  // Measured from the request lifecycle log: submission → first acknowledgement,
  // and submission → terminal state. Chargeable (working) hours on the
  // employee's own calendar, so a request that sat over a weekend is not
  // reported as three days of waiting.
  const relevantRequestIds = new Set(relevantRequests.map((r) => r.id));
  const ackSamples = acknowledgementSamples().filter((s) => relevantRequestIds.has(s.requestId));
  const resSamples = resolutionSamples().filter((s) => relevantRequestIds.has(s.requestId));
  const unacknowledged = relevantRequests.filter(
    (r) =>
      requestTimeline(r.id).some((e) => e.kind === "submitted") &&
      !requestTimeline(r.id).some((e) => e.kind === "acknowledged"),
  ).length;

  // ── Assistant grounding and abstention ───────────────────────────────────
  const relevantAnswers = PACK_ANSWERS.filter((a) => inPopulation(a.employeeId));
  const answered = relevantAnswers.filter((a) => a.kind === "answer");
  const abstained = relevantAnswers.filter((a) => a.kind === "abstain");
  const intentMap = new Map<string, { count: number; abstained: number }>();
  for (const a of relevantAnswers) {
    const cell = intentMap.get(a.intent) ?? { count: 0, abstained: 0 };
    cell.count += 1;
    if (a.kind === "abstain") cell.abstained += 1;
    intentMap.set(a.intent, cell);
  }

  // ── Dependencies ─────────────────────────────────────────────────────────
  const dependencies: OwnerBreakdown[] = [...dependencyMap.entries()]
    .map(([group, cell]) => {
      const affected = cell.employees.size;
      const suppressed = affected < MIN_GROUP_SIZE;
      return {
        ownerGroup: group,
        openSteps: cell.open,
        breachedSteps: cell.breached,
        medianWorkingHoursOpen: median(cell.hours),
        employeesAffected: suppressed ? null : affected,
        suppressed,
      };
    })
    .filter((d) => ownerGroup === "all" || d.ownerGroup === ownerGroup)
    .sort((a, b) => b.breachedSteps - a.breachedSteps || b.openSteps - a.openSteps);

  // ── Service workload (named humans, never ranked) ────────────────────────
  const serviceWorkload = Object.entries(GROUP_OWNERS)
    .filter(([group]) => ownerGroup === "all" || group === ownerGroup)
    .map(([group, slot]) => {
      const groupRequests = relevantRequests.filter((r) => r.ownerGroup === group);
      const open = groupRequests.filter((r) => OPEN_REQUEST_STATUSES.has(r.status));
      return {
        ownerGroup: group,
        primary: personById(slot.primary)?.name ?? null,
        backup: personById(slot.backup)?.name ?? null,
        open: open.length,
        breached: open.filter((r) => new Date(requestDeadline(r)).getTime() <= asOf.getTime())
          .length,
        pendingAcknowledgement: open.filter((r) => r.status === "submitted").length,
        reassigned: groupRequests.filter((r) => r.reassignCount > 0).length,
      };
    });

  return {
    asOf: asOf.toISOString(),
    filters: { journeyType, ownerGroup },
    synthetic: true,
    population: {
      employees: employeeList.length,
      requests: relevantRequests.length,
      answers: relevantAnswers.length,
    },
    journey: {
      completionRate,
      fullyComplete: completionByEmployee.filter((c) => c >= 1).length,
      openSteps,
      breachedSteps,
      hardBreachedSteps,
      byJourneyType,
    },
    requests: {
      total: relevantRequests.length,
      open: openRequests.length,
      resolved: resolvedRequests.length,
      firstTimeCompleteness: ratio(
        relevantRequests.length - returned.length,
        relevantRequests.length,
      ),
      slaAttainment: ratio(openRequests.length - breachedOpen.length, openRequests.length),
      reassignmentFrequency: ratio(reassigned.length, relevantRequests.length),
      timeToAcknowledge: latencyStats(ackSamples.map((s) => s.workingHours)),
      timeToResolve: latencyStats(resSamples.map((s) => s.workingHours)),
      unacknowledged,
      escalations: escalations.length,
      escalationsAwaitingAck: escalations.filter((e) => !e.acknowledgedAt).length,
      escalationsAckBreached: ackBreached.length,
    },
    assistant: {
      logged: relevantAnswers.length,
      answered: answered.length,
      abstained: abstained.length,
      abstainRate: ratio(abstained.length, relevantAnswers.length),
      meanGrounding:
        answered.length === 0
          ? null
          : round(
              answered.reduce((sum, a) => sum + a.groundingScore, 0) / answered.length,
              2,
            ),
      byIntent: [...intentMap.entries()]
        .map(([intent, cell]) => ({ intent, ...cell }))
        .sort((a, b) => b.count - a.count),
    },
    dependencies,
    serviceWorkload,
    notMeasured: [
      {
        metric: "Trend / improvement deltas",
        reason:
          "The pack is one point-in-time snapshot with no historical baseline. No before/after claim can be supported, so none is made.",
      },
      {
        metric: "Citation correctness and abstention accuracy",
        reason:
          "These need a human-labelled gold set. The backtest harness scores the labelled scenarios; a live accuracy rate would be a guess.",
      },
    ],
    notes: [
      `Synthetic pack · as of ${asOf.toISOString()}. Every figure is computed from the pack, the request ledger, the answer log and the escalation store.`,
      `Per-owner employee counts are suppressed below ${MIN_GROUP_SIZE} distinct people (k-anonymity), matching the aggregate rule used across the platform.`,
      "Owner-level rows name the queue and its primary/backup humans; they never rank or score people.",
      "Acknowledgement and resolution latency are measured in working hours from the request lifecycle log, and each carries its own sample size — a median over a handful of tickets is a measurement of those tickets, not of the organisation.",
    ],
  };
}
