# ASTROLABE — Emirates Enterprise Handover Pack

Operational handover for an authorised Emirates administrator. Everything
here describes the build as shipped: working behaviour is distinguished
from simulation in `ACCEPTANCE.md`, and nothing in this pack claims a live
integration that does not exist.

| Document | Contents |
|---|---|
| `HANDOVER.md` (this file) | Administrator manual, workflow guide, policy guide, service-owner manual, training, acceptance checklist |
| `ARCHITECTURE-INTEGRATIONS-SECURITY.md` | Architecture, integration contracts, API reference, RBAC matrix, data dictionary, identity design, backup/recovery, incident response, release management |
| `ACCEPTANCE.md` | Directive §14 criterion-by-criterion evidence matrix |

## 1. Administrator manual

### Consoles and who may open them

| Console | Role (server-enforced) | Purpose |
|---|---|---|
| Employee (Today / Journey / Ask / Requests / My profile / Privacy / Help) | `employee` | The journey workspace: timeline, next action, owner, deadlines, cited policy answers, requests, consent, personal-data transparency |
| HRBP | `hrbp` | Ranked early-warning queue with evidence, stall heatmap, escalation packets |
| Manager | `manager` | Only steps the manager owns; the response type has no sentiment/score field by schema |
| Service owner | `service_owner` | Queue inbox for HR/IT/Learning/Facilities/Mobility/Payroll/Immigration |
| Judge | `judge` key | Scenario switcher, as-of clock, engine trace, degraded-mode simulator (L0–L4) |
| Admin / Operations workspace | `admin` | Eleven sections: Overview, Journey management, Work queues, Service directory, Policy administration, Event Centre, Analytics, Governance, Integrations, Platform administration and Handover Centre. Each is described below. |

Production note: with `ASTROLABE_ADMIN_TOKEN` / `ASTROLABE_JUDGE_KEY` unset
on a production host, the admin and judge consoles are **closed**, not open.
Set both keys (generated, held outside the repo) to operate them.

### The door (how a session is opened)

The console opens on a sign-in screen, not on data. What it offers is
decided by the server (`GET /api/v1/auth/entry`), not by the browser:

| Deployment state | What the door offers |
|---|---|
| Enterprise SSO configured (`ASTROLABE_SSO_START_URL`, `ASTROLABE_SSO_CERT_PEM`) | "Continue with single sign-on" |
| Demo mode on (`ASTROLABE_DEMO_MODE=on`, the default outside production) | The synthetic personas and the demo consoles, clearly labelled "Demo environment · synthetic data" |
| Demo mode off | SSO only; the synthetic sign-in endpoint refuses with 403 |

- The demo consoles (Operations, Judge) are a second switch:
  `ASTROLABE_DEMO_ADMIN=on` — on by default outside production, **off by
  default in production**, because the operations console can edit the
  service directory and publish workflow versions.
- A demo console session is minted **server-side** (`POST
  /api/v1/auth/console`). The browser holds no token for it: a secret in a
  bundle is not a secret.
- Signing out is explicit and audited: "sign out on this device" ends the
  cookie only; "sign out everywhere" revokes every session the identity
  holds, in every browser (`POST /api/v1/auth/session`).
- The active session is server state. The browser keeps the view, the role
  and the language between visits; it does not keep the fact that someone
  was signed in.

### Operations workspace map

The admin console is one workspace with a section rail (`src/lib/ops/sections.ts`),
not one long page. Everything below is reachable without a developer.

