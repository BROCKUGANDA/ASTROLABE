import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  MemoryBackend,
  flushDurable,
  persistRecordsAtomic,
  rehydrateDurable,
  setDurableBackendForTesting,
} from "../../src/lib/persistence/durable";
import {
  appendAudit,
  auditCount,
  readAuditChain,
  resetChainForTesting,
  verifyChain,
} from "../../src/lib/privacy/audit";
import {
  admittedEvents,
  clearEventStore,
  deadLetterEvents,
  ingestEvents,
} from "../../src/lib/events/store";
import {
  approveWorkflow,
  clearWorkflows,
  createWorkflowDraft,
  currentPublishedWorkflow,
  publishWorkflow,
  submitWorkflow,
} from "../../src/lib/ops/workflows";
import {
  clearPolicies,
  createPolicyDraft,
  policyById,
  submitPolicy,
} from "../../src/lib/ops/policies";
import {
  clearEscalations,
  recordEscalation,
  escalationById,
  type StoredEscalation,
} from "../../src/lib/escalations/store";
import { persistRequest } from "../../src/lib/requests/ledger";
import { clearExecutionForTesting, enqueueJob, jobById } from "../../src/lib/execution/queue";
import {
  clearMobilityCasesForTesting,
  createMobilityCase,
  mobilityCaseById,
} from "../../src/lib/mobility/cases";
import {
  applyHandoverPatch,
  clearHandoverForTesting,
  handoverRecord,
} from "../../src/lib/ops/handover";
import {
  packStepsOriginal,
  steps as liveSteps,
  serviceRequests,
  employees,
} from "../../src/lib/data/pack";
import type { ServiceRequest } from "../../src/lib/data/pack";
import type { EscalationPacket } from "../../src/lib/actions/actions";

const shared = new MemoryBackend();
const MARKER_KEY = packStepsOriginal()[0].key;

/** A unique runtime request id that is never a seed id, so rehydration must add it. */
const RUNTIME_REQUEST_ID = "SR-DUR-RESTART-0001";

beforeEach(() => {
  shared.clear();
  setDurableBackendForTesting(shared);
  resetChainForTesting();
  clearEventStore();
  clearWorkflows();
  clearPolicies();
  clearEscalations();
  clearExecutionForTesting();
  clearMobilityCasesForTesting();
  clearHandoverForTesting();
});

afterEach(() => {
  setDurableBackendForTesting(null);
  resetChainForTesting();
  clearEventStore();
  clearWorkflows();
  clearPolicies();
  clearEscalations();
  clearExecutionForTesting();
  clearMobilityCasesForTesting();
});

