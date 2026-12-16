# ASTROLABE — Architecture, Integrations, Security

## 1. Architecture

```
Clients (Inertia-free React consoles in one Next 16 page)
        │
API routes  src/app/api/v1/**        guard() → session + PERMISSIONS + audit
        │
┌───────┴────────────────────────────────────────────────────────────┐
│ Deterministic core (pure, no I/O, injected clock)                  │
│  engine/  calendar · graph (DAG) · state · signals (42) · assess   │
│  policy/  retrieval (BM25-like) · citation contract · abstention   │
│  requests/directory · escalations/store · privacy (access/audit)   │
│  events/store (idempotent ingestion + DLQ)  ← NEW                   │
│  ops/ dashboard · workflows · policies    ← NEW                     │
└───────┬────────────────────────────────────────────────────────────┘
        │  pack.ts: synthetic pack (current competition source of truth)
        │  db.ts: Prisma/SQLite layer (readiness honesty; see below)
```

Invariants that every layer above respects:

- **The engine decides; the model explains.** Bands, owners and routes come
  from rules over the append-only event log. The composition layer's output
  type has no field in which it could write a band, owner or route.
- **Replayability**: state is a pure function of (events ≤ asOf, versioned
  map, versioned corpus). Deleting derived values and replaying rebuilds
  the same state; `bun run backtest` measures this every run.
- **Fail-closed identity**: unset admin/judge keys in production close those
  consoles; unset `SESSION_SECRET` refuses sign-in (500 by design).
- **Consent gates computation**: switching pulse off changes the engine's
  arithmetic and the explanation names the suppressed family — it is not a
  display filter.

### Persistence, honestly

The audit chain, connector event log + dead-letter, workflow registry and
policy registry are durable when `ASTROLABE_PERSISTENCE=prisma`: every
mutation writes through to the `DurableRecord` table (`src/lib/persistence/durable.ts`,
fire-and-forget so the request path never blocks on the database), and
`instrumentation.ts` rehydrates all four stores on boot — including
re-applying the published workflow via `swapLiveSteps`, so a restart
returns the platform to its exact prior state (audit chain re-verified;
a tampered store still reports its break). Proven by a two-process test:
publish in one process, read back cold in the next. Default (unset) is
the in-memory backend, so tests, CI and fresh clones are unchanged.

For Postgres: the schema is provider-portable (JSON payloads are `String`
columns) — change `datasource.provider` to `"postgresql"`, point
`DATABASE_URL` at the server, run `bunx prisma db push`/`migrate deploy`
once. Remaining swap points: (1) escalations/requests ledger → tables
(same write-through pattern), (2) `packData()` → repository reads for the
pack itself. No Redis or external broker is claimed: slow, fallible work
runs through the in-process execution queue (`src/lib/execution/queue.ts`)
with retry/backoff, dead-lettering and per-target circuit breakers, durable
over the same journal. The hot path is in-process and sub-millisecond, and
the L0–L4 degradation ladder is implemented and demonstrable in Judge mode.

## 2. Integration contracts (§9) — seams built, adapters simulated

A connector framework now exists (`src/lib/connectors/framework.ts`):

- **Registry + health**: each connector reports mode (`simulated`/`live`),
  secret presence (never the secret), last sync, last error, admitted and
  dead-lettered counts. `GET /api/v1/admin/connectors` lists them;
  `POST …/connectors {id, dryRun?}` runs one (dry-run admits nothing).
- **Webhook receiver**: `POST /api/v1/integrations/<id>/webhook` — HMAC-SHA256
  over `"<x-astrolabe-timestamp>.<raw body>"` with `x-astrolabe-signature:
  sha256=<hex>`, ±5-minute replay window, constant-time compare, per-connector
  secret (`ASTROLABE_WEBHOOK_SECRET_<ID>`, or shared `ASTROLABE_WEBHOOK_SECRET`).
  Unsigned or stale requests are refused before the body is parsed and are
  audited as `integration.webhook.rejected`. Payload = one JourneyEvent or an
  array; ids may be omitted and are derived deterministically.
- **Admission**: webhook and sync both land in the same idempotent ingestion
  seam as admin events — exact redeliveries collapse, `id_conflict` and
  malformed deliveries go to the dead-letter list. No new code path, no
  bypass.
