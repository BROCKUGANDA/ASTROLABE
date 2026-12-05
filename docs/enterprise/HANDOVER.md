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
| Employee (Today / Journey / Ask / Requests / Me / Profile / Help) | `employee` | The journey workspace: timeline, next action, owner, deadlines, cited policy answers, requests, consent, personal-data transparency |
| HRBP | `hrbp` | Ranked early-warning queue with evidence, stall heatmap, escalation packets |
| Manager | `manager` | Only steps the manager owns; the response type has no sentiment/score field by schema |
| Service owner | `service_owner` | Queue inbox for HR/IT/Learning/Facilities/Mobility/Payroll/Immigration |
| Judge | `judge` key | Scenario switcher, as-of clock, engine trace, degraded-mode simulator (L0–L4) |
| Admin / Operations Centre | `admin` | Ingestion, quarantine, corpus, kill switches, replay, audit chain, health, readiness — plus the Operations Centre card: volumes, SLA breaches, pending acknowledgements, queue health, bottlenecks, workflow/policy registries, connector dead-letter |

Production note: with `ASTROLABE_ADMIN_TOKEN` / `ASTROLABE_JUDGE_KEY` unset
on a production host, the admin and judge consoles are **closed**, not open.
Set both keys (generated, held outside the repo) to operate them.

### Daily operations routine

1. Open **Admin → Emirates Operations Centre**: check SLA-breached requests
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
re-applied to the live map on boot. With persistence unset (default) the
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
- Employees see **who** owns each step and the expected-news date before
  anything is submitted; the confirm screen shows the exact payload.
- Duplicate submissions collapse by payload hash / idempotency key and
  return the **same ticket**.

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
- [ ] One workflow change taken through draft → simulate → approve (second human) → publish
- [ ] One policy change taken through draft → approve → publish; one expired chunk confirmed uncitable
- [ ] Consent withdrawal verified live (band recomputes, family named)
- [ ] Manager payload inspected: no sentiment/score/comment field
- [ ] Audit chain verifies; tamper drill breaks it visibly
- [ ] Backup of the SQLite file taken and restore rehearsed (see architecture doc)
- [ ] Incident runbook owner named (§8 of the architecture doc)
