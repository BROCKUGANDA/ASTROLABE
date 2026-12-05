# ASTROLABE — Acceptance evidence matrix (directive §14)

Status key: **Working** = real behaviour in this build, with a test or a
clickable surface · **Simulated** = production-shaped seam over synthetic
data, labelled as such in the product · **Not built** = stated plainly;
the architecture doc names the swap point.

| # | Criterion | Status | Evidence |
|---|---|---|---|
| 1 | Both journeys work end to end | Working | Onboarding + mobility packs; Employee/HRBP/Manager/Judge consoles; `tests/engine/*`, `tests/contracts/*`; demo script walks both |
| 2 | Full synthetic dataset processed | Working | 14 employees, all events/requests/policies assessed; `bun run backtest` gates (§22 scorecard) |
| 3 | Unseen scenarios without hard-coded identities | Working | Judge scenario switcher + Admin event seeding + `tests/engine/world.ts` builds arbitrary (incl. contradictory) worlds; replay endpoint takes any `employeeIds`/`asOf` |
| 4 | Policy answers cite or abstain | Working | `policy/retrieval.ts` citation contract + abstention codes; now also enforces effective window + published-only via `ops/policies.ts`; tests in engine/contract suites |
| 5 | Routine requests generate complete auditable handoffs | Working | Intake schemas, payload-hash idempotency, confirm-what-gets-sent preview, owner directory with recorded fall-through; `tests/contracts/requests-escalations.test.ts` |
| 6 | Human ownership/approval boundaries enforced | Working | Escalation without owner+backup rejected (422); workflow & policy four-eyes; AI has no tool/network path to change ownership (README §4) |
| 7 | Consent withdrawal takes effect | Working | Revoking pulse recomputes the band live and names the suppressed family; authority tests cover consent routes |
| 8 | No manager receives prohibited fields | Working | Manager payload type has no sentiment/score field; serialisation guard `assertNotUsedForPerformance`; negative authority tests |
| 9 | Operators administer without code | Working (bounded) | Operations Centre, kill switches, workflow registry (draft→publish with live hot-swap via `swapLiveSteps` in `data/pack.ts`), policy lifecycle, service directory, event dead-letter — all via guarded APIs + Admin console. Durable when `ASTROLABE_PERSISTENCE=prisma`: registries/audit/event log write through to `DurableRecord` and rehydrate on boot, published map re-applied (HANDOVER §2) |
| 10 | Workflow changes versioned and reversible | Working | `ops/workflows.ts`: snapshot hash per version, supersede/rollback states, full history; simulation before approval; rollback hot-swaps the prior version back live (proven in `tests/ops/hotswap.test.ts`) |
| 11 | Failed integrations visible and recoverable | Working (framework) / Simulated (adapters) | Webhook receiver with HMAC-SHA256 + replay window; idempotent admission; `id_conflict` + malformed → dead-letter with reason codes; `admin.events` + Operations Centre surface it; reference HRIS/ITSM adapters are offline and labelled `simulated`. No live Emirates tenant is connected |
| 12 | Existing tests continue to pass | Working | 156 pre-existing tests green + 32 new (`tests/ops/*`, `tests/persistence/*`) = 188 total; plus a two-process Prisma restart proof; `bun run verify` = typecheck + lint + tests + backtest + production build |
| 13 | Demo distinguishes working vs simulated | Working | README §4 "What is real and what is simulated"; this matrix; in-product labels on simulated surfaces |
| 14 | Enterprise handover documentation complete | Working | `docs/enterprise/HANDOVER.md` + `ARCHITECTURE-INTEGRATIONS-SECURITY.md` + this file: admin manual, workflow/policy/service-owner guides, integrations, API, RBAC, data dictionary, runbooks, security, backup/recovery, release, incident response, training, checklist |

## Directive sections implemented in this build

- §3 employee workspace, §4 onboarding, §5 mobility — pre-existing, preserved.
- §6 journey intelligence — pre-existing 42-signal engine, preserved unchanged.
- §7 AI/policy — pre-existing citation/abstention/RTL; **extended**: policy
  lifecycle registry with effective-window enforcement in retrieval (§8C).
- §8A operations dashboard — **new**: `GET /api/v1/admin/ops` + Operations
  Centre card in Admin.
- §8B workflow administration — **new**: registry + lint + simulation +
  four-eyes publish/rollback (`ops/workflows.ts`, guarded routes), plus a
  **visual editor** in Admin (stage-grouped, undo/redo, dependency editing,
  engine lint + pack-wide simulation before draft creation). Form/table-based
  by design so the editor can never desync from the typed `JourneyStep[]`
  the engine reads; it is not a free-form drag canvas.
- §8C policy administration — **new**: lifecycle registry, bilingual-pair
  publish rule, retirement (`ops/policies.ts`).
- §8D service administration — pre-existing directory (primary+backup,
  recorded fall-through); queue health now surfaced in the dashboard.
- §8E platform administration — pre-existing health/audit/replay;
  **extended**: connector registry + health, dead-letter reconciliation,
  sync/dry-run trigger from the admin API.
- §9 architecture — event ingestion seam (idempotent, ordered, DLQ),
  **durable persistence** (`DurableRecord` write-through, boot rehydrate
  re-applies the published map; Postgres = one-line datasource change),
  **connector framework** (registry, health, HMAC-signed webhook receiver,
  replay window, two offline reference adapters). Async execution layer and
  circuit breakers: **not built**, and not claimed.
- §8B visual editor — **built**: stage-grouped editor over the live
  `JourneyStep[]` (undo/redo, dependency multi-select, engine lint +
  pack-wide simulation before draft creation). Not drag-and-drop canvas;
  editing is form/table-based by design so it can never desync from the
  typed map the engine reads.
- §10 identity/security — pre-existing session/RBAC/audit/hardening;
  **federation core built and tested** (`auth/federation.ts`: RS256 verify,
  issuer/audience/expiry, `jti` replay cache, group→role allowlist with
  configured precedence, disabled-when-unconfigured) with
  `POST /api/v1/auth/sso`; the HTTP choreography (ACS/proxy) remains the
  deployment's responsibility, and no enterprise IdP is connected in this
  build.
- §11 design system — pre-existing; new Operations Centre card follows the
  same tokens, RTL, and loading/error/retry states.
- §12 testing — **extended** with `tests/ops/` (dashboard determinism,
  workflow lifecycle incl. cycles, policy window/pairing, event
  dedupe/conflict/DLQ, route-level four-eyes + 401/403 refusals, hot-swap
  publish/rollback, connector framework + webhook signature/replay, SSO
  federation core) and `tests/persistence/` (write-through + simulated
  restart rehydrate, incl. requests and escalations).
- §13 handover — **new**: `docs/enterprise/` pack.

## Known limitations (unchanged from README §6, restated for the pilot)

- `bun run start` needs `SESSION_SECRET`; admin/judge keys must be set on
  any real host or those consoles stay closed.
- Keyword retrieval, not hybrid/vector; no SSE streaming; export is
  JSON + print-ready HTML, not a generated PDF.
- The pack itself still ships as constants; escalations/requests ledger
  persistence follows the same write-through pattern (architecture doc).