- **Reference adapters**: `hris-primary` (projects onboarding visa steps
  from the synthetic pack) and `itsm-primary` (projects submitted/acknowledged
  service requests onto their journey steps). They are deterministic,
  offline, and labelled `simulated` everywhere they surface.

| System | Contract seam | Behaviour today |
|---|---|---|
| HRIS (employee record) | `Employee` shape in `data/pack.ts` + `SyncConnector.fetchEvents()` | `hris-primary` reference adapter (synthetic pack); a real Workday/SuccessFactors client implements the same one-method contract |
| Identity (SSO) | `privacy/access.ts` session + `auth/federation.ts` claim→role mapping | Verification core implemented and unit-tested; in-app OIDC authorization-code dance with PKCE (`auth/oidc.ts`, `/api/v1/auth/sso/start` + `/callback`, 501 until configured); SAML ACS (`/api/v1/auth/sso/acs`) validates the transaction and delegates signature/claims to the hardened core — XMLDSig canonicalisation stays at the deployment proxy; `POST /api/v1/auth/sso` remains the core endpoint — see §4 |
| Recruitment / onboarding source | `JourneyEvent` + idempotent ingestion | Reference adapters + webhook receiver live |
| ITSM / service queues | `ServiceRequest` + owner directory | `itsm-primary` reference adapter; queue health surfaced in Operations Centre |
| Learning / facilities | Steps with `ownerGroup` | Not adapted yet — same seam. No named-vendor client exists in this build; adapters stay generic and simulated until Emirates supplies systems and sandbox access |

**What is deliberately not claimed:** live connectivity to Emirates
systems, a distributed broker (the execution queue and its worker are
in-process; replacing the storage and worker loop with Redis/SQS does not
change call sites), and any connector that has not been pointed at a real
tenant. Retry/backoff, dead-lettering and circuit breaking for queued syncs
ARE implemented (`src/lib/execution/queue.ts`).

**Added after the audit** (each with tests):

- **Secret provider** (`src/lib/integrations/secrets.ts`): connectors name a
  secret reference; resolution goes through one `SecretProvider`. The shipped
  provider reads the environment; a vault or cloud secret manager is a
  `setSecretProvider` swap with no call-site change. An unset or malformed
  reference resolves to nothing, never to an empty string.
- **Outbound webhook subscriptions** (`src/lib/integrations/subscriptions.ts`):
  register / suspend / resume / revoke an endpoint per connector and event
  type, with a signing-secret reference. Deliveries reuse the existing outbox
  (at-least-once, backoff, dead-letter) and are HMAC-signed; the event id is
  derived from (subscription, event), so a redelivery collapses. Revocation is
  terminal. Plain-HTTP targets are refused. Admin tab: Integration Control
  Centre → Webhooks.
- **Sync scheduler** (`src/lib/connectors/scheduler.ts`): decides when each
  connector is due from its manifest interval and last attempt, and enqueues
  through the idempotent queue keyed by the interval window. It runs with the
  async worker (`ASTROLABE_ASYNC_WORKER=1`); it is a reconciliation fallback
  behind webhook-first connectors, not a second execution path.
- **SCIM 2.0** (`src/lib/auth/scim.ts`, `/api/v1/scim/v2/...`): bearer-token
  authenticated through the secret provider, constant-time compared. Users
  are created and DEACTIVATED (never hard-deleted); deactivation revokes the
  subject's sessions in the same step. Roles come only from group membership,
  filtered to the ASTROLABE role allowlist.
- **Durable revocation and preferences**: the sign-out boundary and each
  employee's notification preferences are written through the durable seam and
  restored on boot, so a restart does not resurrect a signed-out session or
  reset quiet hours.
- **Erasure requests** (`src/lib/privacy/retention.ts`, `POST /api/v1/me/erasure`):
  every record class is answered `erased`, `retained` (with reason and until-when)
  or `pending` (open work still needs it). The audit chain and consent ledger are
  never erased; the erasure is written into them so it stays provable.