describe("durable write-through + boot rehydrate (simulated restart)", () => {
  test("audit chain, event log, workflow publish and policy draft all survive", async () => {
    appendAudit({
      actor: "ADMIN-A",
      actorRole: "admin",
      action: "test.boot",
      subject: "E-1042",
      lawfulBasis: "legitimate_interests",
    });
    appendAudit({
      actor: "HRBP-1",
      actorRole: "hrbp",
      action: "test.read",
      subject: "E-1042",
      lawfulBasis: "legitimate_interests",
      purpose: "early_warning",
    });

    ingestEvents([
      {
        id: "EV-DUR-1",
        employeeId: "E-1042",
        stepKey: "ob_visa_application",
        type: "started",
        occurredAt: "2024-10-18T09:00:00Z",
        recordedAt: "2024-10-18T09:00:00Z",
        source: "durability-test",
        payloadHash: "hash-dur-1",
      },
      {
        id: "EV-DUR-BAD",
        employeeId: "E-1042",
        type: "started",
        occurredAt: "2024-10-18T09:00:00Z",
      },
    ]);

    const marked = packStepsOriginal().map((s) =>
      s.key === MARKER_KEY ? { ...s, targetHours: 9991, label: "DURABLE MARKER" } : s,
    );
    const wf = createWorkflowDraft({ authorId: "ADMIN-A", label: "durable map", steps: marked });
    submitWorkflow(wf.id, "ADMIN-A");
    approveWorkflow(wf.id, "ADMIN-B");
    publishWorkflow(wf.id, "ADMIN-B");
    expect(liveSteps.find((s) => s.key === MARKER_KEY)?.targetHours).toBe(9991);

    const pol = createPolicyDraft({
      authorId: "OWNER-A",
      ownerId: "O-HR-1",
      chunk: {
        id: "dur-policy-en",
        docSlug: "dur-policy",
        title: "Durability Policy",
        titleAr: "سياسة المتانة",
        section: "housing",
        effectiveDate: "2024-01-01",
        reviewDate: "2025-06-01",
        lang: "en",
        text: "Durable housing text.",
        pairId: "dur-pair",
      },
    });
    submitPolicy(pol.chunk.id, "OWNER-A");

    const queuedJob = enqueueJob({
      kind: "connector_sync",
      target: "hris-primary",
      idempotencyKey: "dur-exec-1",
      now: new Date("2026-01-05T09:00:00Z"),
    }).job;

    const mobilityCase = createMobilityCase({
      employeeId: "E-1042",
      toRole: "Team Lead",
      toDepartment: "Operations",
      toLocation: "AUH",
      targetDate: "2024-12-01",
      reason: "Durability proof",
      actor: { id: "HRBP-1", role: "hrbp" },
      now: new Date("2024-10-19T10:00:00Z"),
    });

    await flushDurable();

    // --- simulated restart: every in-memory store wiped ---
    resetChainForTesting();
    clearEventStore();
    clearWorkflows();
    clearPolicies();
    expect(auditCount()).toBe(0);
    expect(admittedEvents()).toEqual([]);
    expect(currentPublishedWorkflow()).toBeNull();
    expect(policyById("dur-policy-en")).toBeNull();
    clearExecutionForTesting();
    expect(jobById(queuedJob.id)).toBeNull();
    clearMobilityCasesForTesting();
    expect(mobilityCaseById(mobilityCase.id)).toBeNull();

    // --- boot rehydrate from the same backend ---
    const report = await rehydrateDurable();
    expect(report.backend).toBe("memory");
    expect(report.auditRows).toBe(2);
    expect(report.auditChainValid).toBe(true);
    expect(report.admittedEvents).toBe(1);
    expect(report.deadLetterEvents).toBe(1);
    expect(report.publishedWorkflowId).toBe(wf.id);
    expect(report.policies).toBe(1);
    expect(report.executionJobs).toBe(1);
    expect(jobById(queuedJob.id)?.status).toBe("queued");
    expect(report.mobilityCases).toBe(1);
    expect(mobilityCaseById(mobilityCase.id)?.toRole).toBe("Team Lead");
    expect(mobilityCaseById(mobilityCase.id)?.toLocation).toBe("AUH");

    expect(verifyChain().valid).toBe(true);
    expect(readAuditChain().map((r) => r.action)).toEqual(["test.boot", "test.read"]);
    expect(admittedEvents().map((e) => e.id)).toEqual(["EV-DUR-1"]);
    expect(deadLetterEvents()[0]?.reason).toBe("missing_step");

    // The published map is live again after the "restart".
    expect(currentPublishedWorkflow()?.id).toBe(wf.id);
    expect(liveSteps.find((s) => s.key === MARKER_KEY)?.targetHours).toBe(9991);

    const restoredPolicy = policyById("dur-policy-en");
    expect(restoredPolicy?.status).toBe("in_review");
  });

  test("requests and escalations survive a simulated restart", async () => {
    const escalationId = `ESC-DUR-${Date.now().toString(36)}`;
    const employee = employees.find((e) => e.id === "E-1042");
    if (!employee) throw new Error("pack employee E-1042 missing");
    const packet: EscalationPacket = {
      id: escalationId,
      employeeId: employee.id,
      employeeName: employee.displayName,
      journeyType: employee.journeyType,
      stage: employee.stage,
      dayInStage: 5,
      locale: employee.locale,
      band: "blocked",
      score: 19,
      topSignals: [
        { code: "DP-02", weight: 7, description: "Visa stalled", evidenceRefs: ["EV-1"] },
      ],
      timeline: [
        { occurredAt: "2024-10-14T08:00:00Z", stepKey: "ob_visa_application", type: "started" },
      ],
      blockedDownstream: ["ob_badge"],
      openRequests: [],
      decisionRequested: "Unblock the stalled visa step",
      namedOwner: {
        id: "HRBP-1",
        name: "Fatima",
        role: "HRBP",
        email: "fatima.hrbp@astrolabe.internal",
      },
      createdAt: new Date().toISOString(),
      consentStatement: {
        sharedWithHrbp: ["journey state"],
        withheld: ["free-text comments"],
        freeTextExcluded: true,
      },
    };
    recordEscalation({
      packet,
      rootCause: "visa stalled",
      employee,
      nowIso: "2024-10-19T10:00:00Z",
    });

    // A runtime-created request plus a mutated snapshot of a seed request,
    // both persisted through the ledger seam.
    const seedBefore = serviceRequests[0];
    if (!seedBefore) throw new Error("pack seed requests missing");
    const originalSeedStatus = seedBefore.status;
    const originalSeedIndex = serviceRequests.indexOf(seedBefore);
    const runtimeRequest: ServiceRequest = {
      ...seedBefore,
      id: RUNTIME_REQUEST_ID,
      ref: RUNTIME_REQUEST_ID,
      employeeId: employee.id,
      status: "submitted",
      openedAt: "2024-10-18T09:00:00Z",
      idempotencyKey: "dur-runtime-key",
      payloadHash: "dur-runtime-hash",
    };
    serviceRequests.push(runtimeRequest);
    persistRequest(runtimeRequest);
    persistRequest({ ...seedBefore, status: "acknowledged" });
    // NOTE: the seed object itself is intentionally left untouched here;
    // the durable copy differs, which is exactly what rehydrate must apply.

    expect(escalationById(escalationId)).not.toBeNull();
    await flushDurable();

    // --- simulated restart: every in-memory store wiped ---
    resetChainForTesting();
    clearEventStore();
    clearWorkflows();
    clearPolicies();
    clearEscalations();
    serviceRequests.splice(
      serviceRequests.findIndex((r) => r.id === RUNTIME_REQUEST_ID),
      1,
    );
    expect(auditCount()).toBe(0);
    expect(escalationById(escalationId)).toBeNull();

    const report = await rehydrateDurable();
    expect(report.requests).toBeGreaterThanOrEqual(2);
    expect(report.escalations).toBe(1);

    const restoredEscalation = escalationById(escalationId);
    expect(restoredEscalation?.rootCause).toBe("visa stalled");
    expect(restoredEscalation?.acknowledgedAt).toBeNull();

    expect(serviceRequests.find((r) => r.id === RUNTIME_REQUEST_ID)).toBeDefined();
    expect(serviceRequests.find((r) => r.id === seedBefore.id)?.status).toBe("acknowledged");
    // Note: an empty audit chain is invalid by design — this test writes no
    // audit rows, so verifyChain() is not asserted here.

    // --- restore pristine pack state for later tests ---
    serviceRequests.splice(
      serviceRequests.findIndex((r) => r.id === RUNTIME_REQUEST_ID),
      1,
    );
    const seedAfter = serviceRequests.find((r) => r.id === seedBefore.id);
    if (seedAfter) seedAfter.status = originalSeedStatus;
    expect(serviceRequests[originalSeedIndex]?.id).toBe(seedBefore.id);
  });

  test("the handover record survives a simulated restart, with a server-stamped sign-off", async () => {
    applyHandoverPatch(
      { roster: { process: "Amina Yusuf (Process Owner)" }, checklist: { "add-owner": true } },
      "ADMIN-HANDOVER-1",
    );
    expect(handoverRecord().checklist["add-owner"]?.done).toBe(true);
    expect(handoverRecord().checklist["add-owner"]?.by).toBe("ADMIN-HANDOVER-1");
    // The server assigns the timestamp, so a signed-off item always has one.
    expect(typeof handoverRecord().checklist["add-owner"]?.at).toBe("string");
    await flushDurable();

    clearHandoverForTesting();
    expect(handoverRecord().checklist["add-owner"]).toBeUndefined();

    const report = await rehydrateDurable();
    expect(report.handoverRecord).toBe(true);
    expect(handoverRecord().roster.process).toBe("Amina Yusuf (Process Owner)");
    expect(handoverRecord().checklist["add-owner"]?.done).toBe(true);
  });

  test("a fresh backend rehydrates to empty stores without throwing", async () => {
    resetChainForTesting();
    const report = await rehydrateDurable();
    expect(report.auditRows).toBe(0);
    expect(report.publishedWorkflowId).toBeNull();
    expect(auditCount()).toBe(0);
  });

  test("default backend (no injection, no env) never throws into the write path", async () => {
    setDurableBackendForTesting(null);
    appendAudit({
      actor: "ADMIN-A",
      actorRole: "admin",
      action: "test.default-backend",
      subject: "E-1042",
      lawfulBasis: "legitimate_interests",
    });
    await flushDurable();
    expect(auditCount()).toBe(1);
  });

  test("connector state, SCIM directory and identifier bindings survive a restart", async () => {
    const framework = await import("../../src/lib/connectors/framework");
    const scim = await import("../../src/lib/auth/scim");
    const mapping = await import("../../src/lib/integrations/mapping");

    framework.suspendConnector("hris-primary");
    const user = scim.createUser({ userName: "dur-user@emirates.test" });
    mapping.bindExternalId({ canonicalId: "E-1042", system: "hris", externalId: "EMP-DUR-1" });
    await flushDurable();
    const suspendedRow = (await shared.loadAll("connector_manifest")).find(
      (r) => r.key === "hris-primary",
    );

    // Simulated restart: durable rows stay, module memory does not. The
    // connector is flipped back to active in memory (and therefore in the
    // journal) first, then the journal is put back to the snapshot a real
    // restart would have read.
    framework.resumeConnector("hris-primary");
    expect(framework.connectorManifest("hris-primary")?.state).toBe("active");
    await shared.append("connector_manifest", "hris-primary", suspendedRow?.payload);
    scim.clearScimForTesting();
    mapping.clearIdentifierMap();
    expect(scim.userById(user.id)).toBeNull();

    const report = await rehydrateDurable();
    expect(report.connectorManifests).toBeGreaterThan(0);
    expect(framework.connectorManifest("hris-primary")?.state).toBe("suspended");
    expect(scim.userById(user.id)?.userName).toBe("dur-user@emirates.test");
    expect(mapping.resolveExternalId("hris", "EMP-DUR-1")).toBe("E-1042");

    framework.resumeConnector("hris-primary");
  });

  test("an atomic batch reports failure and writes nothing when the backend refuses", async () => {
    class RefusingBackend extends MemoryBackend {
      override async appendMany(): Promise<void> {
        throw new Error("backend refused");
      }
    }
    const refusing = new RefusingBackend();
    setDurableBackendForTesting(refusing);
    const ok = await persistRecordsAtomic([
      { table: "scim_user", key: "atomic-1", payload: { id: "atomic-1" } },
      { table: "request_event", key: "atomic-2", payload: { id: "atomic-2" } },
    ]);
    expect(ok).toBe(false);
    expect(await refusing.loadAll("scim_user")).toEqual([]);
    expect(await refusing.loadAll("request_event")).toEqual([]);
  });
});
