import { describe, expect, test } from "bun:test";
import {
  employees,
  events,
  serviceRequests,
  steps,
  type ServiceRequest,
} from "../../src/lib/data/pack";
import { packData } from "../../src/lib/engine/engine";
import { buildOpsDashboard } from "../../src/lib/ops/dashboard";
import { dataFor, world, baseEmployee, CLOCK, daysAgo } from "../engine/world";

describe("operations centre aggregation", () => {
  test("pack totals reconcile with the pack itself", () => {
    const dash = buildOpsDashboard({ asOf: CLOCK });
    expect(dash.employees.total).toBe(employees.length);
    expect(dash.employees.onboarding + dash.employees.mobility).toBe(employees.length);
    expect(dash.requests.total).toBe(serviceRequests.length);
    expect(dash.generatedFrom.events).toBe(events.length);
    expect(dash.generatedFrom.requests).toBe(serviceRequests.length);
    const bandSum = Object.values(dash.bandDistribution).reduce((a, b) => a + b, 0);
    expect(bandSum).toBe(employees.length);
  });

  test("is deterministic: same inputs, byte-identical output", () => {
    const a = buildOpsDashboard({ asOf: CLOCK });
    const b = buildOpsDashboard({ asOf: CLOCK });
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
  });

  test("queue health covers every owner group with named primary and backup", () => {
    const dash = buildOpsDashboard({ asOf: CLOCK });
    expect(dash.queueHealth.length).toBeGreaterThan(0);
    for (const q of dash.queueHealth) {
      expect(q.primary).not.toBeNull();
      expect(q.backup).not.toBeNull();
      expect(q.primary?.id).not.toBe(q.backup?.id);
    }
    const openSum = dash.queueHealth.reduce((a, q) => a + q.openRequests, 0);
    expect(openSum).toBeLessThanOrEqual(dash.requests.open);
  });

  test("bottlenecks are owner groups sorted by breaches, never people", () => {
    const dash = buildOpsDashboard({ asOf: CLOCK });
    for (let i = 1; i < dash.bottlenecks.length; i++) {
      expect(dash.bottlenecks[i - 1].breachedSteps).toBeGreaterThanOrEqual(
        dash.bottlenecks[i].breachedSteps,
      );
    }
    expect(dash.outstandingTasks.openSteps).toBe(
      dash.bottlenecks.reduce((a, b) => a + b.openSteps, 0),
    );
  });

  test("an overdue submitted request counts as breached and pending acknowledgement", () => {
    const employee = baseEmployee();
    const late: ServiceRequest = {
      id: "SR-T-LATE",
      ref: "SR-T-LATE",
      employeeId: employee.id,
      type: "it_kit",
      ownerGroup: "IT",
      assignee: "O-IT-1",
      status: "submitted",
      openedAt: daysAgo(10),
      slaHours: 4,
      reassignCount: 1,
      returnCount: 0,
      idempotencyKey: "test-late",
    };
    const done: ServiceRequest = {
      ...late,
      id: "SR-T-DONE",
      ref: "SR-T-DONE",
      status: "resolved",
      idempotencyKey: "test-done",
    };
    const w = world({ employee, requests: [late, done] });
    const data = { ...dataFor(w), steps };
    const dash = buildOpsDashboard({
      asOf: CLOCK,
      data,
      employeeList: [employee],
      escalations: [
        {
          id: "ESC-T-1",
          employeeId: employee.id,
          createdAt: daysAgo(2),
          ackDeadlineAt: CLOCK.toISOString(),
          acknowledgedAt: null,
          reroutedAt: null,
        },
      ],
    });
    expect(dash.requests.slaBreached).toBe(1);
    expect(dash.requests.pendingAcknowledgement).toBe(1);
    expect(dash.requests.reassigned).toBe(2);
    expect(dash.requests.resolved).toBe(1);
    expect(dash.requests.resolutionHistory[0]?.ref).toBe("SR-T-DONE");
    expect(dash.escalations.pendingAcknowledgement).toBe(1);
    expect(dash.escalations.acknowledgementBreached).toBe(1);
    void packData;
  });
});