Event ingestion contract (`POST /api/v1/admin/events` and the webhook): at-least-once
delivery is safe — exact redeliveries (same `id` + `payloadHash`) collapse;
same `id` with a different hash is quarantined as `id_conflict` (first
delivery stands); malformed deliveries are quarantined with reason codes
(`missing_id`, `missing_employee`, `missing_step`, `unknown_type`,
`invalid_occurred_at`, `invalid_recorded_at`, `not_an_object`). Accepted
events are stored in replay order (occurredAt, recordedAt, id). Retry and
backoff are the caller's concern under at-least-once semantics; there is
no internal queue to retry from, and the dead-letter list is the
reconciliation surface an operator works.

## 3. API reference (admin/ops surface; full API in README §3)

All responses use the one envelope (`src/lib/api/envelope.ts`):
`{ ok, data, meta{requestId, versions…, asOf}, error }`. Every guarded
route calls `guard()` first and appends an audit row.

| Endpoint | Guard resource | Purpose |
|---|---|---|
| `GET /api/v1/admin/ops?asOf=` | `ops.dashboard` | Operations Centre read model (§8A) |
| `GET /api/v1/admin/workflows` | `admin.workflows` | List versions + current published id |
| `POST /api/v1/admin/workflows` | `admin.workflows` | Create draft (author = session) |
| `POST /api/v1/admin/workflows/simulate` | `admin.workflows` | Simulate candidate map, no publish |
| `POST /api/v1/admin/workflows/[id]` | `admin.workflows` | submit/approve/reject/publish/rollback |
| `GET /api/v1/admin/policies` | `admin.policies` | List chunks + lifecycle + citable count |
| `POST /api/v1/admin/policies` | `admin.policies` | Register draft chunk |
| `POST /api/v1/admin/policies/[id]` | `admin.policies` | submit/approve/reject/publish/retire |
| `GET/POST /api/v1/admin/events` | `admin.events` | Dead-letter snapshot / ingest batch |
| `GET/POST /api/v1/admin/connectors` | `admin.events` | List connectors + health / run one (`dryRun` supported) |
| `POST /api/v1/integrations/<id>/webhook` | webhook HMAC (no session) | Machine front door; signature-verified, replay-windowed |
| `GET /api/v1/admin/workflows/map` | `admin.workflows` | The live map exactly as the engine sees it (editor source) |
| `GET /api/v1/requests/[id]/history` | `requests.read` (own ticket, or a role that can act on it) | The request's status history from the append-only lifecycle log, with the measured acknowledgement and resolution latency |
| `POST /api/v1/auth/sso` | none (IdP-signed) | Federation completion; 501 unless configured |
| `POST /api/v1/admin/replay` | (existing) | Deterministic as-of replay |
| `GET /api/v1/admin/governance` | `admin.events` | Live audit chain page + chain verdict + runtime configuration (read-only) |
| `GET/POST /api/v1/admin/handover` | `admin.events` | Handover record (roster, training, checklist sign-off); server-stamped, audited |
| `GET/POST /api/v1/map-fix` | `service_owner.inbox` | Journey-map fix proposals: list / create |
| `GET/POST /api/v1/admin/map-fix` | `admin.workflows` | Review queue; accepting creates a workflow DRAFT (never a publish) |
| `GET/POST /api/v1/admin/integration/subscriptions` | `admin.events` | Outbound webhook subscriptions: list / register / suspend / resume / revoke |
| `GET/POST /api/v1/me/erasure` | `me.data` | Erasure requests: list / record (fresh sign-in required) |
| `GET/POST /api/v1/scim/v2/Users`, `GET/PATCH/DELETE /api/v1/scim/v2/Users/[id]` | SCIM bearer (secret provider) | Provisioning; PATCH `active=false` and DELETE both deactivate and revoke sessions |
| `GET/POST /api/v1/scim/v2/Groups`, `GET/PATCH /api/v1/scim/v2/Groups/[id]` | SCIM bearer (secret provider) | Group membership; roles come from the allowlist |

## 4. Identity and security (§10)

**Today (competition build).** Signed httpOnly session cookies (HMAC-SHA256,
`privacy/access.ts`), 12-hour sessions, row-level scoping by role, separate
revocable admin/judge keys compared in constant time, re-authentication
window enforced for pulse/export reads (`privacy/guard.ts`), CSP and
security headers in `src/proxy.ts`, rate limiting keyed on
edge-set client identity, audit hash chain. Development defaults exist
*outside production only* so a fresh clone demos; in production an unset
secret matches nothing.

