/**
 * ASTROLABE Instrumentation Hook
 * ------------------------------
 * Runs once on server startup (Node runtime only). Validates configuration
 * early so a misconfigured production boot fails fast with a clear message.
 *
 * See: https://nextjs.org/docs/app/api-reference/file-conventions/instrumentation
 */

export async function register(): Promise<void> {
  // Only run on the Node.js server runtime, not in the edge build phase.
  if (process.env.NEXT_RUNTIME !== "nodejs") {
    return;
  }

  const { validateConfig } = await import("./lib/config");
  validateConfig();

  const { logger } = await import("./lib/logger");
  logger.info("ASTROLABE server starting", {
    phase: "instrumentation.register",
  });

  // Durable rehydrate (§9): restore audit chain, connector log, workflow
  // registry (re-applying the published map live) and policy registry from
  // the configured backend. Fail-soft: a database outage at boot is logged
  // at error level and the server still starts on in-memory state, because
  // a demo that cannot boot helps nobody — but the failure is never silent.
  try {
    const { rehydrateDurable } = await import("./lib/persistence/durable");
    await rehydrateDurable();
  } catch (err) {
    logger.error("durable rehydrate failed; starting on in-memory state", {
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // Asynchronous execution worker (§9). Opt-in: with the flag unset nothing
  // runs in the background (tests and CI stay deterministic), and the admin
  // console can still drive a tick on demand. The timer is unref'd, so it
  // never keeps the process alive by itself.
  if (process.env.ASTROLABE_ASYNC_WORKER === "1") {
    const { startExecutionWorker } = await import("./lib/execution/queue");
    startExecutionWorker();
    logger.info("async execution worker started", { phase: "instrumentation.register" });

    // Connector sync scheduler (§9): the reconciliation fallback behind
    // webhook-first connectors. It enqueues through the same idempotent queue,
    // so a tick that fires twice runs a connector once. Unref'd like the
    // worker; nothing runs when the flag is unset.
    const { runSchedulerTick } = await import("./lib/connectors/scheduler");
    const schedulerTimer = setInterval(() => {
      try {
        const tick = runSchedulerTick();
        if (tick.enqueued > 0) {
          logger.info("connector sync scheduled", {
            enqueued: tick.enqueued,
            phase: "connector_scheduler",
          });
        }
      } catch (err) {
        logger.error("connector scheduler tick failed", {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }, 60_000);
    schedulerTimer.unref?.();
    logger.info("connector sync scheduler started", { phase: "instrumentation.register" });

    // Outbound deliveries: the subscription fan-out queues webhook deliveries
    // into the outbox; without a publisher they would sit there forever.
    const { publishSubscriptions } = await import("./lib/integrations/subscriptions");
    const publishTimer = setInterval(() => {
      void publishSubscriptions()
        .then((report) => {
          if (report.published > 0 || report.deadLettered > 0) {
            logger.info("subscription deliveries published", {
              ...report,
              phase: "subscription_publisher",
            });
          }
        })
        .catch((err: unknown) => {
          logger.error("subscription publish tick failed", {
            error: err instanceof Error ? err.message : String(err),
          });
        });
    }, 15_000);
    publishTimer.unref?.();
    logger.info("subscription publisher started", { phase: "instrumentation.register" });

    // Retention tick (PRD §15): delete what has outlived its published
    // window. Opt-in with the worker flag for the same reason as the rest:
    // tests and CI stay deterministic. Unref'd; each tick is logged when it
    // actually removes something (purgeExpired audits its own outcome).
    const { purgeExpired } = await import("./lib/privacy/retention");
    const purgeTimer = setInterval(
      () => {
        try {
          const purged = purgeExpired();
          if (purged.pulseComments > 0 || purged.deliveries > 0) {
            logger.info("retention purge", { ...purged, phase: "retention" });
          }
        } catch (err) {
          logger.error("retention purge failed", {
            error: err instanceof Error ? err.message : String(err),
          });
        }
      },
      6 * 60 * 60 * 1000,
    );
    purgeTimer.unref?.();
    logger.info("retention purge scheduled", { phase: "instrumentation.register" });
  }
}