| Section | What it is for | Backing surface |
|---|---|---|
| Overview | Volumes, SLA breaches, pending acknowledgements, queue health, bottlenecks, escalation and execution state | `GET /api/v1/admin/ops`, `…/execution`, `…/platform` |
| Journey management | Edit the live map, lint and simulate it, create a draft, four-eyes approve, publish or roll back | `src/lib/ops/workflows.ts`, `GET/POST /api/v1/admin/workflows*` |
| Work queues | Open requests with SLA pressure, acknowledge/start/resolve, dead-lettered jobs (retry/discard), quarantined deliveries | `GET /api/v1/admin/ops`, `…/execution`, `…/events`, `POST /api/v1/requests/[id]/transition` |
| Service directory | Versioned routing configuration: group owners, location queues, standing step owners, duty contact, HRBP rotation | `src/lib/requests/directory.ts`, `GET/POST /api/v1/admin/directory` |
| Policy administration | Corpus inspection, effective-window status, pair coverage, draft/version, review, approval, publication, retirement, retrieval test | `src/lib/ops/policies.ts`, `GET/POST /api/v1/admin/policies*` |
| Event Centre | One searchable stream over audit, journey, requests, escalations, execution and dead-letter; integrity per row; read-only replay preview | `src/lib/ops/event-centre.ts`, `GET/POST /api/v1/admin/event-centre` |
| Analytics | Journey completion, SLA attainment, first-time completeness, reassignment, assistant grounding/abstention, dependency pressure, service workload, k≥5 suppression, explicit not-measured list | `src/lib/ops/analytics.ts`, `GET /api/v1/admin/analytics` |
| Governance | Audit chain (with tamper drill), feature flags / kill switches, production-readiness checklist | `src/lib/privacy/audit.ts`, `GET /api/v1/admin/checklist` |
| Integrations | Connector health, dry run / sync, execution queue and worker tick, circuit breakers, webhook contract | `src/lib/connectors/framework.ts`, `src/lib/execution/queue.ts` |
| Integration Control Centre (header switch: **Ops / Integrations**) | Connector catalogue with lifecycle controls, capability matrix, the canonical field-ownership registry, the field-mapping editor, and the event monitor (outbox, admitted, dead letters) | `src/components/astrolabe/integration-control-centre.tsx`, `src/lib/integrations/*`, `GET /api/v1/admin/connectors*` |
| Platform administration | Ingestion report, quarantine table, corpus version, deterministic replay, health endpoints | pack data, `POST /api/v1/admin/replay`, `/api/healthz`, `/api/readyz` |
| Handover Centre | Ownership roster, training path, documentation index, live readiness checks, acceptance checklist | browser-local sign-off + the live endpoints above |

### Daily operations routine

1. Open **Operations workspace → Overview**: check SLA-breached requests
   and breached acknowledgement deadlines first (both render in alert tone).
2. Open **HRBP queue**: work blocked/friction journeys by evidence, not by
   the person. Every queue entry names its signals and the human who owns
   the next step.
3. Open **Service owner inbox** per queue: acknowledge within SLA; a request
   returned for information carries a structured question, never a free-text
   bounce.
4. Review **connector dead-letter** (`GET /api/v1/admin/events`, or the
   Operations Centre card): duplicates collapsed is normal; `id_conflict`
   rows need a human decision — the first delivery stands until reconciled.
   To re-pull an upstream system, `POST /api/v1/admin/connectors` with
   `{"id":"hris-primary","dryRun":true}` first, then without `dryRun`.
5. Verify the **audit chain** panel: any tampering breaks the chain from
   that row and the console says so.

### Connector and webhook operations
- Webhooks arrive at `POST /api/v1/integrations/<connector>/webhook` with
  `x-astrolabe-signature: sha256=<hmac of "<timestamp>.<raw body>">` and
  `x-astrolabe-timestamp` (unix seconds, ±5 min). Configure the shared
  secret as `ASTROLABE_WEBHOOK_SECRET` or per-connector
  `ASTROLABE_WEBHOOK_SECRET_<ID>`. Unset ⇒ the webhook is refused (401),
  never open. Payload: one JourneyEvent or an array; ids may be omitted
  (derived deterministically) so redelivery collapses in ingestion.