**Scaling the limiter (before multi-instance).** `src/lib/rate-limit.ts`
keeps its sliding windows in a process-local Map, so N replicas would give
each caller N times the budget. The identifiers are already un-spoofable and
stable across replicas (edge-derived IP plus the signed session subject), so
only the storage has to move: put the same sliding window in Redis as a
sorted set in one Lua script behind the existing `rateLimit()` call. Every
route and the whole-surface ceiling in `src/proxy.ts` then share one budget
across the fleet. This build is single-process and has no Redis, so the
in-memory store is the honest default here.

**Enterprise federation (built, off by default).** `POST /api/v1/auth/sso`
is the completion endpoint for an IdP-signed assertion. Verification is
real: RS256 over the raw `signingInput` with `ASTROLABE_SSO_CERT_PEM`
(constant-time compare), issuer/audience/expiry enforced, `jti` replay
rejected within a 10-minute window, groups mapped to roles by an explicit
allowlist (`ASTROLABE_SSO_GROUP_MAP` / `ASTROLABE_SSO_ALLOWED_GROUPS`) —
the token's group order never decides precedence. The resulting session is
the ordinary `astrolabe_session` (same HMAC, same `guard()`, same
row-level scoping); nothing downstream changes. Config is all-or-nothing:
unset → 501, never open. Unit tests cover signature valid/tampered, stale
timestamp, replay, group allow-listing, precedence and the disabled
default. The HTTP choreography (redirect/ACS/state/nonce cookies) belongs
to the deployment's reverse proxy or a vetted library; this module is the
verification core that ACS calls. MFA is delegated to the IdP and
**enforced at this boundary**: an assertion mapping to `admin` or `judge`
must carry an accepted `amr` value (`ASTROLABE_SSO_MFA_AMR`, default
`mfa,otp,hwk,swk,passkey`) or the configured `acr`, or it is refused with
`mfa_required`; `ASTROLABE_SSO_ALLOW_SINGLE_FACTOR_ADMIN=1` is the explicit
opt-out. The fresh-reauth window still governs sensitive reads.

**Provisioning/deprovisioning.** IdP group membership → role + scope on
each sign-in; deprovisioning = remove the group (next sign-in fails the
allowlist) plus session revocation for live sessions
(`privacy/session-store.ts`). No shadow user table exists or is needed.

