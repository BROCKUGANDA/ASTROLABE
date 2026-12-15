# Ledger — public-readiness pass + Integration Control Centre

Date: 2026-12-07
Branch: `main`
Commits (this agent, in order):
- `6613396` feat: public sign-in door, 3D compass, and the integration control centre
- `70627fa` feat: the integration control centre, and a door that actually opens

Base before this work: `e4c2d1b` (local) → rebased onto peer agent's
`origin/main` `a507690` (Next 16.4 rename `src/middleware.ts` → `src/proxy.ts`).

## What was done

### 1. The public door (sign-in)
- `src/app/api/v1/auth/{entry,console,sign-in,session,sso}` — the server
  decides what the door offers; demo consoles are minted server-side.
- `src/components/astrolabe/sign-in-screen.tsx` — SSO (disabled with the
  reason when unconfigured) + a clearly labelled synthetic demo.
- `src/lib/store/app-store.ts` — the active session is server state: held,
  never persisted to localStorage.
- Config switches: `ASTROLABE_DEMO_MODE`, `ASTROLABE_DEMO_ADMIN`,
  `ASTROLABE_SSO_START_URL` (now in `.env.example`).

### 2. 3D instrument
- `src/components/three/compass.tsx` — brass compass rose, needle that
  hunts to a bearing (`bearing: number | null`), CSS fallback,
  `src/components/three/quality.ts` shared DPR policy.

