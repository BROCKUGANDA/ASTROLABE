"use client";

/**
 * Integrations (flagship directive §5/§10) — connector health and controls,
 * the execution queue, circuit breakers and the webhook contract, read from
 * the guarded admin endpoints. Reference connectors are labelled `simulated`
 * because no live Emirates tenant is connected in this build.
 */

import { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Database,
  Loader2,
  Plug,
  RefreshCw,
  Send,
  ShieldCheck,
  Zap,
} from "lucide-react";
import { useAppStore } from "@/lib/store/app-store";
import type { ConnectorStatus } from "@/lib/connectors/framework";
import type { ExecutionSnapshot } from "@/lib/execution/queue";
import type { PlatformSnapshot } from "@/lib/ops/platform";

interface ApiEnvelope<T> {
  ok: boolean;
  data: T | null;
  error: { code: string; message: string; hint?: string } | null;
}

interface SyncResult {
  connectorId: string;
  dryRun: boolean;
  skippedReason?: string;
  report?: { accepted: unknown[]; duplicates: number; quarantined: unknown[] };
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: "same-origin", ...init });
  const body = (await res.json()) as ApiEnvelope<T>;
  if (!res.ok || !body.ok || body.data === null) {
    throw new Error(body.error?.message ?? `Request failed (${res.status})`);
  }
  return body.data;
}

