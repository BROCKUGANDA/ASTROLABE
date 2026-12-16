/**
 * ASTROLABE — Webhook subscriptions (integration directive §3, §7).
 *
 * The inbound side already exists: a connector's webhook is signature-verified
 * (`verifyWebhookSignature`) and admitted idempotently. What was missing is the
 * OUTBOUND side: an administrator registering "send `service_request.created`
 * to this endpoint", with a lifecycle, a signing secret reference, and a
 * delivery path that reuses the platform's existing outbox rather than a
 * second, weaker one.
 *
 * The pieces:
 *  - a subscription record (connector, event types, target, secret reference,
 *    state) with register / suspend / resume / revoke;
 *  - `matchingSubscriptions(eventType)` decides who wants an event;
 *  - `deliverEnvelope(envelope)` fans an outbound event out to each matching
 *    subscription through `enqueueEvent`, and `publishSubscriptions` publishes
 *    them with a handler that HMAC-signs the body and POSTs it.
 *
 * Safety rules, inherited from the outbox and stated here:
 *  - the secret is a REFERENCE resolved by the secret provider; its value is
 *    never stored here, logged, or returned by any function;
 *  - a delivery is idempotent per (subscription, event): the outbox event id is
 *    derived from both, so a redelivery collapses;
 *  - a suspended or revoked subscription receives nothing;
 *  - a failed delivery retries with backoff and dead-letters; it never blocks
 *    another subscription.
 */

import { createHmac } from "node:crypto";
import { persistRecord } from "@/lib/persistence/durable";
import { resolveSecret, hasSecret } from "@/lib/integrations/secrets";
import {
  enqueueEvent,
  publishOutbox,
  type EventEnvelope,
  type PublishReport,
} from "@/lib/integrations/events";
import { isKnownEventType } from "@/lib/integrations/events";

export type SubscriptionState = "active" | "suspended" | "revoked";

export interface Subscription {
  id: string;
  /** Which connector or subsystem this subscription belongs to. */
  connectorId: string;
  targetUrl: string;
  /** Event types it wants. Empty means every known type. */
  eventTypes: string[];
  /** The NAME of the secret used to sign deliveries, never its value. */
  secretRef: string | null;
  /** The tenant this endpoint belongs to. One tenant today ("default"). */
  tenantId: string;
  state: SubscriptionState;
  createdAt: string;
  updatedAt: string;
  lastDeliveryAt: string | null;
  deliveries: number;
  failures: number;
}

const subscriptions = new Map<string, Subscription>();
let sequence = 0;

function persist(sub: Subscription): void {
  persistRecord("webhook_subscription", sub.id, sub);
}

function copy(sub: Subscription): Subscription {
  return { ...sub, eventTypes: [...sub.eventTypes] };
}

export function listSubscriptions(state?: SubscriptionState): Subscription[] {
  const all = [...subscriptions.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return (state ? all.filter((s) => s.state === state) : all).map(copy);
}

export function subscriptionById(id: string): Subscription | null {
  const sub = subscriptions.get(id);
  return sub ? copy(sub) : null;
}

export interface RegisterInput {
  connectorId: string;
  targetUrl: string;
  eventTypes?: string[];
  secretRef?: string | null;
  actor: string;
  now?: Date;
  tenantId?: string;
}

function validateUrl(url: string): void {
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error("targetUrl must be an absolute URL");
  }
  // Outbound deliveries carry employee-scoped payloads. Plain HTTP would put
  // them on the wire in the clear, so it is refused rather than warned about.
  if (parsed.protocol !== "https:") throw new Error("targetUrl must use https");
}

export function registerSubscription(input: RegisterInput): Subscription {
  if (!input.connectorId.trim()) throw new Error("connectorId is required");
  validateUrl(input.targetUrl);
  const types = input.eventTypes ?? [];
  for (const type of types) {
    if (!isKnownEventType(type)) throw new Error(`unknown event type: ${type}`);
  }
  sequence += 1;
  const at = (input.now ?? new Date()).toISOString();
  const sub: Subscription = {
    id: `WH-${String(sequence).padStart(4, "0")}`,
    connectorId: input.connectorId,
    targetUrl: input.targetUrl,
    eventTypes: [...new Set(types)],
    secretRef: input.secretRef ?? null,
    tenantId: input.tenantId ?? "default",
    state: "active",
    createdAt: at,
    updatedAt: at,
    lastDeliveryAt: null,
    deliveries: 0,
    failures: 0,
  };
  subscriptions.set(sub.id, sub);
  persist(sub);
  return copy(sub);
}

function transition(id: string, state: SubscriptionState, now?: Date): Subscription {
  const sub = subscriptions.get(id);
  if (!sub) throw new Error(`subscription_not_found: ${id}`);
  if (sub.state === "revoked") throw new Error("a revoked subscription cannot be reused");
  sub.state = state;
  sub.updatedAt = (now ?? new Date()).toISOString();
  persist(sub);
  return copy(sub);
}

export function suspendSubscription(id: string, now?: Date): Subscription {
  return transition(id, "suspended", now);
}

export function resumeSubscription(id: string, now?: Date): Subscription {
  return transition(id, "active", now);
}

/** Revocation is terminal: a revoked endpoint must not come back to life. */
export function revokeSubscription(id: string, now?: Date): Subscription {
  return transition(id, "revoked", now);
}

