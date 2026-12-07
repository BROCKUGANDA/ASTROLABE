/**
 * Connector lifecycle and configuration (directive §3, §9).
 *
 * The rules:
 *   - a connector's life is explicit: active, suspended (reversible) or
 *     revoked (not reversible — a revoked credential does not come back to
 *     life because somebody flipped a toggle);
 *   - configuration is validated against the connector's schema before it
 *     is stored;
 *   - a failure is classified, so a schema problem and a rate limit are
 *     treated as the different things they are;
 *   - the cursor and the watermark move only as far as the data that was
 *     really admitted.
 */
import { afterEach, describe, expect, test } from "bun:test";
import {
  capabilityCatalogue,
  classifyError,
  connectorCursor,
  listConnectors,
  registerConnector,
  resumeConnector,
  revokeConnector,
  runConnectorSync,
  setConnectorCursor,
  setConnectorState,
  suspendConnector,
  unregisterConnector,
  updateConnectorConfig,
  validateConnectorConfig,
  type SyncConnector,
} from "../../src/lib/connectors/framework";
import { ingestEvents, clearEventStore, admittedEvents } from "../../src/lib/events/store";

// The registry is process-wide, so a connector a test registers must not
// outlive it: another file's view of the registry would otherwise see a
// connector this file invented.
const registered: string[] = [];

function fakeConnector(overrides: Partial<SyncConnector> = {}): SyncConnector {
  const connector: SyncConnector = {
    id: `test-${Math.random().toString(36).slice(2, 8)}`,
    kind: "custom",
    name: "Test connector",
    mode: "simulated",
    secretEnv: null,
    async fetchEvents() {
      return [];
    },
    ...overrides,
  };
  registered.push(connector.id);
  return connector;
}

afterEach(() => {
  while (registered.length) unregisterConnector(registered.pop() as string);
  clearEventStore();
});

describe("the lifecycle", () => {
  test("a suspended connector does not sync, and says why", async () => {
    const connector = fakeConnector();
    registerConnector(connector);
    expect(suspendConnector(connector.id).ok).toBe(true);
    const result = await runConnectorSync(connector.id);
    expect(result.skippedReason).toContain("suspended");
    expect(result.pulled).toBe(0);
  });

  test("a resumed connector syncs again", async () => {
    const connector = fakeConnector({
      async fetchEvents() {
        return [
          {
            id: "e1",
            employeeId: "E-1042",
            stepKey: "ob_offer_signed",
            type: "completed",
            occurredAt: "2026-01-01T00:00:00.000Z",
            recordedAt: "2026-01-01T00:00:00.000Z",
            source: "test",
            payloadHash: "h1",
          },
        ];
      },
    });
    registerConnector(connector);
    suspendConnector(connector.id);
    await runConnectorSync(connector.id);
    expect(resumeConnector(connector.id).ok).toBe(true);
    const result = await runConnectorSync(connector.id);
    expect(result.pulled).toBe(1);
    expect(result.report?.accepted.length).toBe(1);
  });

  test("revocation is terminal: a revoked connector cannot be resumed", async () => {
    const connector = fakeConnector();
    registerConnector(connector);
    expect(revokeConnector(connector.id).ok).toBe(true);
    const resume = resumeConnector(connector.id);
    expect(resume.ok).toBe(false);
    if (!resume.ok) expect(resume.reason).toContain("register a new version");
    const result = await runConnectorSync(connector.id);
    expect(result.skippedReason).toContain("revoked");
  });

  test("an unknown connector is refused, not crashed", () => {
    expect(setConnectorState("nope", "active").ok).toBe(false);
  });

  test("a connector with a secret reference but no secret is disabled, never open", async () => {
    const connector = fakeConnector({ secretEnv: "ASTROLABE_TEST_SECRET_MISSING" });
    registerConnector(connector, {
      auth: {
        scheme: "api_key",
        secretEnv: "ASTROLABE_TEST_SECRET_MISSING",
        headerName: "x-api-key",
      },
    });
    const status = listConnectors().find((c) => c.id === connector.id);
    expect(status?.secretConfigured).toBe(false);
    expect(status?.enabled).toBe(false);
    const result = await runConnectorSync(connector.id);
    expect(result.skippedReason).toContain("disabled");
  });
});

