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
| 9 | Operators administer without code | Working (bounded) | Operations workspace with eleven sections: Operations Centre, workflow editor, work queues, versioned service directory, policy administration, Event Centre, analytics, governance, integrations, platform administration, Handover Centre — all via guarded APIs + Admin console. Durable when `ASTROLABE_PERSISTENCE=prisma`: registries/audit/event log/directory write through to `DurableRecord` and rehydrate on boot, published map re-applied (HANDOVER §2) |
| 10 | Workflow changes versioned and reversible | Working | `ops/workflows.ts`: snapshot hash per version, supersede/rollback states, full history; simulation before approval; rollback hot-swaps the prior version back live (proven in `tests/ops/hotswap.test.ts`) |
| 11 | Failed integrations visible and recoverable | Working (framework) / Simulated (adapters) | Webhook receiver with HMAC-SHA256 + replay window; idempotent admission; `id_conflict` + malformed → dead-letter with reason codes; `admin.events` + Operations Centre surface it; reference HRIS/ITSM adapters are offline and labelled `simulated`. No live Emirates tenant is connected |
| 12 | Existing tests continue to pass | Working | 331 tests green (`bun test tests/`), including the pre-existing engine/privacy/contract suites, `tests/ops/*` (dashboard, workflow, policy, event ingestion, execution, federation, directory registry, Event Centre, analytics, **owner availability and cover routing**) and `tests/persistence/*`, plus `tests/requests/lifecycle.test.ts` (the request lifecycle log); also a two-process Prisma restart proof; `bun run verify` = typecheck + lint + tests + backtest + production build |
| 13 | Demo distinguishes working vs simulated | Working | README §4 "What is real and what is simulated"; this matrix; in-product labels on simulated surfaces |
| 14 | Enterprise handover documentation complete | Working | `docs/enterprise/HANDOVER.md` + `ARCHITECTURE-INTEGRATIONS-SECURITY.md` + this file: admin manual, workflow/policy/service-owner guides, integrations, API, RBAC, data dictionary, runbooks, security, backup/recovery, release, incident response, training, checklist |

## Directive sections implemented in this build

- §3 employee workspace, §4 onboarding — pre-existing, preserved.
- §5 mobility — the journey map, signals and employee surfaces are
  pre-existing; **extended** with a mobility case engine
  (`src/lib/mobility/cases.ts`): employee-initiated cases with eligibility
  checks (process facts only), document requirements, originating/receiving
  manager and HRBP tasks with named primary+backup owners, stage-gated
  execution, target dates, four-eyes approval, return-with-reason,
  reassignment history, durable persistence, a scoped API and an HRBP
  workbench, plus the employee surface (a Today next-action card and a
  Requests panel to open a move, attach documents, submit or withdraw,
  respond to a returned case (note + revised target date, self-resubmitting
  when ready), and follow eligibility, owners and approvals). Transitions emit governed
  notifications (quiet hours, leave, preferences, digest, kill switch) to
  the employee and the named owner. The AI never selects a
  candidate, judges suitability or approves a move: HR does, with the actor
  recorded.
- §6 journey intelligence — pre-existing 42-signal engine, preserved unchanged.
- §6 Event Centre — **new**: one searchable stream joining the audit chain, journey event log, request ledger, escalation store, execution queue and connector dead-letter, with per-row provenance/integrity, correlation and causation links, permission-aware detail (secrets redacted) and a deterministic, side-effect-free replay preview (`src/lib/ops/event-centre.ts`, `GET/POST /api/v1/admin/event-centre`).
- §7 AI/policy — pre-existing citation/abstention/RTL; **extended**: policy
  lifecycle registry with effective-window enforcement in retrieval (§8C).
- §8A operations dashboard — **new**: `GET /api/v1/admin/ops` + Operations
  Centre card in Admin.
- §8 analytics workspace — **new**: `GET /api/v1/admin/analytics` + the
  Analytics section: journey completion, first-time request completeness,
  SLA attainment, reassignment frequency, escalation volume, dependency
  pressure, assistant grounding/abstention, service workload;
  journey/department/as-of filters; k≥5 suppression; an explicit
  not-measured list for metrics the data cannot support (no invented trends).
  **Extended**: acknowledgement time and resolution time moved out of the
  not-measured list and are now MEASURED from the request lifecycle log, in
  chargeable working hours on the employee's own calendar, each reported with
  its sample size and slowest case; a "never acknowledged" count names the
  requests that were submitted and picked up by nobody.
- §8B workflow administration — **new**: registry + lint + simulation +
  four-eyes publish/rollback (`ops/workflows.ts`, guarded routes), plus a
  **visual editor** in Admin (stage-grouped, undo/redo, dependency editing,
  engine lint + pack-wide simulation before draft creation). Form/table-based
  by design so the editor can never desync from the typed `JourneyStep[]`
  the engine reads; it is not a free-form drag canvas.