export function matchingSubscriptions(eventType: string, tenantId = "default"): Subscription[] {
  return (
    [...subscriptions.values()]
      .filter((s) => s.state === "active")
      // An event only ever fans out inside its own tenant.
      .filter((s) => s.tenantId === tenantId)
      .filter((s) => s.eventTypes.length === 0 || s.eventTypes.includes(eventType))
      .map(copy)
  );
}

/** The event id an outbound delivery uses: one per (tenant, subscription, event). */
export function deliveryEventId(subscriptionId: string, envelope: EventEnvelope): string {
  return `${envelope.tenantId}:wh-${subscriptionId}-${envelope.eventId}`;
}

/**
 * Fan an outbound event out to every matching subscription. Returns how many
 * deliveries were queued (and how many were already queued).
 */
export function deliverEnvelope(envelope: EventEnvelope): {
  queued: number;
  duplicates: number;
  targets: string[];
} {
  const matches = matchingSubscriptions(envelope.eventType, envelope.tenantId);
  let queued = 0;
  let duplicates = 0;
  const targets: string[] = [];
  for (const sub of matches) {
    const eventId = deliveryEventId(sub.id, envelope);
    const result = enqueueEvent({
      ...envelope,
      eventId,
      payload: { subscriptionId: sub.id, event: envelope },
    });
    if (result.queued) {
      queued += 1;
      targets.push(sub.id);
    } else {
      duplicates += 1;
    }
  }
  return { queued, duplicates, targets };
}

/**
 * The signature a receiver verifies: sha256 HMAC over "<timestamp>.<body>",
 * the same shape the inbound webhook verification expects.
 */
export function signDelivery(
  body: string,
  timestamp: string,
  secretRef: string | null,
): string | null {
  const secret = resolveSecret(secretRef);
  if (!secret) return null;
  return `sha256=${createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`;
}

// Per-target circuit breaker. Same numbers as the execution queue's breaker
// (copied, not shared: the queue is not imported into the integration path).
const BREAKER_FAILURE_THRESHOLD = 3;
const BREAKER_COOLDOWN_MS = 60_000;
const breaker = new Map<string, { failures: number; openUntil: number }>();

/**
 * Publish queued deliveries. Each entry names its subscription in the payload;
 * a subscription with no resolvable signing secret is not sent unsigned.
 */
export async function publishSubscriptions(
  options: { now?: Date; maxAttempts?: number; fetchImpl?: typeof fetch } = {},
): Promise<PublishReport> {
  const doFetch = options.fetchImpl ?? fetch;
  const nowMs = (options.now ?? new Date()).getTime();
  return publishOutbox(
    async (envelope) => {
      const payload = envelope.payload as { subscriptionId?: string; event?: EventEnvelope };
      const sub = payload.subscriptionId ? subscriptions.get(payload.subscriptionId) : null;
      if (!sub || sub.state !== "active") throw new Error("subscription is not active");

      // A target that keeps failing is not hammered every tick: the circuit
      // opens after the threshold and stays open for the cooldown.
      const state = breaker.get(sub.targetUrl) ?? { failures: 0, openUntil: 0 };
      if (state.openUntil > nowMs) {
        throw new Error("circuit open: recent delivery failures to this target");
      }

      // Unix seconds, the format the inbound verifier expects: a receiver
      // must be able to verify a delivery with the same code the platform
      // uses to verify its own webhooks.
      const timestamp = String(Math.floor(nowMs / 1000));
      const body = JSON.stringify(payload.event ?? envelope);
      const signature = signDelivery(body, timestamp, sub.secretRef);
      if (!signature) throw new Error("no signing secret is configured for this subscription");
      let res: Response;
      try {
        res = await doFetch(sub.targetUrl, {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-astrolabe-timestamp": timestamp,
            "x-astrolabe-signature": signature,
          },
          body,
        });
        if (!res.ok) throw new Error(`delivery failed: HTTP ${res.status}`);
      } catch (err) {
        state.failures += 1;
        if (state.failures >= BREAKER_FAILURE_THRESHOLD) {
          state.openUntil = nowMs + BREAKER_COOLDOWN_MS;
          state.failures = 0;
        }
        breaker.set(sub.targetUrl, state);
        throw err;
      }
      breaker.set(sub.targetUrl, { failures: 0, openUntil: 0 });
      sub.lastDeliveryAt = new Date(nowMs).toISOString();
      sub.deliveries += 1;
      persist(sub);
    },
    { now: options.now, maxAttempts: options.maxAttempts },
  );
}

export interface SubscriptionRestoreReport {
  subscriptions: number;
}

export function restoreSubscriptions(rows: Subscription[]): SubscriptionRestoreReport {
  subscriptions.clear();
  for (const sub of rows) subscriptions.set(sub.id, copy(sub));
  // The next id must never collide with a restored one. Row COUNT is not
  // the high-water mark: a deleted subscription leaves a gap, and
  // WH-0004 can exist with three rows.
  for (const sub of rows) {
    const n = Number(/^WH-(\d+)$/.exec(sub.id)?.[1] ?? 0);
    if (Number.isFinite(n) && n > sequence) sequence = n;
  }
  return { subscriptions: subscriptions.size };
}

export function clearSubscriptionsForTesting(): void {
  subscriptions.clear();
  breaker.clear();
  sequence = 0;
}

/** Presence of a signing secret, for the admin screen. Never the value. */
export function subscriptionSecretConfigured(sub: Subscription): boolean {
  return sub.secretRef ? hasSecret(sub.secretRef) : false;
}