describe("configuration", () => {
  test("configuration is validated against the connector's own schema", () => {
    const connector = fakeConnector();
    registerConnector(connector, {
      configSchema: [
        { field: "baseUrl", type: "string", required: true, description: "The API root." },
        { field: "timeoutMs", type: "number", required: false, description: "Per-call timeout." },
      ],
    });
    const missing = validateConnectorConfig(connector.id, {});
    expect(missing.ok).toBe(false);
    expect(missing.issues.some((i) => i.field === "baseUrl")).toBe(true);

    const wrongType = validateConnectorConfig(connector.id, {
      baseUrl: "https://x",
      timeoutMs: "10s",
    });
    expect(wrongType.ok).toBe(false);
    expect(wrongType.issues.some((i) => i.field === "timeoutMs")).toBe(true);

    const unknown = validateConnectorConfig(connector.id, { baseUrl: "https://x", nope: 1 });
    expect(unknown.ok).toBe(false);
  });

  test("a valid configuration is stored", () => {
    const connector = fakeConnector();
    registerConnector(connector, {
      configSchema: [{ field: "baseUrl", type: "string", required: true, description: "x" }],
    });
    const outcome = updateConnectorConfig(connector.id, { baseUrl: "https://example.invalid" });
    expect(outcome.ok).toBe(true);
    expect(outcome.manifest?.config.baseUrl).toBe("https://example.invalid");
  });

  test("an invalid configuration is not stored", () => {
    const connector = fakeConnector();
    registerConnector(connector, {
      configSchema: [{ field: "baseUrl", type: "string", required: true, description: "x" }],
    });
    const outcome = updateConnectorConfig(connector.id, { baseUrl: 42 as never });
    expect(outcome.ok).toBe(false);
    expect(outcome.manifest).toBeNull();
  });
});

describe("capabilities", () => {
  test("the catalogue says which connection offers what", () => {
    const connector = fakeConnector({ id: "cap-test" });
    registerConnector(connector, {
      capabilities: [
        {
          id: "employee.read",
          description: "Read employee master data.",
          read: true,
          write: false,
          operations: ["employee"],
        },
      ],
    });
    const entry = capabilityCatalogue().find((c) => c.id === "employee.read");
    expect(entry).toBeTruthy();
    expect(entry?.offeredBy.some((o) => o.connectorId === "cap-test")).toBe(true);
  });
});

describe("failure classification", () => {
  test("a rate limit is not a schema problem", () => {
    expect(classifyError(new Error("HTTP 429 too many requests"))).toBe("rate_limited");
    expect(classifyError(new Error("HTTP 401 unauthorized"))).toBe("authentication");
    expect(classifyError(new Error("schema violation: missing field"))).toBe("schema_violation");
    expect(classifyError(new Error("request timed out"))).toBe("timeout");
    expect(classifyError(new Error("something odd"))).toBe("unknown");
  });

  test("a failing sync records the classification instead of pretending", async () => {
    const connector = fakeConnector({
      async fetchEvents() {
        throw new Error("HTTP 429 too many requests");
      },
    });
    registerConnector(connector);
    const result = await runConnectorSync(connector.id);
    expect(result.errorClass).toBe("rate_limited");
    const status = listConnectors().find((c) => c.id === connector.id);
    expect(status?.lastErrorClass).toBe("rate_limited");
    expect(status?.failures).toBe(1);
  });
});

describe("cursors and watermarks", () => {
  test("a cursor is stored per connector", () => {
    const connector = fakeConnector();
    registerConnector(connector);
    expect(setConnectorCursor(connector.id, "cursor-42")).toBe(true);
    expect(connectorCursor(connector.id)).toBe("cursor-42");
    expect(setConnectorCursor("unknown", "x")).toBe(false);
  });

  test("the watermark only advances over events that were admitted", async () => {
    const connector = fakeConnector({
      async fetchEvents() {
        return [
          {
            id: "wm-1",
            employeeId: "E-1042",
            stepKey: "ob_offer_signed",
            type: "completed",
            occurredAt: "2026-03-01T00:00:00.000Z",
            recordedAt: "2026-03-01T00:00:00.000Z",
            source: "test",
            payloadHash: "wm1",
          },
        ];
      },
    });
    registerConnector(connector);
    await runConnectorSync(connector.id);
    const status = listConnectors().find((c) => c.id === connector.id);
    expect(status?.sync.watermark).toBe("2026-03-01T00:00:00.000Z");
    expect(admittedEvents().length).toBeGreaterThan(0);
  });
});

describe("the shared ingestion seam", () => {
  test("a redelivered event is collapsed, not admitted twice", () => {
    const event = {
      id: "dup-1",
      employeeId: "E-1042",
      stepKey: "ob_offer_signed",
      type: "completed",
      occurredAt: "2026-01-01T00:00:00.000Z",
      recordedAt: "2026-01-01T00:00:00.000Z",
      source: "test",
      payloadHash: "dup1",
    };
    const first = ingestEvents([event]);
    const second = ingestEvents([event]);
    expect(first.accepted.length).toBe(1);
    expect(second.accepted.length).toBe(0);
    expect(second.duplicates).toBe(1);
  });
});