- Reference connectors (`hris-primary`, `itsm-primary`) run offline against
  the synthetic pack and are labelled `simulated`. A real HRIS/ITSM client
  implements the same `SyncConnector.fetchEvents()` contract — the webhook
  path, idempotent admission, dead-lettering and health reporting are
  unchanged.
- **Execution queue** (`GET /api/v1/admin/execution`): slow/fallible work is
  queued rather than run in the request. The snapshot shows queue depth,
  dead-lettered jobs and per-target circuit-breaker state. Operator actions
  (`POST`, same URL): `{"action":"enqueue_sync","connectorId":"hris-primary"}`
  (add `"dryRun":true` to validate), `{"action":"run_due"}` to drain one
  tick, `{"action":"retry","jobId":"JOB-…"}` after the upstream is fixed, and
  `{"action":"discard","jobId":"JOB-…","reason":"…"}` to close a job with an
  audited reason. Retrying resets that target's circuit; discarding never
  deletes the history. With `ASTROLABE_ASYNC_WORKER=1` the server ticks every
  five seconds; otherwise ticking is manual. Jobs survive a restart (the
  durable journal), and a job interrupted mid-run is re-delivered.

### Integration Control Centre (directive §4, §6, §7)

Open it from the header switch in the admin console: **Ops** ⇄
**Integrations**. It is a separate workspace from the Operations one on
purpose — the Operations workspace is about journeys in flight, the Control
Centre is about the wires that feed them.

| Surface | What it is | Backing surface |
|---|---|---|
| Connections | Every registered connector: mode (`simulated`/`live`), lifecycle state, auth scheme, the *name* of the environment variable that holds its secret (never the value), sync mode, cursor, watermark, freshness, last error with its classification, and the capabilities it offers. Actions: sync, dry run, test connection, suspend, resume, revoke — each one audited | `GET /api/v1/admin/connectors`, `POST /api/v1/admin/connectors/[id]` |
| Capabilities | What the platform can do and which connection offers it; a capability nobody offers is an integration gap, made visible | `GET /api/v1/admin/connectors` → `capabilities` |
| Data contracts | The canonical field registry: for every canonical kind, each field's owner, precedence, classification, sync direction, permitted purposes and freshness | `GET /api/v1/admin/connectors/contracts` |
| Field mapping | The mapping editor: pick a connector and a canonical kind, place each upstream path onto a contract field, validate the mapping, preview a sample payload through the real mapper, then save it | `POST /api/v1/admin/connectors/[id]` → `validate_mapping` / `preview_mapping` / `set_mapping` |
| Event monitor | What the pipeline has admitted, what the outbox is holding, every dead letter with its reason, and which durable backend the outbox is written through to | `GET /api/v1/admin/connectors/events` |
| Claim a case (HRBP) | Claim a queue case: written to the audit chain, and the employee is told through the real notification store. The response reports what happened — `delivered`, `suppressed` or `kill_switch` — and which parts are durable (the audit row) versus per-session (the badge on the card) | `POST /api/v1/hrbp/queue/claim` (`X-Purpose: early_warning`) |
| Tell the employee about a request | Returning a request with a question, or resolving it, puts a real notification into the employee's inbox through the delivery policy, and the response carries the outcome so the console can state a fact instead of assuming one | `POST /api/v1/requests/[id]/transition` |

Rules the surface enforces, so an operator does not have to remember them:

- **An external id never becomes an internal id.** A canonical record
  carries `externalRefs`; the canonical id is ASTROLABE's own and is stable
  even when the source system renumbers its people.
- **Field ownership is a lookup, not a debate.** When two systems disagree,
  the owner of the field wins — not the newer arrival. ASTROLABE's own
  derived state is never overwritten by anybody.
- **A mapping that names a field outside the contract is refused**, and so
  is a mapping that leaves a required field unplaced.
- **Suspend is reversible; revoke is not.** A revoked connector is never
  revived in place: reconnecting means registering a new version of it.