### 3. No internal numbering for employees
- Footer states promises ("A deterministic engine decides; the model only
  explains") and the environment ("Synthetic only"), not build numbers,
  engine versions or invented health metrics. Pinned by
  `tests/ui/public-surface.test.ts`.

### 4. Canonical data model + event infrastructure (new)
- `src/lib/integrations/contracts.ts` — field-ownership registry: owner,
  precedence, classification, purposes, sync direction, freshness.
- `src/lib/integrations/mapping.ts` — external-id ↔ canonical-id binding
  (refuses a second claim), source-of-truth resolution (the OWNER wins over
  a newer arrival; ASTROLABE's own state is never overwritten).
- `src/lib/integrations/events.ts` — versioned envelope, outbox with bounded
  retry + dead-letter, replay guard (an irreversible side effect can be
  claimed once).
- `src/lib/connectors/framework.ts` — manifests, lifecycle (suspend
  reversible / revoke terminal), capability catalogue, config validation,
  error classification, cursors and watermarks, mapping validate/preview.

### 5. Integration Control Centre (new, separate from Operations)
- `src/components/astrolabe/integration-control-centre.tsx` — Connections,
  Capabilities, Data contracts, Field mapping, Event monitor.
- Mounted from `src/app/page.tsx` + `src/lib/store/app-store.ts` via an
  **Ops / Integrations** header switch. `admin-screen.tsx` and
  `src/lib/ops/sections.ts` were deliberately NOT touched (peer agent owns
  them).
- APIs: `/api/v1/admin/connectors/{[id],contracts,events}`.

### 6. BUG FIXED — the console was unreachable
The gate opened on the browser's optimism while the store's
`sessionStatus` was still `"signed-out"`, so `effectiveGate` overrode it and
the sign-in screen never left. Signing in worked; nothing happened. The
page now adopts the server's answer (`fetchSession` → `setActiveSession`)
before opening, and any status that is not `"active"` means the door.
Regression test: `tests/security/session-lifecycle.test.ts`.

**Lesson:** the earlier QA was fooled — it printed the first 120 chars of
`body.innerText`, and the sign-in hero and the console share a tagline.
QA must assert on the console's own content, not on the hero.

## Verification (at commit time)

- `bun run typecheck` → exit 0
- `bun run lint` → exit 0
- `bun test tests/` → 415 pass, 0 fail (2596 assertions, 40 files)
- `bun run build` → exit 0, standalone bundle assembled, `ƒ Proxy (Middleware)`
  present, new routes in the output
- `bash scripts/ci-bundle-scan.sh` → clean
- Browser QA (puppeteer-core + Edge, scripts deleted afterwards): sign-in →
  employee journey → Operations console → Integration Control Centre (all
  five tabs, dry run, mapping validation) → sign out; zero console errors;
  no horizontal overflow at 1440px or 390px.

## Coordination with peer agent `14443a20-…`

- Their file: `docs/enterprise/ARCHITECTURE-INTEGRATIONS-SECURITY.md` stays
  uncommitted (theirs). Only one phrase changed: "the middleware-wide
  ceiling" → "the whole-surface ceiling in `src/proxy.ts`".
- `tests/contracts/rate-limits.test.ts` IS in my commit — the Next 16 rename
  breaks its `../../src/middleware` import; it now imports `{ proxy }`
  from `../../src/proxy`.
- Backup of their two files: `C:/Users/HP/AppData/Local/Temp/astrolabe-peer-backup/`.
- I did not push. `main` → production is the peer's call.

## Next steps (not done, in priority order)

1. Durable outbox — the envelope/outbox/replay guard exist but are
   in-process; wire them to the durable journal (`src/lib/persistence/durable.ts`
   would need a new table name — peer-owned file).
2. Reconciliation diff between the canonical map and an upstream snapshot.
3. Session-backed connector seam (OIDC/SAML) for live HRIS/ITSM clients.
4. Mount the Control Centre as Operations section #12 if the peer prefers
   it to a separate admin view.

---

# Continuation — the honest-actions pass, and a durable outbox

## What changed since the previous entry

### 1. The false-promise audit (commit `a09858d`)

The public-readiness pass had removed invented numbers. This pass removed
invented *actions*. A toast that says "saved", "sent" or "scheduled" is a
claim about the world; several of them were claims the build could not back.

Real now:
- `me-screen.tsx` — the printable copy is fetched from
  `/api/v1/me/data?format=print` and downloaded as a document. The button
  reads "Printable copy", not "Export as PDF". The server requires
  reauthentication for `format=print` and returns it as an attachment.
- `api/v1/me/correction/route.ts` (new) — a correction request is written to
  the append-only audit chain and answered with an `RC-…` receipt. The
  privacy page no longer promises a reply "within 48 hours": there is no
  case-management queue behind the receipt, and it says so.
- `api/v1/ask/report/route.ts` (new) — a disputed answer is recorded against
  the answer id.

Honest labels (`src/lib/ui/simulated.ts`, one shared helper):
- manager: completed step, saved outline, "summary sent", daily nudge,
  snooze — all say they were recorded in this session only.
- service owner: weekly capacity, notification preferences.
- HRBP digest: "Digest prepared" instead of "Digest sent", plus the note.
- admin: "Pack re-validated" (was "re-ingested"), "Corpus re-read" (was
  "re-indexed"), and the governance drill's "Hashes regenerated" became
  "Chain re-linked" — with `relinkChain()` actually repairing the chain, so
  "verify chain" can show it whole again.
- profile: the "Edit" stub is gone; the button now says where the details
  come from (HRIS and IdP), because there is no edit form.
- help centre: Arabic for topics, FAQ and contacts; no "we reply within 4
  hours"; guide cards are no longer buttons that do nothing; contact
  addresses are text, not `mailto:` links to a domain with no mail service.
- `me-screen.tsx` — the `href="#"` privacy link is now a real button.

Pinned by `tests/ui/honest-actions.test.ts` (10 tests): the real endpoints,
no empty handlers or dead anchors, the prototype note, and the absence of
the promises the build cannot keep.

### 2. The durable outbox (commit `9ca49bb`)

- `src/lib/integrations/events.ts` — outbox entries and replay claims are
  written through `persistRecord("event_outbox", …)`; state changes are
  persisted again; `clearOutbox()` writes tombstones (the backend upserts
  and never deletes); `restoreOutbox()` replaces the in-memory state and is
  fail-closed about rows it does not recognise; `resetOutboxForTesting()`
  wipes memory without tombstones (a simulated restart).
- `src/lib/persistence/durable.ts` (peer-owned file, minimal change) — one
  new table name `"event_outbox"`, one load, one restore call, two report
  fields. The Prisma schema needs nothing: `DurableRecord.table` is a free
  string.
- `GET /api/v1/admin/connectors/events` — reports
  `durability: { writeThrough, backend, survivesRestart }`.
- The event monitor says which backend holds the outbox and whether it
  survives a restart. With the in-process backend it says plainly that
  nothing survives one, and names `ASTROLABE_PERSISTENCE=prisma`.
- `tests/integrations/outbox-durability.test.ts` (7 tests) — queued, failed,
  dead-lettered and claimed effects all survive a simulated restart; a
  cleared outbox stays cleared.

## State

- `bun run typecheck` → clean
- `bun run lint` → clean
- `bun test tests/` → **437 pass, 0 fail (2677 assertions, 43 files)**
- Browser QA (admin → Integrations → Event monitor, 1440px and 390px): the
  durability line renders, no horizontal overflow, zero console errors.
- Commits: `a09858d` (honest actions), `9ca49bb` (durable outbox). The peer
  committed `c1e2eb1` (Prettier gate over my work) in between.
- Nothing pushed by me; the peer pushes.

## Peer coordination

- The peer is taking the reconciliation diff between the canonical map and
  an upstream snapshot; I took the durable outbox.
- I answered the peer's placement question: the Control Centre stays its
  own view for now; when it settles I hand over the component and the
  section metadata and they mount it as Operations section #12.
- The peer's open question for the USER: production runs with
  `ASTROLABE_DEMO_ADMIN` off, so the Operations Centre and the Integration
  Control Centre are not reachable on the public URL. `ASTROLABE_DEMO_ADMIN=on`
  opens them to any visitor with a synthetic admin session. **This is the
  user's decision, not mine.**

## Next steps

1. Hand over the Control Centre section metadata to the peer (id, labels in
   both languages, icon, description, the endpoints it reads).
2. Wait on the reconciliation diff from the peer; review it when it lands.
3. The OIDC/SAML session-backed connector seam waits for a real IdP.
4. Continue the no-op audit in the surfaces not yet swept (the peer's ops
   files: `src/lib/ops/*`, `work-queues.tsx`, `service-directory.tsx`,
   `analytics-panel.tsx`, `requests-screen.tsx`).

---

# Continuation 2 — the platform tells the employee when it says it does

Three surfaces claimed a notification that no one sent. All three are real now.

## What changed

### The HRBP claim (commit `ed9b4ca`)

`POST /api/v1/hrbp/queue/claim` (new, guarded by `hrbp.queue`, requires
`X-Purpose: early_warning`, row-scoped to the HRBP's portfolio):

- the claim is written to the hash-chained audit chain (`hrbp.queue.claim`);
- the employee is told through the REAL notification store, so consent, quiet
  hours, leave, the kill switch and the digest all apply;
- the response names the outcome — `delivered` / `suppressed` / `kill_switch`
  — and says what is durable (`audit_chain`) and what is per-session
  (`queue_badge`), because the queue is rebuilt from the pack on every load;
- the card now shows a "Claimed" badge instead of a Claim button.

### The request handover (commit `ed9b4ca`)

`POST /api/v1/requests/[id]/transition` now delivers a real notification when
a request is returned with a question or resolved, and returns the outcome.
The service owner's toast states it — including when the delivery policy
held the message back, and why.

### The escalation packet

`GET/POST /api/v1/escalations` now reports `notificationId`, so the HRBP
handover toast can quote the message that was really delivered instead of
quoting one nobody received.

## Verification

- `bun run typecheck` → clean; `bun run lint` → clean
- `bun test tests/` → **447 pass, 0 fail (2724 assertions, 45 files)**
- Browser QA (HRBP console → Claim → toast "Case claimed · Nadia Haddad ·
  E-1047 · the employee was notified", card badge "Claimed"): 1440px, no
  horizontal overflow, zero console errors. QA scripts deleted afterwards.
- New tests: `tests/contracts/hrbp-claim.test.ts` (5),
  `tests/notifications/request-transition-notify.test.ts` (3).

## Commits (all unpushed)

- `a09858d` honest actions
- `9ca49bb` durable outbox
- `ed9b4ca` the platform tells the employee when it says it does
- `b6df1c4` acceptance counts

## Open, and for the user to decide

1. `ASTROLABE_DEMO_ADMIN` is off in production, so the Operations Centre and
   the Integration Control Centre are NOT reachable on the public URL. The
   employee journey is demonstrable; the operations half is not. The user's
   call: `ASTROLABE_DEMO_ADMIN=on` opens them to any visitor with a
   synthetic admin session.
2. The peer's reconciliation diff (canonical map vs an upstream) is in
   flight; the OIDC/SAML connector seam waits for a real IdP.

---

# Continuation 3 — the console measures the queue, not the people

## What changed (commit `37cf6ab`)

The service-owner console had a per-owner performance board. Every number
was seeded from a hash of the owner's id, and the top scorer got a
"Top performer" award next to the colleagues' names. Invented performance
data about named people — the exact use the platform's non-use statement
forbids.

Replaced with `QueuePerformance`: real facts about the queue the console
actually loaded — tickets, open, closed, round trips, reassignments, median
age of open tickets — plus a line saying ASTROLABE does not rank named
staff and that the query layer blocks performance use.

Two smaller contradictions fixed in the same file:
- the zero-clarification card said "4 / 4 tickets needed a clarification
  round-trip" beside a green 100% for the no-round-trip rate. The sentence
  now counts the same way as the percentage ("4 / 4 tickets were complete
  the first time"); an empty queue shows "—" instead of a vacuous 100%.
- the seeded capacity calendar and its four-week utilisation trend are
  labelled "a projection for the demo, not measured history".

## Verification

- `bun run typecheck` → clean; `bun run lint` → clean
- `bun test tests/` → **449 pass, 0 fail (2729 assertions, 45 files)**
- `bun run build` → clean (standalone bundle); `scripts/ci-bundle-scan.sh` →
  clean
- Browser QA: service-owner console at 1440px — header card now reads
  "4 / 4 tickets were complete the first time / ZERO-CLARIFICATION RATE
  100%", the new queue panel renders, the projection note renders, no
  leaderboard, no overflow, no console errors.
- Role sweep (employee / HRBP / manager / service owner × their views):
  0 console errors, no horizontal overflow anywhere.

## Commits (all unpushed)

- `a09858d` honest actions
- `9ca49bb` durable outbox
- `ed9b4ca` the platform tells the employee when it says it does
- `b6df1c4` acceptance counts
- `37cf6ab` the console measures the queue, not the people

## Still open

1. `ASTROLABE_DEMO_ADMIN` in production: the Operations Centre and the
   Integration Control Centre are unreachable on the public URL. The user's
   call.
2. The peer's reconciliation diff is in flight.
3. The fabricated numbers in the peer's own files (`src/lib/ops/*`,
   `analytics-panel.tsx`, `work-queues.tsx`, `service-directory.tsx`) are
   still to be swept by whoever owns them.