- §8C policy administration — **new**: lifecycle registry, bilingual-pair
  publish rule, retirement (`ops/policies.ts`).
- §8D service administration — pre-existing directory (primary+backup,
  recorded fall-through); queue health now surfaced in the dashboard. The
  directory is now a **versioned registry** (draft → second-human approval →
  publish → rollback) with an in-product editor, validated server-side and
  durable through the same journal. **Extended**: owner availability is
  versioned configuration (absence windows with a reason), while a window is
  open the named backup covers the queue and the resolution path records
  `availability_cover:<primary>→<backup>(<reason>)`; the intake response
  names both humans, and the Operations Overview lists requests whose owner
  is away. If nobody can cover, the primary still receives the work.
- §8E platform administration — pre-existing health/audit/replay;
  **extended**: connector registry + health, dead-letter reconciliation,
  sync/dry-run trigger from the admin API, the execution queue, and a
  platform snapshot (`GET /api/v1/admin/platform`: release identity,
  environment separation, persistence mode, worker state, database backup
  status, configured-secret booleans, audit integrity, RBAC matrix).
- §9 architecture — event ingestion seam (idempotent, ordered, DLQ),
  **durable persistence** (`DurableRecord` write-through, boot rehydrate
  re-applies the published map; Postgres = one-line datasource change),
  **connector framework** (registry, health, HMAC-signed webhook receiver,
  replay window, two offline reference adapters), and a **reliable
  execution layer** (`src/lib/execution/queue.ts`: idempotent enqueue,
  exponential backoff with deterministic jitter, dead-letter with audited
  operator retry/discard, per-target circuit breakers, opt-in worker,
  durable over the same journal; `tests/ops/execution.test.ts`). A
  distributed broker is **not built**, and not claimed.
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
  build. **MFA is delegated to the enterprise IdP and enforced for
  privileged SSO assertions** (`amr`/`acr`; a single-factor assertion mapping
  to admin/judge is refused); privileged sessions additionally rely on the
  separate revocable admin/judge keys and the fresh-reauth window.
  **Route authority extended**: the employee-facing reads (`/ask`,
  `/employees`, `/notifications`, `/search`, `/policies/*`), judge-mode
  scenarios, the assessment route and the return-question route now call
  `guard()` against the permission matrix and apply row-level scope from the
  signed session; request transitions are ownership-scoped and audited.
  `tests/contracts/route-authority.test.ts` pins the 401/403 boundaries.
- §11 design system — pre-existing; new Operations Centre card follows the
  same tokens, RTL, and loading/error/retry states.
- §12 testing — **extended** with `tests/ui/responsive-rtl.test.ts` (static
  contract for the phone/tablet shell, safe areas, mobile input zoom, RTL
  direction, reduced motion and pointer-gated hover — guards the §11
  responsive layer against silent removal), `tests/ops/` (dashboard determinism,
  workflow lifecycle incl. cycles, policy window/pairing, event
  dedupe/conflict/DLQ, route-level four-eyes + 401/403 refusals, hot-swap
  publish/rollback, connector framework + webhook signature/replay, SSO
  federation core) and `tests/persistence/` (write-through + simulated
  restart rehydrate, incl. requests and escalations).
- §13 handover — **new**: `docs/enterprise/` pack, plus the in-product
  **Handover Centre** (ownership roster, training path, documentation index,
  live readiness checks against the real endpoints, and the nine-item
  acceptance checklist with browser-local sign-off).

## Latest verification run — 2026-12-07

Run against the working tree, not a claim carried forward from an earlier build:

| Gate | Command | Result |
|---|---|---|
| Type check | `bun run typecheck` | exit 0 |
| Lint | `bun run lint` | exit 0 |
| Unit / integration | `bun test tests/` | 331 pass, 0 fail (2032 assertions, 33 files) |
| Backtest | `bun run backtest` | SCORECARD: PASS (replay determinism identical across 3 processes, 20/20 claims cited, 11/11 must-abstain abstained, 0 non-escalating scenarios escalated, p95 1.8ms) |
| Production build | `bun run build` | exit 0, standalone bundle assembled |
| Bundle secret scan | `bash scripts/ci-bundle-scan.sh` | clean |
| Production smoke | `bash scripts/ci-smoke.sh` | PASS (readyz all ok, shell rendered, bot gate 403, same-origin accepted / cross-origin 403, session band served, manager cohort + cross-employee SAR + HRBP queue all 403) |

## Known limitations (unchanged from README §6, restated for the pilot)

- `bun run start` needs `SESSION_SECRET`; admin/judge keys must be set on
  any real host or those consoles stay closed.
- Keyword retrieval, not hybrid/vector; no SSE streaming; export is
  JSON + print-ready HTML, not a generated PDF.
- The pack itself still ships as constants; escalations/requests ledger
  persistence follows the same write-through pattern (architecture doc).