- **A connector with a secret reference but no secret is disabled**, never
  open.

### Kill switches and degraded modes
Admin → Feature flags / kill switches. Judge → degraded simulator rehearses
L1 (model unavailable → verbatim quotes), L2 (retrieval unavailable →
curated answers + handoffs), L3 (downstream degraded → queued, not lost),
L4 (read-only from cache). Nothing cached or extractive is ever presented
as a live AI answer.

## 2. Workflow configuration guide (§8B — `src/lib/ops/workflows.ts`)

Lifecycle: `draft → in_review → approved → published`, with `rejected`,
`superseded` (a later publish replaced it) and `rolled_back`.

1. **Create a draft** (`POST /api/v1/admin/workflows`): authoring starts
   from the current pack map unless steps are supplied. The author is the
   signed admin session — never a body field.
2. **Simulate** (`POST /api/v1/admin/workflows/simulate`): runs the
   deterministic engine over all 14 synthetic employees against the
   candidate map. A cyclic map reports failure with the cycle; nothing is
   published by simulating.
3. **Submit** (`POST /api/v1/admin/workflows/[id]` `{action:"submit"}`):
   the map must pass the engine's own lint — duplicate keys, unknown
   dependencies, missing targets/actors, unresolved policy refs, cycles.
4. **Approve** (`{action:"approve"}`): a **different human** than the author
   (four-eyes, enforced server-side). Reject requires a reason.
5. **Publish** (`{action:"publish"}`): the previously published version
   becomes `superseded`, stays in the registry immutable, and the new
   version **hot-swaps the live map** — `swapLiveSteps` replaces the
   contents of the pack's `steps` array in place, so the next assessment
   in this process runs the published map. The Operations Centre reports
   the live version (`generatedFrom.publishedWorkflowId`).
6. **Rollback** (`{action:"rollback"}` on a prior version): re-publishes
   that known-good artefact and hot-swaps it back live; the version it
   replaces becomes `rolled_back`.

With `ASTROLABE_PERSISTENCE=prisma` the registry (and audit chain, event
log, policy registry, request ledger and escalation store) is durable —
writes go through to the `DurableRecord` table and the published version is
re-applied to the live map on boot. The **connector outbox and its replay
guard** are durable on the same seam (`event_outbox`): an event that had not
been delivered when the process stopped is still pending after the restart,
a failure keeps its attempts and its retry time, a dead letter stays
dead-lettered, and an irreversible effect that was already claimed cannot be
claimed again — so a deployment rebuilt from its log cannot double-apply
anything. With persistence unset (default) the
registries are in-memory and a restart reverts to the pack map. Postgres is
the same schema with a one-line datasource change (architecture doc).

The **visual editor** lives in Admin → Workflow editor. It loads the live
map from `GET /api/v1/admin/workflows/map`, lets you change target hours,
owner group, actor and dependencies per step (with undo/redo), and renders
the map grouped by stage. "Simulate" runs the engine over the whole pack
against your edits; "Create draft" persists them as a draft for the
four-eyes flow above. It is deliberately form/table-based rather than a
free-form canvas, so the thing you edit is always exactly the typed
`JourneyStep[]` the engine reads — the simulation and lint are the editor's
guardrails, not a separate source of truth.

## 3. Policy administration guide (§8C — `src/lib/ops/policies.ts`)

Lifecycle: `draft → in_review → approved → published → retired`, `rejected`
with reason. Four-eyes as for workflows.

- Every document needs a named **owner** (the accountable desk/person) and
  an **author**; the author cannot approve their own document.
- **Effective window**: a chunk is citable only when
  `effectiveDate ≤ today ≤ reviewDate` **and** published. Retrieval enforces
  this in `src/lib/policy/retrieval.ts` — expired or future-dated policy is
  invisible to answers, which abstain and hand off instead of quoting stale
  text.