**Secrets.** Environment-only, generated per deployment, never in the repo.
Encryption: TLS at the Caddy edge (Let's Encrypt, DNS-only record); the
SQLite file on the host volume for the prototype. Data retention/export/
deletion: the employee Me surface already enumerates everything held with
purpose/retention/view-log and offers export; deletion for a pilot is a
pack-row removal plus audit tombstone, to be confirmed with the
data-protection review.

**UAE pilot review pack** (to assemble with Emirates DPO/security):
this document, the RBAC matrix below, threat model from `README.md`
(hardening section), data dictionary below, and the consent/retention
statements the Me surface already renders per-field.

## 5. RBAC matrix (from `PERMISSIONS`, `src/lib/privacy/access.ts`)

`employee · hrbp · manager · service_owner · admin · judge` — ✓ = allowed, anything unlisted is denied.

| Resource | employee | hrbp | manager | service_owner | admin | judge |
|---|:-:|:-:|:-:|:-:|:-:|:-:|
| journey.me | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| journey.assessment | | ✓ | | ✓ | ✓ | ✓ |
| ask | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| policies.read | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| requests.create | ✓ | ✓ | | | | ✓ |
| requests.read | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| requests.transition | | ✓ | | ✓ | ✓ | |
| pulse.write | ✓ | | | | | |
| consent.write | ✓ | | | | | |
| me.data / me.export | ✓ | | | | | |
| escalations.create | ✓ | ✓ | | | | ✓ |
| escalations.read | ✓ | ✓ | | ✓ | ✓ | ✓ |
| hrbp.queue | | ✓ | | | ✓ | ✓ |
| insights.stalls | | ✓ | | | ✓ | ✓ |
| manager.cohort | | | ✓ | | ✓ | ✓ |
| service_owner.inbox | | | | ✓ | ✓ | ✓ |
| mobility.cases.read | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| mobility.cases.write | ✓ | ✓ | ✓ | ✓ | ✓ | |
| ops.dashboard | | ✓ | | ✓ | ✓ | ✓ |
| admin.workflows / admin.policies / admin.events / admin.execution | | | | | ✓ | ✓ |
| admin | | | | | ✓ | ✓ |

Row-level scope on top of the matrix: employees read only themselves;
managers only their cohort in scope; HRBPs their portfolio; service owners
tickets routed to their queue. The matrix is asserted by
`tests/privacy/authority.test.ts` (every resource reachable by ≥1 role,
denials tested against real handlers).

## 6. Data dictionary (principal shapes)

| Shape | Source | Key fields |
|---|---|---|
| `Employee` | `data/pack.ts` | id, journeyType (onboarding/mobility), stage, location, managerId, hrbpId, leaveWindows |
| `JourneyStep` | `data/pack.ts` / workflow registry | key, stage, ownerGroup, targetHours, dependsOn[], policyRefs[], actor, journeyType, requestType? |
| `JourneyEvent` | `data/pack.ts` / `events/store.ts` | id, employeeId, stepKey, type, occurredAt, recordedAt, source, payloadHash |
| `ServiceRequest` | `data/pack.ts` + intake | id, ref, employeeId, type, ownerGroup, assignee, status, openedAt, slaHours, idempotencyKey, payloadHash |
| `PolicyChunk` | `data/pack.ts` / policy registry | id, docSlug, section, effectiveDate, reviewDate, lang, pairId, text |
| `StoredEscalation` | `escalations/store.ts` | packet (owner+backup+deadline), ackDeadlineAt, acknowledgedAt/By, reroutedAt, audit[] |
| `AuditRow` | `privacy/audit.ts` | seq, actor, actorRole, action, subject, lawfulBasis, hash(prevHash…) |
| `WorkflowVersion` | `ops/workflows.ts` | id, label, steps, snapshotHash, status, authorId, approverId, publishedAt, history[] |
| `QuarantinedEvent` | `events/store.ts` | eventId, reason, detail, raw, quarantinedAt |
| `JobRecord` | `execution/queue.ts` | id, kind, target, idempotencyKey, status, attempts/maxAttempts, nextAttemptAt, lastError, history[] |
| `MobilityCase` | `mobility/cases.ts` | id, ref, employeeId, from/to role+department+location, targetDate, status, eligibility[], documents[], tasks[] (primary+backup), approvals[], history[], reassignCount |

## 7. Backup, recovery, release, incident response

- **Backup**: nightly copy of the SQLite file (`DATABASE_URL` path) and the
  deployment `.env` (secrets vault, not the repo) off-host. The event log
  is reconstructable from connector sources; derived state is never backed
  up because it is recomputed by replay.
- **Recovery**: restore the file, boot the container, run
  `bash scripts/ci-smoke.sh https://astrolabe.svalley.tech`. If the edge
  container is recreated, re-attach networks and TLS volume ownership per
  the two recorded traps in `README.md` §2.
- **Release**: a green push to `main` runs `pipeline.yml`: verify →
  auto-version (conventional commits → semver tag + GitHub Release) →
  deploy to the **staging slot** (`astrolabe-staging`, `127.0.0.1:3101`,
  isolated data dir) and smoke-test it → the `production` Environment gate
  (required reviewers, when configured) → `scripts/deploy-vps.sh` promotes
  the same image to production, smoke-tests the public URL and rolls back on
  failure → the deployment is recorded. Manually promoted tags
  (`workflow_dispatch` with `tag`) are the rollback path, `skip_staging`
  makes it immediate, and `dry_run` prints the target without touching the
  host. Tagged `v*` pushes also publish `ghcr.io/brockuganda/astrolabe`.
  Rollback of a workflow *map* follows HANDOVER §2; rollback of the *app* is
  promoting the previous tag.
- **Incident response**: kill switches in Admin (AI compose, semantic
  cache, pulse capture, auto-draft escalation, manager view, analytics
  rollup, Arabic locale, judge mode) degrade features without touching the
  deterministic core. Escalation dead-letter and audit-chain verification
  are the first two checks; the named service owner for the affected queue
  is the incident owner, with the HRBP duty contact as backup.

Connector health today is the event-store snapshot itself (admitted /
duplicates / dead-letter) plus the three health endpoints in Admin —
labelled simulation where the underlying connector is simulated.
