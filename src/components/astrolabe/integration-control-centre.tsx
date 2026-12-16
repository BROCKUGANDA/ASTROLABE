"use client";

/**
 * Integration Control Centre (enterprise directive §6).
 *
 * One place where an operator can see what is connected, what each
 * connection can do, who owns each field, how a payload becomes a
 * canonical record, and what the event pipeline is doing with it.
 *
 * Everything on this screen is real: the connectors listed are the ones the
 * server has registered, the actions call guarded endpoints and audit
 * themselves, the field registry is the one the validator enforces, a
 * mapping preview is run through the same code the sync uses, and the
 * outbox is written through to the durable backend (the monitor names which
 * one). Where something is not built — a live tenant, a session-backed
 * identity provider — the screen says so instead of implying otherwise.
 */

import { useCallback, useEffect, useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  CircleDot,
  Database,
  KeyRound,
  Loader2,
  Pause,
  Play,
  Plug,
  RefreshCw,
  ScrollText,
  ShieldCheck,
  Sigma,
  Trash2,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import type { ConnectorStatus } from "@/lib/connectors/framework";
import type { CanonicalKind, Classification } from "@/lib/integrations/contracts";
import type { ConnectorMapping } from "@/lib/integrations/mapping";

interface ApiEnvelope<T> {
  ok: boolean;
  data: T | null;
  error: { code: string; message: string; hint?: string } | null;
}

interface CapabilityEntry {
  id: string;
  description: string;
  offeredBy: { connectorId: string; read: boolean; write: boolean }[];
}

interface ContractField {
  field: string;
  owner: string;
  precedence: number;
  classification: Classification;
  syncDirection: string;
  purposes: string[];
  freshness: string;
  required: boolean;
}

interface ContractKind {
  kind: CanonicalKind;
  fields: ContractField[];
}

interface EventMonitor {
  outbox: {
    total: number;
    byState: Record<string, number>;
    durability: { writeThrough: boolean; backend: string; survivesRestart: boolean };
    entries: {
      eventId: string;
      eventType: string;
      source: string;
      state: string;
      attempts: number;
      lastError: string | null;
      nextAttemptAt: string | null;
    }[];
  };
  admitted: { total: number; duplicateCollapsed: number; events: unknown[] };
  deadLetters: {
    eventId: string;
    employeeId: string | null;
    stepKey: string | null;
    reason: string;
    detail: string;
    quarantinedAt: string;
  }[];
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", ...init });
  const body = (await res.json()) as ApiEnvelope<T>;
  if (!res.ok || !body.ok || body.data === null) {
    throw new Error(body.error?.message ?? `Request failed (${res.status})`);
  }
  return body.data;
}

type Tab = "connections" | "capabilities" | "contracts" | "mapping" | "events" | "webhooks";

interface SubscriptionView {
  id: string;
  connectorId: string;
  targetUrl: string;
  eventTypes: string[];
  secretRef: string | null;
  secretConfigured?: boolean;
  state: "active" | "suspended" | "revoked";
  deliveries: number;
  failures: number;
  lastDeliveryAt: string | null;
}

export function IntegrationControlCentre() {
  const locale = useAppStore((s) => s.locale);
  const ar = locale === "ar";

  const [tab, setTab] = useState<Tab>("connections");
  const [connectors, setConnectors] = useState<ConnectorStatus[]>([]);
  const [capabilities, setCapabilities] = useState<CapabilityEntry[]>([]);
  const [contracts, setContracts] = useState<ContractKind[]>([]);
  const [monitor, setMonitor] = useState<EventMonitor | null>(null);
  const [subscriptions, setSubscriptions] = useState<SubscriptionView[]>([]);
  const [newHook, setNewHook] = useState({ connectorId: "", targetUrl: "", secretRef: "" });
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [conn, contractsData, events, hooks] = await Promise.all([
        fetchJson<{ connectors: ConnectorStatus[]; capabilities: CapabilityEntry[] }>(
          "/api/v1/admin/connectors",
        ),
        fetchJson<{ kinds: ContractKind[] }>("/api/v1/admin/connectors/contracts"),
        fetchJson<EventMonitor>("/api/v1/admin/connectors/events"),
        fetchJson<{ subscriptions: SubscriptionView[] }>("/api/v1/admin/integration/subscriptions"),
      ]);
      setConnectors(conn.connectors);
      setCapabilities(conn.capabilities ?? []);
      setContracts(contractsData.kinds);
      setMonitor(events);
      setSubscriptions(hooks.subscriptions);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const act = useCallback(
    async (id: string, action: string, body?: Record<string, unknown>) => {
      setBusy(`${id}:${action}`);
      setError(null);
      setNotice(null);
      try {
        const result = await fetchJson<Record<string, unknown>>(`/api/v1/admin/connectors/${id}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ action, ...(body ?? {}) }),
        });
        setNotice(
          typeof result.skippedReason === "string"
            ? `${id}: ${result.skippedReason}`
            : `${id}: ${action.replace(/_/g, " ")} done`,
        );
        await load();
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  const tabs: { id: Tab; label: string; labelAr: string; Icon: typeof Plug }[] = [
    { id: "connections", label: "Connections", labelAr: "الاتصالات", Icon: Plug },
    { id: "capabilities", label: "Capabilities", labelAr: "القدرات", Icon: Sigma },
    { id: "contracts", label: "Data contracts", labelAr: "عقود البيانات", Icon: Database },
    { id: "mapping", label: "Field mapping", labelAr: "ربط الحقول", Icon: ScrollText },
    { id: "events", label: "Event monitor", labelAr: "مراقب الأحداث", Icon: CircleDot },
    { id: "webhooks", label: "Webhooks", labelAr: "الخطافات", Icon: KeyRound },
  ];

  return (
    <div
      className="mx-auto w-full max-w-[1320px] px-4 py-6 sm:px-6 lg:px-8 lg:py-10"
      dir={ar ? "rtl" : "ltr"}
    >
      <header className="mb-5 flex flex-wrap items-start justify-between gap-3">
        <div>
          <div
            className="flex items-center gap-2 text-[11px] font-semibold uppercase tracking-[0.18em]"
            style={{ color: "var(--brand-400)" }}
          >
            <Plug className="h-3.5 w-3.5" strokeWidth={1.75} />
            <span>{ar ? "مركز التحكم بالتكامل" : "Integration control centre"}</span>
            <span
              className="rounded-full px-2 py-0.5 text-[9px] font-medium normal-case tracking-normal"
              style={{
                color: "var(--accent-500)",
                border: "1px solid color-mix(in srgb, var(--accent-500) 30%, transparent)",
                background: "color-mix(in srgb, var(--accent-500) 10%, transparent)",
              }}
            >
              {ar ? "محمي بالأدوار" : "role-gated"}
            </span>
          </div>
          <h1
            className="mt-2 text-[26px] font-semibold tracking-tight sm:text-[30px]"
            style={{ color: "var(--text-hi)" }}
          >
            {ar ? "ما هو متصل، ومن يملك الحقل" : "What is connected, and who owns the field"}
          </h1>
          <p className="mt-1 max-w-[76ch] text-[13px]" style={{ color: "var(--text-mid)" }}>
            {ar
              ? "كل موصل هنا مسجَّل على الخادم، وكل إجراء يُسجَّل في سلسلة التدقيق."
              : "Every connection here is registered on the server, and every action is written to the audit chain."}
          </p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          className="ast-focus inline-flex h-9 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium"
          style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
        >
          <RefreshCw
            className={`h-3.5 w-3.5 ${loading ? "animate-spin" : ""}`}
            strokeWidth={1.75}
          />
          {ar ? "تحديث" : "Refresh"}
        </button>
      </header>

      {/* The tab strip */}
      <div className="mb-4 overflow-x-auto">
        <nav
          className="ast-scroll-x flex w-fit items-center gap-1 overflow-x-auto rounded-full p-1.5"
          style={{ background: "var(--surface-2)", border: "1px solid var(--border)" }}
          aria-label={ar ? "أقسام مركز التكامل" : "Integration sections"}
        >
          {tabs.map((t) => {
            const Icon = t.Icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                aria-pressed={active}
                className="ast-focus inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[12px] font-medium whitespace-nowrap"
                style={{
                  background: active ? "var(--brand-500)" : "transparent",
                  color: active ? "var(--surface-0)" : "var(--text-mid)",
                }}
              >
                <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
                {ar ? t.labelAr : t.label}
              </button>
            );
          })}
        </nav>
      </div>

      {(error || notice) && (
        <div
          role={error ? "alert" : "status"}
          className="mb-4 flex items-start gap-2 rounded-[10px] p-3 text-[11px]"
          style={{
            background: "var(--surface-1)",
            border: `1px solid ${error ? "var(--status-friction)" : "var(--border)"}`,
            color: "var(--text-mid)",
          }}
        >
          {error ? (
            <AlertTriangle
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              strokeWidth={1.75}
              style={{ color: "var(--status-friction)" }}
            />
          ) : (
            <CheckCircle2
              className="mt-0.5 h-3.5 w-3.5 shrink-0"
              strokeWidth={1.75}
              style={{ color: "var(--status-steady)" }}
            />
          )}
          <span>{error ?? notice}</span>
        </div>
      )}

      {loading && (
        <div role="status" aria-label={ar ? "جارٍ التحميل" : "Loading"} className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-24 animate-pulse rounded-[12px]"
              style={{ background: "var(--surface-1)" }}
            />
          ))}
        </div>
      )}

      {!loading && tab === "connections" && (
        <Connections connectors={connectors} busy={busy} ar={ar} onAction={act} />
      )}

      {!loading && tab === "capabilities" && (
        <Capabilities capabilities={capabilities} connectors={connectors} ar={ar} />
      )}

      {!loading && tab === "contracts" && <Contracts contracts={contracts} ar={ar} />}

      {!loading && tab === "mapping" && (
        <MappingEditor
          connectors={connectors}
          contracts={contracts}
          ar={ar}
          onAction={act}
          busy={busy}
        />
      )}

      {!loading && tab === "events" && <EventMonitorView monitor={monitor} ar={ar} />}

      {!loading && tab === "webhooks" && (
        <WebhookSubscriptions
          subscriptions={subscriptions}
          connectors={connectors}
          form={newHook}
          onFormChange={setNewHook}
          busy={busy}
          ar={ar}
          onAct={async (action, id) => {
            setBusy(`${id}:${action}`);
            setError(null);
            setNotice(null);
            try {
              const result = await fetchJson<{ subscription: SubscriptionView }>(
                "/api/v1/admin/integration/subscriptions",
                {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({ action, id }),
                },
              );
              setNotice(`${result.subscription.id}: ${action} done`);
              await load();
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            } finally {
              setBusy(null);
            }
          }}
          onRegister={async () => {
            setBusy("register");
            setError(null);
            setNotice(null);
            try {
              const result = await fetchJson<{ subscription: SubscriptionView }>(
                "/api/v1/admin/integration/subscriptions",
                {
                  method: "POST",
                  headers: { "content-type": "application/json" },
                  body: JSON.stringify({
                    action: "register",
                    connectorId: newHook.connectorId,
                    targetUrl: newHook.targetUrl,
                    secretRef: newHook.secretRef || null,
                  }),
                },
              );
              setNotice(`${result.subscription.id}: registered`);
              setNewHook({ connectorId: "", targetUrl: "", secretRef: "" });
              await load();
            } catch (err) {
              setError(err instanceof Error ? err.message : String(err));
            } finally {
              setBusy(null);
            }
          }}
        />
      )}
    </div>
  );
}

/* ────────────────────────────────────────────
   Webhook subscriptions
   ──────────────────────────────────────────── */

function WebhookSubscriptions({
  subscriptions,
  connectors,
  form,
  onFormChange,
  busy,
  ar,
  onAct,
  onRegister,
}: {
  subscriptions: SubscriptionView[];
  connectors: ConnectorStatus[];
  form: { connectorId: string; targetUrl: string; secretRef: string };
  onFormChange: (next: { connectorId: string; targetUrl: string; secretRef: string }) => void;
  busy: string | null;
  ar: boolean;
  onAct: (action: "suspend" | "resume" | "revoke", id: string) => void;
  onRegister: () => void;
}) {
  const canRegister =
    form.connectorId.trim().length > 0 && form.targetUrl.startsWith("https://") && busy === null;
  return (
    <div className="space-y-4">
      <section className="ast-card p-5">
        <h2 className="text-[15px] font-semibold" style={{ color: "var(--text-hi)" }}>
          {ar ? "الخطافات الصادرة" : "Outbound webhooks"}
        </h2>
        <p className="mt-1 text-[12px]" style={{ color: "var(--text-mid)" }}>
          {ar
            ? "كل تسليم يُوقَّع بسرّ مُشار إليه بالاسم فقط، ويُسلَّم مرة على الأقل عبر صندوق الصادر، ويُعاد المحاولة ثم يُدرج في قائمة الميت."
            : "Every delivery is signed with a secret referenced by name only, delivered at-least-once through the outbox, retried, then dead-lettered."}
        </p>

        {subscriptions.length === 0 ? (
          <p className="mt-3 text-[12px]" style={{ color: "var(--text-lo)" }}>
            {ar ? "لا خطافات مسجّلة بعد." : "No webhooks are registered yet."}
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {subscriptions.map((sub) => (
              <li
                key={sub.id}
                className="flex flex-wrap items-center gap-2 rounded-[10px] p-3 text-[12px]"
                style={{ background: "var(--surface-2)", border: "1px solid var(--border)" }}
              >
                <span className="font-mono" style={{ color: "var(--brand-400)" }} dir="ltr">
                  {sub.id}
                </span>
                <Badge
                  tone={
                    sub.state === "active"
                      ? "steady"
                      : sub.state === "suspended"
                        ? "watch"
                        : "friction"
                  }
                >
                  {sub.state}
                </Badge>
                <span
                  className="min-w-0 flex-1 truncate"
                  style={{ color: "var(--text-hi)" }}
                  dir="ltr"
                >
                  {sub.connectorId} → {sub.targetUrl}
                </span>
                <span style={{ color: "var(--text-lo)" }}>
                  {sub.secretRef
                    ? sub.secretConfigured
                      ? ar
                        ? "موقّع"
                        : "signed"
                      : ar
                        ? "السرّ غير مهيّأ"
                        : "secret not configured"
                    : ar
                      ? "بلا سرّ"
                      : "no secret"}
                </span>
                <span className="tabular" style={{ color: "var(--text-lo)" }} dir="ltr">
                  {sub.deliveries} ✓ · {sub.failures} ✕
                </span>
                {sub.state !== "revoked" ? (
                  <>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => onAct(sub.state === "active" ? "suspend" : "resume", sub.id)}
                      className="ast-focus inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                      style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
                    >
                      {sub.state === "active" ? (
                        <Pause className="h-3 w-3" strokeWidth={1.75} />
                      ) : (
                        <Play className="h-3 w-3" strokeWidth={1.75} />
                      )}
                      {sub.state === "active"
                        ? ar
                          ? "إيقاف"
                          : "Suspend"
                        : ar
                          ? "استئناف"
                          : "Resume"}
                    </button>
                    <button
                      type="button"
                      disabled={busy !== null}
                      onClick={() => onAct("revoke", sub.id)}
                      className="ast-focus inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                      style={{ border: "1px solid var(--border)", color: "var(--status-friction)" }}
                    >
                      <Trash2 className="h-3 w-3" strokeWidth={1.75} />
                      {ar ? "إبطال" : "Revoke"}
                    </button>
                  </>
                ) : (
                  <span className="text-[10px]" style={{ color: "var(--text-lo)" }}>
                    {ar ? "مُبطل نهائياً" : "revoked permanently"}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="ast-card p-5">
        <h2 className="text-[15px] font-semibold" style={{ color: "var(--text-hi)" }}>
          {ar ? "تسجيل خطاف" : "Register a webhook"}
        </h2>
        <div className="mt-3 grid gap-2 sm:grid-cols-3">
          <label className="text-[11px]" style={{ color: "var(--text-mid)" }}>
            {ar ? "الموصّل" : "Connector"}
            <select
              value={form.connectorId}
              onChange={(e) => onFormChange({ ...form, connectorId: e.target.value })}
              className="ast-focus mt-1 h-9 w-full rounded-md px-2 text-[12px]"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-hi)",
              }}
            >
              <option value="">{ar ? "اختر" : "Choose"}</option>
              {connectors.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.id}
                </option>
              ))}
            </select>
          </label>
          <label className="text-[11px]" style={{ color: "var(--text-mid)" }}>
            {ar ? "العنوان (https)" : "Target URL (https)"}
            <input
              value={form.targetUrl}
              onChange={(e) => onFormChange({ ...form, targetUrl: e.target.value })}
              placeholder="https://…"
              dir="ltr"
              className="ast-focus mt-1 h-9 w-full rounded-md px-2 text-[12px]"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-hi)",
              }}
            />
          </label>
          <label className="text-[11px]" style={{ color: "var(--text-mid)" }}>
            {ar ? "اسم السرّ (لا قيمته)" : "Secret reference (not its value)"}
            <input
              value={form.secretRef}
              onChange={(e) => onFormChange({ ...form, secretRef: e.target.value })}
              placeholder="ASTROLABE_WEBHOOK_SECRET"
              dir="ltr"
              className="ast-focus mt-1 h-9 w-full rounded-md px-2 text-[12px]"
              style={{
                background: "var(--surface-2)",
                border: "1px solid var(--border)",
                color: "var(--text-hi)",
              }}
            />
          </label>
        </div>
        <button
          type="button"
          onClick={onRegister}
          disabled={!canRegister}
          className="ast-focus mt-3 inline-flex h-9 items-center gap-2 rounded-full px-4 text-[12px] font-semibold disabled:opacity-50"
          style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
        >
          {busy === "register" ? (
            <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
          ) : (
            <Plug className="h-3.5 w-3.5" strokeWidth={1.75} />
          )}
          {ar ? "سجّل" : "Register"}
        </button>
      </section>
    </div>
  );
}

/* ────────────────────────────────────────────
   Connections
   ──────────────────────────────────────────── */

function Badge({
  children,
  tone = "neutral",
}: {
  children: React.ReactNode;
  tone?: "neutral" | "steady" | "watch" | "friction" | "brass";
}) {
  const colour =
    tone === "steady"
      ? "var(--status-steady)"
      : tone === "watch"
        ? "var(--status-watch)"
        : tone === "friction"
          ? "var(--status-friction)"
          : tone === "brass"
            ? "var(--accent-500)"
            : "var(--text-lo)";
  return (
    <span
      className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-medium"
      style={{
        color: colour,
        border: `1px solid color-mix(in srgb, ${colour} 34%, transparent)`,
        background: `color-mix(in srgb, ${colour} 10%, transparent)`,
      }}
    >
      {children}
    </span>
  );
}

function Connections({
  connectors,
  busy,
  ar,
  onAction,
}: {
  connectors: ConnectorStatus[];
  busy: string | null;
  ar: boolean;
  onAction: (id: string, action: string) => void;
}) {
  if (connectors.length === 0) {
    return (
      <p className="text-[13px]" style={{ color: "var(--text-mid)" }}>
        {ar ? "لا توجد اتصالات مسجَّلة." : "No connections are registered."}
      </p>
    );
  }
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {connectors.map((c) => {
        const isBusy = busy?.startsWith(`${c.id}:`) ?? false;
        return (
          <section key={c.id} className="ast-card p-4 sm:p-5">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0">
                <h2
                  className="truncate text-[15px] font-semibold"
                  style={{ color: "var(--text-hi)" }}
                >
                  {c.name}
                </h2>
                <p className="mt-0.5 font-mono text-[11px]" style={{ color: "var(--text-lo)" }}>
                  {c.id} · {c.kind}
                </p>
              </div>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-1.5">
                {c.mode === "simulated" ? (
                  <Badge tone="brass">{ar ? "محاكاة" : "simulated"}</Badge>
                ) : (
                  <Badge tone="steady">{ar ? "مباشر" : "live"}</Badge>
                )}
                <Badge
                  tone={
                    c.state === "active" ? "steady" : c.state === "suspended" ? "watch" : "friction"
                  }
                >
                  {c.state}
                </Badge>
              </div>
            </div>

            {c.description && (
              <p className="mt-2 text-[12px]" style={{ color: "var(--text-mid)" }}>
                {c.description}
              </p>
            )}

            <dl
              className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1.5 text-[11px] sm:grid-cols-3"
              style={{ color: "var(--text-lo)" }}
            >
              <div>
                <dt className="uppercase tracking-[0.12em]">auth</dt>
                <dd className="mt-0.5" style={{ color: "var(--text-mid)" }}>
                  {c.authScheme}
                </dd>
              </div>
              <div>
                <dt className="uppercase tracking-[0.12em]">{ar ? "سر" : "secret"}</dt>
                <dd className="mt-0.5 flex items-center gap-1" style={{ color: "var(--text-mid)" }}>
                  <KeyRound className="h-3 w-3" strokeWidth={1.75} />
                  {c.secretEnv ? (
                    <>
                      <span className="font-mono">{c.secretEnv}</span>
                      {!c.secretConfigured && (
                        <Badge tone="friction">{ar ? "غير مضبوط" : "unset"}</Badge>
                      )}
                    </>
                  ) : ar ? (
                    "لا شيء"
                  ) : (
                    "none"
                  )}
                </dd>
              </div>
              <div>
                <dt className="uppercase tracking-[0.12em]">{ar ? "المزامنة" : "sync"}</dt>
                <dd className="mt-0.5" style={{ color: "var(--text-mid)" }}>
                  {c.sync.mode} · {c.sync.intervalMinutes}m
                </dd>
              </div>
              <div>
                <dt className="uppercase tracking-[0.12em]">{ar ? "المؤشر" : "cursor"}</dt>
                <dd className="mt-0.5 truncate font-mono" style={{ color: "var(--text-mid)" }}>
                  {c.sync.cursor ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="uppercase tracking-[0.12em]">{ar ? "حدّ الماء" : "watermark"}</dt>
                <dd className="mt-0.5 truncate font-mono" style={{ color: "var(--text-mid)" }}>
                  {c.sync.watermark ?? "—"}
                </dd>
              </div>
              <div>
                <dt className="uppercase tracking-[0.12em]">{ar ? "آخر مزامنة" : "last sync"}</dt>
                <dd className="mt-0.5" style={{ color: "var(--text-mid)" }}>
                  {c.lastSyncAt ? new Date(c.lastSyncAt).toLocaleString() : "—"}
                </dd>
              </div>
            </dl>

            {c.capabilities.length > 0 && (
              <div className="mt-3 flex flex-wrap gap-1.5">
                {c.capabilities.map((cap) => (
                  <Badge key={cap.id}>
                    {cap.id}
                    {cap.write ? " ↑↓" : cap.read ? " ↑" : ""}
                  </Badge>
                ))}
              </div>
            )}

            {c.lastError && (
              <p
                className="mt-3 rounded-[10px] p-2.5 text-[11px]"
                style={{
                  background: "var(--surface-2)",
                  border: "1px solid var(--border)",
                  color: "var(--text-mid)",
                }}
              >
                <span className="font-medium" style={{ color: "var(--status-friction)" }}>
                  {c.lastErrorClass ?? "error"}:
                </span>{" "}
                {c.lastError}
              </p>
            )}

            <div className="mt-4 flex flex-wrap gap-2">
              <ActionButton
                label={ar ? "مزامنة" : "Sync"}
                Icon={Play}
                busy={isBusy && busy === `${c.id}:sync`}
                disabled={c.state !== "active"}
                onClick={() => onAction(c.id, "sync")}
              />
              <ActionButton
                label={ar ? "تجربة" : "Dry run"}
                Icon={CircleDot}
                busy={isBusy && busy === `${c.id}:dry_run`}
                disabled={c.state !== "active"}
                onClick={() => onAction(c.id, "dry_run")}
              />
              <ActionButton
                label={ar ? "فحص الاتصال" : "Test connection"}
                Icon={Plug}
                busy={isBusy && busy === `${c.id}:test`}
                disabled={c.state === "revoked"}
                onClick={() => onAction(c.id, "test")}
              />
              {c.state === "active" ? (
                <ActionButton
                  label={ar ? "إيقاف مؤقت" : "Suspend"}
                  Icon={Pause}
                  busy={isBusy && busy === `${c.id}:suspend`}
                  onClick={() => onAction(c.id, "suspend")}
                />
              ) : c.state === "suspended" ? (
                <ActionButton
                  label={ar ? "استئناف" : "Resume"}
                  Icon={Play}
                  busy={isBusy && busy === `${c.id}:resume`}
                  onClick={() => onAction(c.id, "resume")}
                />
              ) : null}
              {c.state !== "revoked" && (
                <ActionButton
                  label={ar ? "سحب الاعتماد" : "Revoke"}
                  Icon={Trash2}
                  tone="friction"
                  busy={isBusy && busy === `${c.id}:revoke`}
                  onClick={() => onAction(c.id, "revoke")}
                />
              )}
            </div>
            {c.state === "revoked" && (
              <p className="mt-2 text-[11px]" style={{ color: "var(--text-lo)" }}>
                {ar
                  ? "سُحب الاعتماد نهائيًا. إعادة الاتصال تتطلب إصدارًا جديدًا من هذا الموصل — لا يُعاد الاعتماد المسحوب في مكانه أبدًا."
                  : "Revocation is permanent. Reconnecting takes a new version of this connector — a revoked credential is never re-enabled in place."}
              </p>
            )}
          </section>
        );
      })}
    </div>
  );
}

function ActionButton({
  label,
  Icon,
  onClick,
  busy,
  disabled,
  tone = "neutral",
}: {
  label: string;
  Icon: typeof Play;
  onClick: () => void;
  busy?: boolean;
  disabled?: boolean;
  tone?: "neutral" | "friction";
}) {
  const colour = tone === "friction" ? "var(--status-friction)" : "var(--text-mid)";
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled || busy}
      className="ast-focus inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium disabled:opacity-40"
      style={{ border: "1px solid var(--border)", color: colour }}
    >
      {busy ? (
        <Loader2 className="h-3.5 w-3.5 animate-spin" strokeWidth={1.75} />
      ) : (
        <Icon className="h-3.5 w-3.5" strokeWidth={1.75} />
      )}
      {label}
    </button>
  );
}

/* ────────────────────────────────────────────
   Capabilities
   ──────────────────────────────────────────── */

function Capabilities({
  capabilities,
  connectors,
  ar,
}: {
  capabilities: CapabilityEntry[];
  connectors: ConnectorStatus[];
  ar: boolean;
}) {
  const live = connectors.filter((c) => c.mode === "live");
  return (
    <div className="space-y-4">
      <p className="text-[12px]" style={{ color: "var(--text-mid)" }}>
        {ar
          ? "ما الذي يمكن للمنصة فعله، وأي اتصال يوفّره. القدرة التي لا يوفّرها أي اتصال هي فجوة تكامل يجب سدّها."
          : "What the platform can do, and which connection offers it. A capability that nobody offers is an integration gap to close."}
      </p>
      {capabilities.length === 0 ? (
        <p className="text-[13px]" style={{ color: "var(--text-mid)" }}>
          {ar ? "لم تُعلن أي قدرات بعد." : "No capabilities have been declared yet."}
        </p>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {capabilities.map((cap) => (
            <section key={cap.id} className="ast-card p-4">
              <div className="flex items-center justify-between gap-2">
                <h3
                  className="font-mono text-[12px] font-semibold"
                  style={{ color: "var(--text-hi)" }}
                >
                  {cap.id}
                </h3>
                <ShieldCheck
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  style={{ color: "var(--brand-400)" }}
                />
              </div>
              <p className="mt-1 text-[12px]" style={{ color: "var(--text-mid)" }}>
                {cap.description}
              </p>
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {cap.offeredBy.map((o) => {
                  const connector = connectors.find((c) => c.id === o.connectorId);
                  const simulated = connector?.mode !== "live";
                  return (
                    <Badge key={o.connectorId} tone={simulated ? "brass" : "steady"}>
                      {o.connectorId} ·{" "}
                      {o.read && o.write ? "read/write" : o.read ? "read" : "write"}
                      {simulated ? ` · ${ar ? "محاكاة" : "simulated"}` : ""}
                    </Badge>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
      )}
      {live.length === 0 && (
        <p className="text-[12px]" style={{ color: "var(--text-lo)" }}>
          {ar
            ? "لا يوجد اتصال مباشر في هذا البناء. الموصلات المرجعية تعمل على الحزمة الاصطناعية."
            : "No live connection exists in this build. The reference connectors run against the synthetic pack."}
        </p>
      )}
    </div>
  );
}

/* ────────────────────────────────────────────
   Contracts
   ──────────────────────────────────────────── */

function Contracts({ contracts, ar }: { contracts: ContractKind[]; ar: boolean }) {
  const [open, setOpen] = useState<string>(contracts[0]?.kind ?? "");
  return (
    <div className="space-y-3">
      <p className="text-[12px]" style={{ color: "var(--text-mid)" }}>
        {ar
          ? "من يملك كل حقل، وأين تُركّس البيانات. الحقل الذي لا يملكه أحد لا يُقبل."
          : "Who owns each field, and how sensitive it is. A field nobody owns is not admitted."}
      </p>
      {contracts.map((c) => (
        <section key={c.kind} className="ast-card overflow-hidden">
          <button
            type="button"
            onClick={() => setOpen(open === c.kind ? "" : c.kind)}
            aria-expanded={open === c.kind}
            className="ast-focus flex w-full items-center justify-between gap-3 px-4 py-3 text-left"
          >
            <span
              className="font-mono text-[12px] font-semibold"
              style={{ color: "var(--text-hi)" }}
            >
              {c.kind}
            </span>
            <span className="text-[11px]" style={{ color: "var(--text-lo)" }}>
              {c.fields.length} {ar ? "حقول" : "fields"}
            </span>
          </button>
          {open === c.kind && (
            <div className="overflow-x-auto px-4 pb-4">
              <table className="w-full min-w-[640px] text-left text-[11px]">
                <thead>
                  <tr style={{ color: "var(--text-lo)" }}>
                    <th className="py-1.5 pr-3 font-medium uppercase tracking-[0.1em]">
                      {ar ? "الحقل" : "field"}
                    </th>
                    <th className="py-1.5 pr-3 font-medium uppercase tracking-[0.1em]">
                      {ar ? "المالك" : "owner"}
                    </th>
                    <th className="py-1.5 pr-3 font-medium uppercase tracking-[0.1em]">
                      {ar ? "الأولوية" : "precedence"}
                    </th>
                    <th className="py-1.5 pr-3 font-medium uppercase tracking-[0.1em]">
                      {ar ? "التصنيف" : "classification"}
                    </th>
                    <th className="py-1.5 pr-3 font-medium uppercase tracking-[0.1em]">
                      {ar ? "الاتجاه" : "direction"}
                    </th>
                    <th className="py-1.5 font-medium uppercase tracking-[0.1em]">
                      {ar ? "الغرض" : "purpose"}
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {c.fields.map((f) => (
                    <tr
                      key={f.field}
                      style={{
                        borderTop: "1px solid var(--border-soft)",
                        color: "var(--text-mid)",
                      }}
                    >
                      <td className="py-1.5 pr-3 font-mono" style={{ color: "var(--text-hi)" }}>
                        {f.field}
                        {f.required && <span style={{ color: "var(--status-watch)" }}> *</span>}
                      </td>
                      <td className="py-1.5 pr-3">{f.owner}</td>
                      <td className="py-1.5 pr-3 tabular">{f.precedence}</td>
                      <td className="py-1.5 pr-3">
                        <Badge
                          tone={
                            f.classification === "restricted"
                              ? "friction"
                              : f.classification === "confidential"
                                ? "watch"
                                : "neutral"
                          }
                        >
                          {f.classification}
                        </Badge>
                      </td>
                      <td className="py-1.5 pr-3">{f.syncDirection}</td>
                      <td className="py-1.5">{f.purposes.join(", ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

/* ────────────────────────────────────────────
   The field-mapping editor
   ──────────────────────────────────────────── */

function MappingEditor({
  connectors,
  contracts,
  ar,
  onAction,
  busy,
}: {
  connectors: ConnectorStatus[];
  contracts: ContractKind[];
  ar: boolean;
  onAction: (id: string, action: string, body?: Record<string, unknown>) => void;
  busy: string | null;
}) {
  const [connectorId, setConnectorId] = useState(connectors[0]?.id ?? "");
  const connector = connectors.find((c) => c.id === connectorId) ?? null;

  const [kind, setKind] = useState<CanonicalKind>("employee");
  const contract = contracts.find((c) => c.kind === kind);
  const [externalIdPath, setExternalIdPath] = useState("worker.id");
  const [externalSystem, setExternalSystem] = useState("hris");
  const [rules, setRules] = useState<{ field: string; from: string; constant?: string }[]>([]);
  const [sample, setSample] = useState(
    '{\n  "worker": { "id": "EMP-1", "name": "A Person", "title": "Engineer" }\n}',
  );
  const [preview, setPreview] = useState<string | null>(null);
  const [issues, setIssues] = useState<string[]>([]);
  const [localBusy, setLocalBusy] = useState<string | null>(null);

  // Load the connector's stored mapping whenever the selection changes.
  useEffect(() => {
    const mapping = connector?.mapping ?? null;
    if (mapping) {
      setKind(mapping.kind);
      setExternalIdPath(mapping.externalIdPath);
      setExternalSystem(mapping.externalSystem);
      setRules(
        mapping.rules.map((r) => ({
          field: r.field,
          from: r.from,
          constant: r.constant as string | undefined,
        })),
      );
    } else {
      setRules([]);
    }
    setPreview(null);
    setIssues([]);
  }, [connectorId, connector?.mapping]);

  const mapping = useMemo<ConnectorMapping>(
    () => ({
      kind,
      externalIdPath,
      externalSystem,
      sourceOfTruth: connector?.mapping?.sourceOfTruth ?? true,
      rules: rules.map((r) => ({
        field: r.field,
        from: r.from,
        ...(r.constant ? { constant: r.constant } : {}),
      })),
    }),
    [kind, externalIdPath, externalSystem, rules, connector?.mapping?.sourceOfTruth],
  );

  // The record's own identity fields (its canonical id and its external
  // references) are not mappable: they belong to the record, not to the
  // upstream payload, so they never appear in the rule list.
  const mappableFields = (contract?.fields ?? []).filter(
    (f) => !["canonicalId", "externalRefs", "eventId"].includes(f.field),
  );

  const addRule = () => {
    const firstUnused = mappableFields.find((f) => !rules.some((r) => r.field === f.field));
    if (!firstUnused) return;
    setRules((prev) => [...prev, { field: firstUnused.field, from: firstUnused.field }]);
    setPreview(null);
  };

  const updateRule = (
    index: number,
    patch: Partial<{ field: string; from: string; constant: string }>,
  ) => {
    setRules((prev) => prev.map((r, i) => (i === index ? { ...r, ...patch } : r)));
    setPreview(null);
  };

  const removeRule = (index: number) => {
    setRules((prev) => prev.filter((_, i) => i !== index));
    setPreview(null);
  };

  const runPreview = async () => {
    if (!connectorId) return;
    setIssues([]);
    setPreview(null);
    let payload: unknown = null;
    try {
      payload = JSON.parse(sample);
    } catch {
      setIssues([ar ? "العينة غير صالحة: JSON لا يُقرأ." : "The sample is not valid JSON."]);
      return;
    }
    setLocalBusy("preview");
    try {
      // The preview runs on the server, through the same mapper the sync
      // uses — what it shows is what would be admitted.
      const result = await fetchJson<{
        ok: boolean;
        record: unknown;
        issues: { field: string; detail: string }[];
      }>(`/api/v1/admin/connectors/${connectorId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "preview_mapping", mapping, payload }),
      });
      if (result.issues.length > 0) {
        setIssues(result.issues.map((i) => `${i.field}: ${i.detail}`));
      }
      setPreview(JSON.stringify(result.record, null, 2));
    } catch (err) {
      setIssues([err instanceof Error ? err.message : String(err)]);
    } finally {
      setLocalBusy(null);
    }
  };

  const runValidate = async () => {
    if (!connectorId) return;
    setIssues([]);
    setLocalBusy("validate");
    try {
      const result = await fetchJson<{
        ok: boolean;
        issues: { field: string; detail: string }[];
      }>(`/api/v1/admin/connectors/${connectorId}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "validate_mapping", mapping }),
      });
      setIssues(result.ok ? [] : result.issues.map((i) => `${i.field}: ${i.detail}`));
      if (result.ok) setPreview(null);
    } catch (err) {
      setIssues([err instanceof Error ? err.message : String(err)]);
    } finally {
      setLocalBusy(null);
    }
  };

  return (
    <div className="grid gap-3 lg:grid-cols-[340px_1fr]">
      <section className="ast-card p-4">
        <h2 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
          {ar ? "الموصل" : "Connector"}
        </h2>
        <label className="mt-2 block text-[11px]" style={{ color: "var(--text-lo)" }}>
          {ar ? "اختر اتصالاً" : "Choose a connection"}
        </label>
        <select
          value={connectorId}
          onChange={(e) => setConnectorId(e.target.value)}
          className="ast-focus mt-1 h-9 w-full rounded-[10px] px-2 text-[12px]"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        >
          {connectors.map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>

        <h3 className="mt-4 text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
          {ar ? "نوع السجل" : "Record kind"}
        </h3>
        <select
          value={kind}
          onChange={(e) => setKind(e.target.value as CanonicalKind)}
          className="ast-focus mt-2 h-9 w-full rounded-[10px] px-2 text-[12px]"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        >
          {contracts.map((c) => (
            <option key={c.kind} value={c.kind}>
              {c.kind}
            </option>
          ))}
        </select>

        <label className="mt-4 block text-[11px]" style={{ color: "var(--text-lo)" }}>
          {ar ? "مسار المعرّف الخارجي" : "External id path"}
        </label>
        <input
          value={externalIdPath}
          onChange={(e) => setExternalIdPath(e.target.value)}
          className="ast-focus mt-1 h-9 w-full rounded-[10px] px-2 font-mono text-[12px]"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        />

        <label className="mt-3 block text-[11px]" style={{ color: "var(--text-lo)" }}>
          {ar ? "اسم النظام المصدر" : "Source system"}
        </label>
        <input
          value={externalSystem}
          onChange={(e) => setExternalSystem(e.target.value)}
          className="ast-focus mt-1 h-9 w-full rounded-[10px] px-2 font-mono text-[12px]"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        />
      </section>

      <section className="ast-card p-4">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
            {ar ? "قواعد الربط" : "Field rules"}
          </h2>
          <button
            type="button"
            onClick={addRule}
            className="ast-focus inline-flex h-8 items-center gap-1.5 rounded-full px-3 text-[11px] font-medium"
            style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
          >
            <ScrollText className="h-3.5 w-3.5" strokeWidth={1.75} />
            {ar ? "إضافة قاعدة" : "Add rule"}
          </button>
        </div>

        {rules.length === 0 ? (
          <p className="mt-3 text-[12px]" style={{ color: "var(--text-lo)" }}>
            {ar
              ? "لا توجد قواعد بعد. أضف واحدة لكل حقل إلزامي."
              : "No rules yet. Add one for each required field."}
          </p>
        ) : (
          <ul className="mt-3 space-y-2">
            {rules.map((rule, index) => (
              <li
                key={`${rule.field}-${index}`}
                className="grid grid-cols-1 gap-2 sm:grid-cols-[1.1fr_1.4fr_auto]"
                style={{ borderTop: "1px solid var(--border-soft)", paddingTop: "0.5rem" }}
              >
                <select
                  value={rule.field}
                  onChange={(e) => updateRule(index, { field: e.target.value })}
                  aria-label={ar ? "الحقل" : "Field"}
                  className="ast-focus h-9 rounded-[10px] px-2 font-mono text-[12px]"
                  style={{
                    background: "var(--surface-2)",
                    border: "1px solid var(--border)",
                    color: "var(--text-hi)",
                  }}
                >
                  {mappableFields.map((f) => (
                    <option key={f.field} value={f.field}>
                      {f.field}
                    </option>
                  ))}
                </select>
                <input
                  value={rule.from}
                  onChange={(e) => updateRule(index, { from: e.target.value })}
                  placeholder={ar ? "المسار في الحمولة" : "path in payload"}
                  aria-label={ar ? "المسار" : "Path"}
                  className="ast-focus h-9 rounded-[10px] px-2 font-mono text-[12px]"
                  style={{
                    background: "var(--surface-2)",
                    border: "1px solid var(--border)",
                    color: "var(--text-hi)",
                  }}
                />
                <button
                  type="button"
                  onClick={() => removeRule(index)}
                  aria-label={ar ? "حذف القاعدة" : "Remove rule"}
                  className="ast-focus inline-flex h-9 w-9 items-center justify-center rounded-[10px]"
                  style={{ border: "1px solid var(--border)", color: "var(--status-friction)" }}
                >
                  <Trash2 className="h-3.5 w-3.5" strokeWidth={1.75} />
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="mt-4 flex flex-wrap gap-2">
          <ActionButton
            label={ar ? "تحقق" : "Validate"}
            Icon={ShieldCheck}
            busy={localBusy === "validate"}
            disabled={!connectorId}
            onClick={() => void runValidate()}
          />
          <ActionButton
            label={ar ? "احفظ" : "Save"}
            Icon={CheckCircle2}
            busy={busy === `${connectorId}:set_mapping`}
            disabled={!connectorId}
            onClick={() => onAction(connectorId, "set_mapping", { mapping })}
          />
          <ActionButton
            label={ar ? "معاينة" : "Preview"}
            Icon={CircleDot}
            busy={localBusy === "preview"}
            disabled={!connectorId}
            onClick={() => void runPreview()}
          />
        </div>

        <label className="mt-4 block text-[11px]" style={{ color: "var(--text-lo)" }}>
          {ar ? "حمولة نموذجية" : "Sample payload"}
        </label>
        <textarea
          value={sample}
          onChange={(e) => setSample(e.target.value)}
          rows={6}
          className="ast-focus mt-1 w-full rounded-[10px] p-2 font-mono text-[11px]"
          style={{
            background: "var(--surface-2)",
            border: "1px solid var(--border)",
            color: "var(--text-hi)",
          }}
        />

        {issues.length > 0 && (
          <ul className="mt-2 space-y-1 text-[11px]" style={{ color: "var(--status-friction)" }}>
            {issues.map((issue) => (
              <li key={issue}>{issue}</li>
            ))}
          </ul>
        )}
        {preview && (
          <pre
            className="mt-3 overflow-x-auto rounded-[10px] p-3 text-[11px]"
            style={{
              background: "var(--surface-2)",
              border: "1px solid var(--border)",
              color: "var(--text-mid)",
            }}
          >
            {preview}
          </pre>
        )}

        <p className="mt-3 text-[11px]" style={{ color: "var(--text-lo)" }}>
          {ar
            ? "المعاينة تستخدم نفس دالة التحويل التي تستخدمها المزامنة، فما تراه هو ما سيُعتمد."
            : "The preview runs through the same mapper the sync uses, so what you see is what would be admitted."}
        </p>
      </section>
    </div>
  );
}

/* ────────────────────────────────────────────
   The event monitor
   ──────────────────────────────────────────── */

function EventMonitorView({ monitor, ar }: { monitor: EventMonitor | null; ar: boolean }) {
  if (!monitor) {
    return (
      <p className="text-[13px]" style={{ color: "var(--text-mid)" }}>
        {ar ? "لا توجد بيانات." : "No data."}
      </p>
    );
  }
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <Stat
          label={ar ? "مُعتمد" : "admitted"}
          value={String(monitor.admitted.total)}
          hint={`${monitor.admitted.duplicateCollapsed} ${ar ? "مكرر مطوي" : "duplicates collapsed"}`}
        />
        <Stat
          label={ar ? "في صندوق الصادر" : "outbox"}
          value={String(monitor.outbox.total)}
          hint={Object.entries(monitor.outbox.byState)
            .filter(([k]) => k !== "discarded")
            .map(([k, v]) => `${k}:${v}`)
            .join(" · ")}
        />
        <Stat
          label={ar ? "الرسائل الميتة" : "dead letters"}
          value={String(monitor.deadLetters.length)}
          hint={ar ? "مرفوضة بانتظار المراجعة" : "refused, waiting for a human"}
        />
      </div>

      {/*
        The outbox is written through to the durable backend, and the monitor
        says whether that backend actually survives a restart — an operator
        should never have to guess whether a restart loses the messages that
        have not been delivered yet.
      */}
      <p className="text-[11px]" style={{ color: "var(--text-lo)" }}>
        {monitor.outbox.durability.survivesRestart
          ? ar
            ? `صندوق الصادر يُكتب في التخزين الدائم (${monitor.outbox.durability.backend}) — ما لم يُسلَّم يبقى بعد إعادة التشغيل.`
            : `The outbox is written through to the ${monitor.outbox.durability.backend} backend — anything not delivered yet survives a restart.`
          : ar
            ? `صندوق الصادر يُكتب في الذاكرة (${monitor.outbox.durability.backend}) — لا شيء يبقى بعد إعادة التشغيل. اضبط ASTROLABE_PERSISTENCE=prisma ليصبح للصندوق ثبات.`
            : `The outbox is written to the in-process ${monitor.outbox.durability.backend} backend — nothing survives a restart. Set ASTROLABE_PERSISTENCE=prisma to make the outbox durable.`}
      </p>

      <section className="ast-card p-4">
        <h2 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
          {ar ? "الرسائل الميتة" : "Dead letters"}
        </h2>
        {monitor.deadLetters.length === 0 ? (
          <p className="mt-2 text-[12px]" style={{ color: "var(--text-lo)" }}>
            {ar ? "لا توجد رسائل مرفوضة." : "Nothing has been refused."}
          </p>
        ) : (
          <ul className="mt-2 space-y-2">
            {monitor.deadLetters.slice(0, 20).map((d, i) => (
              <li
                key={`${d.eventId}-${i}`}
                className="rounded-[10px] p-3 text-[11px]"
                style={{ background: "var(--surface-2)", border: "1px solid var(--border)" }}
              >
                <div className="flex flex-wrap items-center gap-2">
                  <Badge tone="friction">{d.reason}</Badge>
                  {d.stepKey && (
                    <span className="font-mono" style={{ color: "var(--text-hi)" }}>
                      {d.stepKey}
                    </span>
                  )}
                  {d.employeeId && (
                    <span className="font-mono" style={{ color: "var(--text-lo)" }}>
                      {d.employeeId}
                    </span>
                  )}
                </div>
                <p className="mt-1" style={{ color: "var(--text-mid)" }}>
                  {d.detail}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="ast-card p-4">
        <h2 className="text-[13px] font-semibold" style={{ color: "var(--text-hi)" }}>
          {ar ? "قائمة النشر" : "Outbox"}
        </h2>
        {monitor.outbox.entries.length === 0 ? (
          <p className="mt-2 text-[12px]" style={{ color: "var(--text-lo)" }}>
            {ar
              ? "لا توجد رسائل منشورة بعد. صندوق الصادر يثبت الرسائل التي لم تُسلَّم."
              : "Nothing has been published yet. The outbox holds messages that have not been delivered."}
          </p>
        ) : (
          <ul className="mt-2 space-y-1.5">
            {monitor.outbox.entries.slice(0, 30).map((e) => (
              <li
                key={e.eventId}
                className="flex flex-wrap items-center gap-2 text-[11px]"
                style={{ borderTop: "1px solid var(--border-soft)", paddingTop: "0.4rem" }}
              >
                <Badge
                  tone={
                    e.state === "published"
                      ? "steady"
                      : e.state === "dead_letter"
                        ? "friction"
                        : "watch"
                  }
                >
                  {e.state}
                </Badge>
                <span className="font-mono" style={{ color: "var(--text-hi)" }}>
                  {e.eventType}
                </span>
                <span className="font-mono" style={{ color: "var(--text-lo)" }}>
                  {e.source}
                </span>
                {e.attempts > 0 && (
                  <span style={{ color: "var(--text-lo)" }}>
                    {ar ? "محاولات" : "attempts"}: {e.attempts}
                  </span>
                )}
                {e.lastError && (
                  <span style={{ color: "var(--status-friction)" }}>{e.lastError}</span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="ast-card p-4">
      <p className="text-[10px] uppercase tracking-[0.14em]" style={{ color: "var(--text-lo)" }}>
        {label}
      </p>
      <p className="mt-1 text-[22px] font-semibold tabular" style={{ color: "var(--text-hi)" }}>
        {value}
      </p>
      {hint && (
        <p className="mt-0.5 text-[11px]" style={{ color: "var(--text-lo)" }}>
          {hint}
        </p>
      )}
    </div>
  );
}