- **Bilingual pairing**: publishing requires the pair sibling (same
  `pairId`, other locale) to be published or approved. EN-only gaps remain
  visible in Admin → Corpus version.
- **Retirement** requires a reason and removes the chunk from retrieval
  immediately; history is retained.

Endpoints: `GET/POST /api/v1/admin/policies`,
`POST /api/v1/admin/policies/[id]` `{action: submit|approve|reject|publish|retire}`.

The **Operations workspace → Policy administration** panel is the operator
surface for the same registry: filter the corpus by status, language or
document; read each chunk's effective window and translation sibling; version
a seeded chunk into a draft; walk a registered draft through submit, approve,
publish or retire; and press **Test retrieval** to see whether the real
retrieval path returns that chunk for its own section/title query. A seeded
pack chunk is read-only until it is versioned, so the shipped corpus can never
be silently overwritten.

## 3b. Mobility workbench guide (§5 — `src/lib/mobility/cases.ts`)

HRBP console → **Mobility**. A case is the orchestration around a move; the
journey map remains the source of step state.

1. **New case**: pick the employee, new role, department, location and target
   date. Eligibility checks are process facts only (manager/HRBP assigned,
   target date valid, relocation documents when the location changes) — there
   is no suitability or performance score, by design.
2. **Documents** are metadata in this build (file name, status, verifier).
   Attach the required ones; HR verifies them.
3. **Submit** → **eligibility review** → **confirm eligibility**. A check can
   only be waived with a reason, and the waiver records who did it.
4. Close the **originating manager release** and **receiving manager
   acceptance** tasks, then **HRBP coordination** and **learning
   qualification**.
5. **Approve** is four-eyes: the human who opened the case cannot approve it.
   After approval, start the move, close the IT / payroll / facilities tasks,
   and complete the case.
6. **Reassign** a task with a reason; primary and backup must be different
   known people. Every transition is in the case history and the platform
   audit chain.

Endpoints: `GET/POST /api/v1/mobility/cases`,
`GET/POST /api/v1/mobility/cases/[id]` (action vocabulary in the route).

Employees see the same case in **Today** (a compact next-action card) and
**Requests** (the full panel: open a move, attach document metadata, submit
or withdraw, and follow eligibility, task owners and approval decisions).
A returned case can be answered there with a note and a revised target date;
once the remaining prerequisites are met it resubmits itself for review.
The employee surface offers no approval action by construction.

Every transition also notifies the people it concerns through the governed
notification policy: the employee on approval, return, rejection, start and
completion; the next stage owner when a task advances the case; the new
primary owner on reassignment. Quiet hours, leave, category preferences, the
hourly cap and the kill switch all apply, and suppressed messages wait in the
digest instead of disappearing.

## 4. Service-owner manual (§8D — `src/lib/requests/directory.ts`)

Routing is a directory, not a guess. Resolution order:

1. **Standing step owner** (e.g. Immigration solely owns visa status in
   every emirate) → 2. **Location queue** `(request_type, location)` →
   3. **Functional group owner** → 4. **HRBP backup rotation** →
   5. **Duty contact**. Every fall-through is recorded in the resolution
   path, so "we guessed" vs "we knew" is auditable.

- Every queue has a named **primary and backup** (`GROUP_OWNERS`,
  `STEP_OWNERS`, `LOCATION_QUEUES`). Availability is the duty rota: an
  unacknowledged escalation re-routes to the named backup after 4 working
  hours on the owner's location calendar (`src/lib/escalations/store.ts`),
  with an audit entry saying so.
- **Owner availability is configuration, not a note in someone's inbox.** The
  directory carries an absence window per owner (from, to, reason). While a
  window is open the primary's named backup covers the queue, and the
  resolution records both humans: the path gains
  `availability_cover:<primary>→<backup>(<reason>)`, the intake response gains
  a `cover` block, and the Operations Overview lists the requests whose owner
  is away. When nobody can cover, the primary still receives the work — an
  absent owner is a slow owner, never an unroutable one. The shipped
  directory records the Facilities supervisor on leave and the Payroll
  specialist's planned leave, so the behaviour is visible without configuring
  anything.
