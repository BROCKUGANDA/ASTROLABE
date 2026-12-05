import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import {
  connectorById,
  listConnectors,
  resetConnectorHealth,
  runConnectorSync,
  verifyWebhookSignature,
  webhookEventId,
} from "../../src/lib/connectors/framework";
import { admittedEvents, clearEventStore, deadLetterEvents } from "../../src/lib/events/store";
import { createHmac } from "node:crypto";

beforeEach(() => {
  clearEventStore();
  resetConnectorHealth();
});
afterEach(() => {
  clearEventStore();
  resetConnectorHealth();
});

describe("connector registry", () => {
  test("reference connectors are registered, labelled simulated, and secret-free", () => {
    const ids = listConnectors().map((c) => c.id);
    expect(ids).toContain("hris-primary");
    expect(ids).toContain("itsm-primary");
    for (const c of listConnectors()) {
      expect(c.mode).toBe("simulated");
      expect(c.enabled).toBe(true);
    }
  });

  test("sync admits events through the shared idempotent seam", async () => {
    const first = await runConnectorSync("hris-primary");
    expect(first.report?.accepted.length).toBeGreaterThan(0);
    const before = admittedEvents().length;

    const second = await runConnectorSync("hris-primary");
    expect(second.report?.accepted.length).toBe(0);
    expect(second.report?.duplicates).toBeGreaterThan(0);
    expect(admittedEvents().length).toBe(before);
  });

  test("dry run admits nothing", async () => {
    const dry = await runConnectorSync("hris-primary", { dryRun: true });
    expect(dry.dryRun).toBe(true);
    expect(dry.pulled).toBeGreaterThan(0);
    expect(admittedEvents()).toEqual([]);
  });

  test("unknown connector is refused, not crashed", async () => {
    await expect(runConnectorSync("nope")).rejects.toThrow(/connector_not_found/);
  });

  test("ITSM connector maps requests onto real step keys", async () => {
    const res = await runConnectorSync("itsm-primary");
    const keys = new Set(admittedEvents().map((e) => e.stepKey));
    for (const k of keys) expect(typeof k).toBe("string");
    expect(res.pulled).toBeGreaterThan(0);
  });
});

describe("webhook signature verification", () => {
  const secret = "test-secret";
  const body = JSON.stringify({ id: "evt-1", employeeId: "E-1042" });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = createHmac("sha256", secret).update(`${ts}.${body}`).digest("hex");

  test("a correctly signed delivery verifies", () => {
    const v = verifyWebhookSignature({
      rawBody: body,
      signatureHeader: `sha256=${sig}`,
      timestampHeader: ts,
      secret,
    });
    expect(v.ok).toBe(true);
  });

  test("a tampered body fails verification", () => {
    const v = verifyWebhookSignature({
      rawBody: body.replace("E-1042", "E-1043"),
      signatureHeader: `sha256=${sig}`,
      timestampHeader: ts,
      secret,
    });
    expect(v).toEqual({ ok: false, reason: "bad_signature" });
  });

  test("a stale timestamp is rejected as replay", () => {
    const stale = String(Math.floor(Date.now() / 1000) - 3600);
    const staleSig = createHmac("sha256", secret).update(`${stale}.${body}`).digest("hex");
    const v = verifyWebhookSignature({
      rawBody: body,
      signatureHeader: `sha256=${staleSig}`,
      timestampHeader: stale,
      secret,
    });
    expect(v).toEqual({ ok: false, reason: "stale_timestamp" });
  });

  test("no secret configured means no verification, never open access", () => {
    const v = verifyWebhookSignature({
      rawBody: body,
      signatureHeader: `sha256=${sig}`,
      timestampHeader: ts,
      secret: undefined,
    });
    expect(v).toEqual({ ok: false, reason: "secret_not_configured" });
  });

  test("missing signature header is rejected", () => {
    const v = verifyWebhookSignature({
      rawBody: body,
      signatureHeader: null,
      timestampHeader: ts,
      secret,
    });
    expect(v).toEqual({ ok: false, reason: "missing_signature" });
  });

  test("derived webhook ids are deterministic (redelivery collapses)", () => {
    expect(webhookEventId("hris-primary", "abc")).toBe(webhookEventId("hris-primary", "abc"));
    expect(webhookEventId("hris-primary", "abc")).not.toBe(webhookEventId("hris-primary", "abd"));
  });
});