export function IntegrationsPanel() {
  const locale = useAppStore((s) => s.locale);
  const ar = locale === "ar";
  const [connectors, setConnectors] = useState<ConnectorStatus[]>([]);
  const [execution, setExecution] = useState<ExecutionSnapshot | null>(null);
  const [platform, setPlatform] = useState<PlatformSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [conn, exec, plat] = await Promise.all([
        fetchJson<{ connectors: ConnectorStatus[] }>("/api/v1/admin/connectors"),
        fetchJson<ExecutionSnapshot>("/api/v1/admin/execution"),
        fetchJson<PlatformSnapshot>("/api/v1/admin/platform"),
      ]);
      setConnectors(conn.connectors);
      setExecution(exec);
      setPlatform(plat);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const sync = useCallback(
    async (id: string, dryRun: boolean) => {
      setBusy(`${id}:${dryRun ? "dry" : "run"}`);
      setActionError(null);
      setLastResult(null);
      try {
        const result = await fetchJson<SyncResult>("/api/v1/admin/connectors", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ id, dryRun }),
        });
        setLastResult(
          result.skippedReason
            ? `${id}: ${result.skippedReason}`
            : `${id}: ${dryRun ? "dry run" : "sync"} · admitted ${result.report?.accepted.length ?? 0} · duplicates ${result.report?.duplicates ?? 0} · quarantined ${result.report?.quarantined.length ?? 0}`,
        );
        await load();
      } catch (err) {
        setActionError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusy(null);
      }
    },
    [load],
  );

  const tick = useCallback(async () => {
    setBusy("tick");
    setActionError(null);
    try {
      await fetchJson("/api/v1/admin/execution", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ action: "run_due" }),
      });
      await load();
    } catch (err) {
      setActionError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  }, [load]);

  const card = { background: "var(--surface-1)", border: "1px solid var(--border)" } as const;

  return (
    <div className="space-y-4">
      <header className="flex items-start justify-between gap-3 flex-wrap">
        <div>
          <h1
            className="flex items-center gap-2 text-[22px] font-semibold tracking-tight"
            style={{ color: "var(--text-hi)" }}
          >
            <Plug className="h-5 w-5" strokeWidth={1.75} style={{ color: "var(--brand-400)" }} />
            {ar ? "التكامل" : "Integrations"}
          </h1>
          <p className="mt-1 max-w-[76ch] text-[12px]" style={{ color: "var(--text-mid)" }}>
            {ar
              ? "صحة الموصلات، قائمة التنفيذ، قواطع الدائرة، وعقد الـ webhook. الموصلات المرجعية محاكاة صريحة ولا تتصل بأنظمة الإمارات الحية."
              : "Connector health, the execution queue, circuit breakers and the webhook contract. Reference connectors are explicitly simulated and connect to no live Emirates system."}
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

      {(actionError || lastResult) && (
        <div
          role={actionError ? "alert" : "status"}
          className="flex items-start gap-2 rounded-[10px] p-3 text-[11px]"
          style={{
            background: "var(--surface-1)",
            border: `1px solid ${actionError ? "var(--status-friction)" : "var(--border)"}`,
            color: "var(--text-mid)",
          }}
        >
          {actionError ? (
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
          <span>{actionError ?? lastResult}</span>
        </div>
      )}

      {loading && (
        <div role="status" aria-label={ar ? "جارٍ التحميل" : "Loading"} className="space-y-2">
          {[0, 1, 2].map((i) => (
            <div
              key={i}
              className="h-20 animate-pulse rounded-[12px]"
              style={{ background: "var(--surface-1)" }}
            />
          ))}
        </div>
      )}

      {!loading && error && (
        <div
          className="flex items-center gap-2 rounded-[10px] p-3 text-[12px]"
          style={{ background: "var(--surface-1)", border: "1px solid var(--status-friction)" }}
        >
          <AlertTriangle
            className="h-4 w-4"
            strokeWidth={1.75}
            style={{ color: "var(--status-friction)" }}
          />
          <span className="flex-1">{error}</span>
          <button
            type="button"
            onClick={() => void load()}
            className="ast-focus h-8 rounded-full px-3 text-[11px] font-semibold"
            style={{ border: "1px solid var(--border)" }}
          >
            {ar ? "إعادة" : "Retry"}
          </button>
        </div>
      )}

      {!loading && !error && (
        <>
          <section className="rounded-[14px] p-4" style={card}>
            <h2
              className="flex items-center gap-2 text-[13px] font-semibold"
              style={{ color: "var(--text-hi)" }}
            >
              <Plug
                className="h-3.5 w-3.5"
                strokeWidth={1.75}
                style={{ color: "var(--brand-400)" }}
              />
              {ar ? "الموصلات" : "Connectors"}
              <span className="text-[11px] font-normal" style={{ color: "var(--text-lo)" }}>
                {ar
                  ? "مزامنة حقيقية عبر واجهة الإدخال العازلة"
                  : "real sync through the idempotent ingestion seam"}
              </span>
            </h2>
            {connectors.length === 0 ? (
              <p className="mt-2 text-[11px]" style={{ color: "var(--text-mid)" }}>
                {ar ? "لا موصلات مسجلة." : "No connectors registered."}
              </p>
            ) : (
              <ul className="mt-2 space-y-1.5">
                {connectors.map((c) => (
                  <li
                    key={c.id}
                    className="flex flex-wrap items-center gap-2 rounded-md p-2 text-[11px]"
                    style={{ background: "var(--surface-0)" }}
                  >
                    <span className="font-mono" style={{ color: "var(--brand-400)" }}>
                      {c.id}
                    </span>
                    <span style={{ color: "var(--text-hi)" }}>{c.name}</span>
                    <span
                      className="rounded-full px-1.5 py-0.5 text-[9px]"
                      style={{
                        color:
                          c.mode === "simulated" ? "var(--accent-500)" : "var(--status-steady)",
                        border: "1px solid var(--border)",
                      }}
                    >
                      {c.mode}
                    </span>
                    <span
                      style={{ color: c.lastError ? "var(--status-friction)" : "var(--text-lo)" }}
                    >
                      {c.lastError
                        ? c.lastError
                        : c.lastSyncAt
                          ? `${ar ? "آخر مزامنة" : "last sync"} ${new Date(c.lastSyncAt).toLocaleTimeString()}`
                          : ar
                            ? "لم تتم المزامنة"
                            : "never synced"}
                    </span>
                    {c.deadLettered > 0 && (
                      <span style={{ color: "var(--status-watch)" }}>{c.deadLettered} DLQ</span>
                    )}
                    <span className="ms-auto flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => void sync(c.id, true)}
                        disabled={busy !== null || !c.enabled}
                        className="ast-focus h-7 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                        style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
                      >
                        {busy === `${c.id}:dry` ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : ar ? (
                          "فحص جاف"
                        ) : (
                          "Dry run"
                        )}
                      </button>
                      <button
                        type="button"
                        onClick={() => void sync(c.id, false)}
                        disabled={busy !== null || !c.enabled}
                        className="ast-focus h-7 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                        style={{ background: "var(--brand-500)", color: "var(--surface-0)" }}
                      >
                        {busy === `${c.id}:run` ? (
                          <Loader2 className="h-3 w-3 animate-spin" />
                        ) : ar ? (
                          "مزامنة"
                        ) : (
                          "Sync now"
                        )}
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <div className="grid gap-4 lg:grid-cols-2">
            <section className="rounded-[14px] p-4" style={card}>
              <div className="flex items-center justify-between gap-2">
                <h2
                  className="flex items-center gap-2 text-[13px] font-semibold"
                  style={{ color: "var(--text-hi)" }}
                >
                  <Zap
                    className="h-3.5 w-3.5"
                    strokeWidth={1.75}
                    style={{ color: "var(--brand-400)" }}
                  />
                  {ar ? "قائمة التنفيذ" : "Execution queue"}
                </h2>
                <button
                  type="button"
                  onClick={() => void tick()}
                  disabled={busy !== null}
                  className="ast-focus inline-flex h-7 items-center gap-1 rounded-full px-2.5 text-[10px] font-semibold disabled:opacity-50"
                  style={{ border: "1px solid var(--border)", color: "var(--text-mid)" }}
                >
                  {busy === "tick" ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3 w-3" strokeWidth={1.75} />
                  )}
                  {ar ? "دورة عامل" : "Worker tick"}
                </button>
              </div>
              {execution ? (
                <div className="mt-2 space-y-1 text-[11px]" style={{ color: "var(--text-mid)" }}>
                  <div className="flex flex-wrap gap-x-3">
                    <span>
                      {execution.queue.total} {ar ? "إجمالاً" : "total"}
                    </span>
                    <span>
                      {execution.queue.byStatus.queued} {ar ? "في الانتظار" : "queued"}
                    </span>
                    <span>
                      {execution.queue.byStatus.retrying} {ar ? "إعادة" : "retrying"}
                    </span>
                    <span
                      style={{
                        color: execution.deadLetter.length ? "var(--status-watch)" : undefined,
                      }}
                    >
                      {execution.deadLetter.length} {ar ? "ميتة" : "dead"}
                    </span>
                    <span>
                      {ar ? "العامل" : "worker"}{" "}
                      {execution.worker.running ? (ar ? "يعمل" : "on") : ar ? "متوقف" : "off"}
                    </span>
                  </div>
                  {execution.breakers.length > 0 && (
                    <ul className="mt-1 space-y-0.5">
                      {execution.breakers.map((b) => (
                        <li key={b.target} className="flex justify-between gap-2">
                          <span className="font-mono">{b.target}</span>
                          <span
                            style={{
                              color:
                                b.state === "open"
                                  ? "var(--status-friction)"
                                  : b.state === "half_open"
                                    ? "var(--status-watch)"
                                    : "var(--text-lo)",
                            }}
                          >
                            {b.state} · {b.consecutiveFailures} {ar ? "فشل" : "failures"}
                          </span>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              ) : (
                <p className="mt-2 text-[11px]" style={{ color: "var(--text-mid)" }}>
                  —
                </p>
              )}
            </section>

            <section className="rounded-[14px] p-4" style={card}>
              <h2
                className="flex items-center gap-2 text-[13px] font-semibold"
                style={{ color: "var(--text-hi)" }}
              >
                <ShieldCheck
                  className="h-3.5 w-3.5"
                  strokeWidth={1.75}
                  style={{ color: "var(--status-steady)" }}
                />
                {ar ? "عقد الـ webhook" : "Webhook contract"}
              </h2>
              <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-[11px]">
                <dt style={{ color: "var(--text-lo)" }}>{ar ? "المسار" : "Endpoint"}</dt>
                <dd className="font-mono" style={{ color: "var(--text-hi)" }}>
                  POST /api/v1/integrations/&lt;connector&gt;/webhook
                </dd>
                <dt style={{ color: "var(--text-lo)" }}>{ar ? "التوقيع" : "Signature"}</dt>
                <dd className="font-mono" style={{ color: "var(--text-hi)" }}>
                  x-astrolabe-signature: sha256=&lt;hmac&gt;
                </dd>
                <dt style={{ color: "var(--text-lo)" }}>{ar ? "الطابع الزمني" : "Timestamp"}</dt>
                <dd style={{ color: "var(--text-mid)" }}>
                  {ar
                    ? "ثوانٍ يونكس، نافذة ±5 دقائق، يُرفض التكرار"
                    : "unix seconds, ±5 minute window, replays refused"}
                </dd>
                <dt style={{ color: "var(--text-lo)" }}>
                  {ar ? "السر المهيأ" : "Secret configured"}
                </dt>
                <dd
                  style={{
                    color: platform?.secretsConfigured.webhookSecret
                      ? "var(--status-steady)"
                      : "var(--status-watch)",
                  }}
                >
                  {platform?.secretsConfigured.webhookSecret
                    ? ar
                      ? "نعم"
                      : "yes"
                    : ar
                      ? "لا — الـ webhook مرفوض"
                      : "no — webhook refused (401)"}
                </dd>
                <dt style={{ color: "var(--text-lo)" }}>{ar ? "السلوك" : "Behaviour"}</dt>
                <dd style={{ color: "var(--text-mid)" }}>
                  {ar
                    ? "مكرر → يُدمج؛ تعارض المعرّف → قائمة ميتة؛ مشوّه → حجر صحي مع رمز سبب."
                    : "Duplicate → collapsed; id conflict → dead-letter; malformed → quarantined with a reason code."}
                </dd>
              </dl>
            </section>
          </div>

          <div className="flex items-start gap-2 text-[10px]" style={{ color: "var(--text-lo)" }}>
            <Database className="mt-0.5 h-3 w-3 shrink-0" strokeWidth={1.75} />
            {ar
              ? `التخزين: ${platform?.environment.persistence ?? "memory"} · العامل: ${platform?.environment.asyncWorker ? "يعمل" : "متوقف"} · كل الأوامر تُسجَّل في سلسلة التدقيق.`
              : `Persistence: ${platform?.environment.persistence ?? "memory"} · worker: ${platform?.environment.asyncWorker ? "on" : "off"} · every command is recorded in the audit chain.`}
          </div>
        </>
      )}
    </div>
  );
}