- Employees see **who** owns each step and the expected-news date before
  anything is submitted; the confirm screen shows the exact payload.
- Duplicate submissions collapse by payload hash / idempotency key and
  return the **same ticket**.

### Administering the directory

The directory is versioned configuration, not a source constant. In
**Operations workspace → Service directory**:

1. **Edit directory** builds a working copy. Change any slot's primary or
   backup, add or remove a location queue, edit the duty contact or the HRBP
   rotation, record an owner's **absence** (owner, from, to, reason — the
   server refuses a window that ends before it starts or a reason that is
   blank), then write a required reason and **Save as draft**. The server
   refuses a version with an unknown person, a missing primary, a backup equal
   to its primary, or no terminal duty contact.
2. A draft is **submitted**, **approved by a different human** (four-eyes),
   then **published**. Publishing hot-swaps routing in the running process and
   supersedes the prior version; **Roll back** restores a prior version.
3. Every version is immutable and keeps its history; every action is in the
   platform audit chain. Routing reads the live version, so a change applies
   without a restart.

Endpoints: `GET/POST /api/v1/admin/directory`,
`POST /api/v1/admin/directory/[id]`
`{action: submit|approve|reject|publish|rollback}`.

## 5. Training walkthrough (30 minutes)

1. **Employee (10 min)** — Maria Santos, Today: one next step, whose turn
   it is, why the laptop is IT's delay. Ask a housing question (cited),
   then a promotion question (abstain + named human). File an IT-kit
   request; delete a required field and watch submit stay blocked; submit
   twice and get one ticket.
2. **Privacy move (10 min)** — Me: revoke pulse consent; band recomputes on
   screen and names the suppressed family. Everything-I-know-about-you:
   source, purpose, retention, view log, export. Manager console network
   payload: no sentiment field exists to leak.
3. **Operations (10 min)** — Nadia Haddad blocked band + Judge trace
   (`DP-02` hard trip); file escalation (owner + backup + 4-working-hour
   deadline; removing the owner is refused at the schema layer); Admin →
   Operations Centre numbers; simulate a workflow draft; show a dead-letter
   `id_conflict` and reconcile it.

## 6. Operational acceptance checklist (sign-off)

- [ ] Both journeys (onboarding, mobility) walked end to end on the live build
- [ ] Admin and judge keys set on the target host; consoles closed when unset (verified)
- [ ] `SESSION_SECRET` ≥32 chars on the target host; sign-in works (`scripts/ci-smoke.sh` green)
- [ ] Operations Centre reviewed: breaches owned, dead-letter reconciled or empty
- [ ] Staging slot (`astrolabe-staging`, 127.0.0.1:3101) deployed and smoke-tested before approving production
- [ ] Execution queue reviewed: no unexplained dead-lettered jobs; open circuits explained and cleared
- [ ] One workflow change taken through draft → simulate → approve (second human) → publish
- [ ] One policy change taken through draft → approve → publish; one expired chunk confirmed uncitable
- [ ] Consent withdrawal verified live (band recomputes, family named)
- [ ] Manager payload inspected: no sentiment/score/comment field
- [ ] Audit chain verifies; tamper drill breaks it visibly
- [ ] Backup of the SQLite file taken and restore rehearsed (see architecture doc)
- [ ] Incident runbook owner named (§8 of the architecture doc)
- [ ] One directory change taken through draft → approve (second human) → publish, and routing confirmed to use it
- [ ] Event Centre searched by employee and category; a quarantined payload inspected; replay preview run (no side effects)
- [ ] Analytics opened with a journey and department filter; suppressed cells read "<5", not a number
- [ ] Handover Centre: every live check green or explained, and all nine acceptance items signed off by the client administrator
