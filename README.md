# ASTROLABE — Employee Journey Companion

A navigation instrument for the two journeys that lose people most often: **onboarding** and
**internal mobility**. It tells an employee where they are, what happens next, whose turn it is,
and what the governing policy says — with a citation or not at all. When the rules say a human is
needed, it drafts the packet and names the human. It never decides about a person on its own.

Built for the Emirates challenge. **Synthetic data only** — 14 fictional employees, no real
records, nothing uploaded to a service that retains or trains on data.

**Live demo: <https://astrolabe.svalley.tech>** — deployed from `main` by `scripts/deploy-vps.sh`,
running in a container on the submission VPS behind Caddy. The employee, HRBP, manager and service-owner
consoles are open there; the admin and judge consoles are closed, because on a production host an
unset key closes a console rather than defaulting it open. See [§2](#2-deploy-it) for the wiring.

```
bun install
bun run dev        # http://localhost:3000 — demo-ready, no configuration needed
```

---

## 1. Run it

Requirements: [bun](https://bun.sh) ≥ 1.2 and Node ≥ 20 (Next 16). No Docker, no external accounts.

```bash
bun install
cp .env.example .env      # optional for `dev`; required values for `start`
bun run dev               # http://localhost:3000
```

`.env.example` documents every variable. `bun run dev` needs nothing; `bun run start`
will not boot a working session unless `SESSION_SECRET` is set — the session layer
refuses to invent a production key, so `/api/v1/auth/sign-in` returns 500 by design.

The app is one page with six consoles. Pick a console and a person in the header; the browser
asks the server for a session for that identity and the server decides what it may see.

| Console | What to look at first |
| --- | --- |
| Employee · Today | One next step, whose turn it is, honest late items, band card, mobility next action |
| Employee · Ask | A cited policy answer, or an abstention that names a human |
| Employee · Requests | Prefilled intake, completeness check, confirm-what-gets-sent preview, your mobility case |
| Employee · My profile | Your details as the platform holds them |
| Employee · Privacy | Consent toggles, everything held about you, who looked at it |
| HRBP | Ranked early-warning queue with evidence, escalation packet, mobility case workbench |
| Manager | Only the steps the manager owns. No sentiment, no scores — by schema |
| Judge | Scenario switcher, as-of clock, engine trace, degraded-mode simulator |
| Admin | Operations workspace: Overview (volumes, SLA breaches, queue health, bottlenecks, connector health), work queues, versioned service directory, policy administration, Event Centre, analytics, governance, integrations, platform administration and the Handover Centre |

### Verify the whole thing

```bash
bun run typecheck    # tsc --noEmit
bun run lint         # eslint .
bun test tests/      # engine, privacy, contract and backtest gates
bun run backtest     # PRD §22 scorecard with every metric gate
bun run verify       # all of the above plus a production build
```

`bun test` is the gate that matters: **331 tests** covering all 42 friction signals at their
boundary values, replay/leakage invariance, consent suppression, band arithmetic, golden
assessment snapshots, the request lifecycle log, owner availability and cover routing, and
negative authority tests that pass only when the server refuses.

### Environment

Everything runs with defaults. Optional variables, all server-side only:

| Variable | Default | Purpose |
| --- | --- | --- |
| `SESSION_SECRET` | dev key in non-production | Signs session cookies. **Required in production** — startup fails without it |
| `ASTROLABE_ADMIN_TOKEN` | `astrolabe-dev-admin` in dev | Admin console key. Unset in production ⇒ admin console closed |
| `ASTROLABE_JUDGE_KEY` | `astrolabe-dev-judge` in dev | Separate, revocable judge-mode key |
| `ASTROLABE_LIVE_CLOCK` | off | Off = the frozen demo clock (2024-10-19). `1` = real wall clock for live data |
| `DATABASE_URL` | `file:./db/custom.db` | Prisma/SQLite. The prototype's source of truth is the append-only pack log in memory |
| `SITE_URL` | `https://astrolabe.svalley.tech` | Public origin. Canonical URLs, the sitemap, robots' `Sitemap:` line, Open Graph and the structured data all resolve against it |

The clock matters: the synthetic pack is frozen at a fixed instant, so all reads share **one
authoritative clock** (`src/lib/engine/clock.ts`). Point `ASTROLABE_LIVE_CLOCK=1` at real data and
the same engine reads the real time.

## 2. Deploy it

```bash
bun run build && bun run start     # standalone production server on :3000
```

`.github/workflows/ci.yml` runs, in order: typecheck, lint, the full test suite, an assertion that the golden snapshot baseline is committed and that the re-record escape hatch is unset, the backtest metric gates, the production build, a **secret scan of the emitted bundle**, and a **behavioural smoke test against the built server** — readiness all-green, the shell rendered rather than a stranded loading boundary, 401 with no session, a working sign-in that sets a cookie, an authorised journey read, and three refused cross-role calls. Both gate steps live in `scripts/ci-bundle-scan.sh` and `scripts/ci-smoke.sh`, so `bun run verify:prod` runs the identical checks locally. A deployment needs one build artifact, environment-only configuration
and a writable directory for the SQLite file; there are no sticky sessions and no local state that
is not rebuildable from the event log.

> **Where CI runs.** This account is refused GitHub-hosted runner minutes: every `ubuntu-latest`
> job — including an eight-line control that only echoes, and Dependabot's own runs — ended in
> `startup_failure` with zero steps executed. CI therefore runs on a self-hosted runner registered
> on the deployment VPS and labelled `astrolabe`, so it only takes this repo's jobs. The workflows
> pass there; the backtest scorecard is published to the run's job summary rather than as an
> artifact, because the account is at its Actions artifact-storage quota. One line per workflow
> returns it to `ubuntu-latest` wherever hosted minutes exist.

### Container

```bash
docker build -t astrolabe .
docker run -p 127.0.0.1:3100:3000   -e SESSION_SECRET="$(openssl rand -hex 32)"   -e DATABASE_URL=file:/app/db/custom.db   -v $PWD/data/db:/app/db   astrolabe
```

The image runs Next's standalone output as a non-root user and health-checks
`/api/healthz`. `DATABASE_URL` must be **absolute**: a relative SQLite path is
resolved against `prisma/schema.prisma`, which the standalone bundle does not
carry. Create the schema in the mounted directory once with `bun run db:push`.
`ghcr.io/brockuganda/astrolabe` is published for `v*` tags pushed by hand; tags the pipeline
creates use `GITHUB_TOKEN`, which GitHub does not let trigger other workflows, so the pipeline
deploys the image it builds on the box instead.

### Browsers and screens

The shell is checked in Chromium at 360/390 px phones, tablet portrait and landscape, and
desktop, with zero horizontal overflow and no console errors. It targets the browsers Next.js 16
supports (current Chrome/Edge/Firefox, Safari 16.4+ and their iOS/Android equivalents) and keeps
fallbacks where an engine may lag: `backdrop-filter` (with the `-webkit-` prefix and an opaque
fallback), gradient text, `overflow: clip`, `100dvh`, and Windows forced-colours mode. Touch and
tablet specifics live in the hardening block of `src/app/globals.css`: safe-area padding for
notches, 16 px fields on coarse pointers so iOS does not zoom on focus, hover effects gated on
hover-capable pointers so a tap does not leave cards lit, and a capped pixel ratio plus adaptive
resolution for the 3D canvases.

### Where it is deployed

`https://astrolabe.svalley.tech` — a green push to `main` carries itself to production:
`.github/workflows/pipeline.yml` reuses CI, cuts the next semver tag from the commits
(`scripts/version-next.ts`) and runs `scripts/deploy-vps.sh` (builds the tag as a local image,
swaps the container, re-attaches it to the edge network and smoke-tests the public URL). If the
new container is unhealthy or the smoke suite fails, the script restarts the previous image and
the pipeline stops before recording the production deployment. `scripts/deploy-vps.sh <tag>`
still deploys by hand. The container is bound to
`127.0.0.1:3100` on the VPS and published through the shared Caddy edge via a machine-local
`sites.d/astrolabe.svalley.tech.caddy` block. The DNS record is DNS-only, so Caddy issues its own
Let's Encrypt certificate (renewed automatically; nothing to rotate). `SESSION_SECRET` is a
generated 256-bit value held only on the box; `ASTROLABE_ADMIN_TOKEN` and `ASTROLABE_JUDGE_KEY`
are deliberately **not** set, which is what closes those two consoles in production.

Verified against the public URL with the same gate CI runs:
`bash scripts/ci-smoke.sh https://astrolabe.svalley.tech` → readiness all-green, the shell
rendered rather than a stranded boundary, a working sign-in, an authorised journey read, and three
refused cross-role calls.

Two things that recreation of the edge container breaks, recorded because they bit during this
deployment and are not visible in any config file: every network attachment not declared in the
edge's own compose file is dropped (the crucible upstreams need `docker network connect
crucible_default securevoice-ai-caddy-1` again), and the TLS volumes must be owned by the compose
service user or Caddy starts with no certificate for any hostname.

### Releasing, promotion and rollback

`.github/workflows/pipeline.yml` is the delivery path for `main`:

1. **verify** reuses `ci.yml` (the full gate).
2. **version** reads conventional commits since the last tag and cuts the next
   semver tag plus a GitHub Release (`scripts/version-next.ts`,
   `src/lib/ops/versioning.ts`). A breaking change is major, `feat` minor,
   `fix`/`perf`/`revert` patch, and a docs/chore/test-only push cuts nothing.
3. **stage** deploys the tag to the **staging slot** on the VPS: container
   `astrolabe-staging`, `127.0.0.1:3101`, its own data directory and session
   secret. It is not publicly routed; the smoke suite runs against the
   loopback port. Staging builds the image once.
4. **promote** deploys the **same image** to production and targets the
   `production` GitHub Environment, so required reviewers (or a wait timer /
   branch rule) configured there are the approval gate. With no protection
   rules it deploys automatically. `scripts/deploy-vps.sh` swaps the container,
   smoke-tests the public URL and rolls back to the previous image if health or
   the smoke suite fails.
5. **record** writes the successful production deployment into GitHub's
   deployment history.

Manual promotion or rollback: **Actions → Pipeline → Run workflow**. Set
`tag` to an existing release (e.g. `v1.1.0`) to promote or roll it back,
`skip_staging` to go straight to production for an urgent rollback, and
`dry_run` to verify and print the target without touching the VPS. Leaving
`tag` empty cuts a new version from the commits, exactly like a push.

Tags pushed by the pipeline use `GITHUB_TOKEN`, which GitHub does not let
trigger other workflows, so `docker-publish.yml` and `release.yml` remain for
manually pushed tags; the deployed artifact is the image built on the box.

### Hardening

`src/middleware.ts` is the whole surface, and each choice is a trade rather than a
default:

- **CSP.** `script-src` keeps `'unsafe-inline'` (Next emits inline bootstrap scripts and
  the app styles with inline `style` attributes) but drops `'unsafe-eval'` in production —
  it is a dev-server need and shipping it advertises that the page executes strings.
  `img-src` no longer carries a bare `https:`; every image here is local, a `data:` URI or
  a blob, and a wildcard image source is a tracking and exfiltration channel nobody asked
  for. `upgrade-insecure-requests`, `frame-ancestors 'none'`, `base-uri`, `form-action`.
- **COOP / CORP / `X-Permitted-Cross-Domain-Policies: none` / `Origin-Agent-Cluster`**, and
  `X-Powered-By` disabled — the framework version is not information this deployment needs
  to volunteer.
- **`X-Robots-Tag: noindex, nofollow, noarchive`** on every `/api/*` response. `robots.txt`
  is a request; the header is the part that still applies when someone links straight to a
  response anyway.
- **`x-request-id` is validated, not trusted.** It is copied into logs and echoed back in a
  response header, so an unchecked client value is a log-injection and header-splitting
  primitive. Anything that is not `[A-Za-z0-9._:-]{1,64}` is discarded and regenerated.
  Verified: `judge-rehearsal-7` passes through, `<script>alert(1)</script>` comes back as a
  fresh UUID.
- **The build no longer ignores type errors.** The scaffold shipped
  `typescript.ignoreBuildErrors: true`, which let `next build` emit an artifact from code the
  type checker rejects — in a product whose claim is that a wrong number is caught before it
  ships, that is a loaded gun.

### Bot exposure, stated honestly

`src/lib/antibot.ts` refuses clients that cannot run JavaScript at the credential endpoint
(`/api/v1/auth/*`) and refuses cross-origin writes. **A User-Agent string is written by the
caller**, so this raises the cost of naive scripting; it is not a wall, and anyone determined
sets a Chrome UA.

What actually holds is behind it:

- The rate limiter keys on an **un-spoofable** client identity. It used to take the leftmost
  `X-Forwarded-For` entry — the one value a caller writes themselves — so `curl -H
  'X-Forwarded-For: 1.2.3.4'` bought a fresh budget on every request and the published limits
  were decorative. It now prefers the edge-set `X-Real-IP`, then the rightmost forwarded hop.
- Rejected privileged sign-ins **escalate**: five rejections start a one-minute lock and each
  further five quadruples it, capped at an hour.
- Privileged secrets are compared in **constant time**, and an unset secret matches nothing —
  including the empty string.
- Headless browsers are deliberately **not** blocked: they execute the app, their UA is
  spoofable anyway, and this project's own verification (frame capture, accessibility audits)
  runs in one.

`scripts/ci-smoke.sh` asserts the gate is armed *before* it runs the functional sign-in as a
browser would, so a future edit that drops the check fails the pipeline.

### Being found

`src/lib/site.ts` is the single source for the origin, the description and the answer set.
Metadata, `robots.txt`, `sitemap.xml`, the PWA manifest and the structured data all read it —
previously the origin was the literal `https://astrolabe.internal` pasted into four files, a
host that does not exist, so every canonical URL and the `Sitemap:` line pointed nowhere.

- **Icons** are the header's own brand mark (teal disc, compass, brass signal dot), authored at
  `public/icon.svg` and rendered to PNG by `bun run scripts/make-icons.ts`: favicons at 32/64,
  `apple-touch-icon` at 180, PWA 192/512 plus a `maskable` copy that keeps the mark inside the
  launcher's safe zone, and a 1200×630 `og.png`. The scaffold's unrelated `logo.svg` is gone.
- **Structured data** is a `@graph` of `WebApplication`, `Organization` and a six-question
  `FAQPage`. Every answer is a behaviour the repository enforces — consent gating the
  arithmetic, the absent sentiment field, k=5 suppression, abstain-and-handoff — because an
  answer engine quoting a claim the product does not keep is worse than no structured data.
- **`/llms.txt`** publishes the same claims as plain text for models that read the document
  rather than execute the console.
- A fabricated `verification.google` token was removed; a verification tag that verifies
  nothing is the same kind of decoration this project keeps deleting.

## 3. How it is put together

```
src/lib/engine/        deterministic core — pure functions, no I/O, injected clock
  calendar.ts          working calendars, SLA arithmetic, pause windows
  graph.ts             journey-map DAG, cycle detection, root blockers, map lint
  state.ts             step status, stage inference, unmapped activity
  signal-catalogue.ts  the 42 signals, their weights, family caps, band thresholds
  signals.ts           42 predicates returning evidence references
  assess.ts            fusion into bands, next-best-step ranking
  engine.ts            public surface + judge trace
src/lib/policy/        retrieval, citation contract, abstain
src/lib/ops/           operations read models: dashboard, analytics, Event Centre,
                       workflow + policy registries, platform snapshot, section model
src/lib/requests/      intake schemas, payload hashing, owner directory (primary + backup, versioned registry),
                      availability windows + cover routing, the request lifecycle log
src/lib/escalations/   packet store, 4-working-hour acknowledgement SLA, re-route
src/lib/execution/    durable job queue: idempotent enqueue, retry/backoff, dead-letter, circuit breaker
src/lib/mobility/     mobility case engine: eligibility, documents, manager/HRBP tasks, approvals
src/lib/privacy/       sessions, permission matrix, row-level scope, purpose claims, audit chain
src/lib/data/pack.ts   the synthetic pack: employees, events, requests, pulse, policies, consent
src/components/astrolabe/  the six consoles and the widgets
src/app/api/v1/        the API surface, one response envelope
tests/                 engine, privacy, contract and backtest gates
scripts/backtest.ts    the PRD §22 scorecard and its merge-blocking gates
```

**The engine decides; the model explains.** Bands, owners and routes come from rules over an
append-only event log. Nothing in the composition layer can write a band, an owner or a route,
because those fields do not exist in its output type. Journey state is a pure function of the event
log plus the versioned map: delete every derived value and replay the log, and you get the same
state back — which is what `bun run backtest` measures on every run.

**Swapping the map swaps the entity.** Stages, steps, targets, owners and policy references are
configuration with a version and a hash. Another government body supplies its own map and corpus;
the engine, the signal pack, the consent model and the API do not change.

## 4. What is real and what is simulated

Judges should be able to tell these apart without asking.

Real and enforced: the engine, the 42 signals and their arithmetic, the working calendars and clock
pauses, citations and abstention, consent-as-a-computation-gate, the audit hash chain, session
authentication, role gating and row-level scope, payload-hash idempotency, the request state
machine, escalation packets with a named owner and a 4-hour acknowledgement deadline, k≥5
aggregate suppression, credential redaction.

Also real and enforced, because they were gaps and are now closed:

- **The request lifecycle log** (`src/lib/requests/lifecycle.ts`). Every request transition is
  appended — with the human who performed it and when — by the single mutation site, so the
  status history on the employee's ticket is the real history rather than a summary of counters.
  Acknowledgement and resolution latency are therefore *measured* (in chargeable working hours on
  the employee's own calendar) and reported with their sample size, instead of being declared
  unmeasurable. The Event Centre joins the same log, so a request that was acknowledged, returned
  and re-assigned is three searchable facts.
- **Owner availability and backup routing** (`src/lib/requests/directory.ts`). An absence window
  is versioned directory configuration. While it is open, the named backup covers the queue; the
  resolution path records `availability_cover:<primary>→<backup>(<reason>)`, the intake response
  names both humans, and the Operations Overview lists the requests whose owner is away. If
  nobody can cover, the primary still gets the work — an absent owner is a slow owner, not an
  unroutable one.

Simulated behind production-shaped interfaces: the downstream HR/IT/Learning/Facilities systems
(reference connector adapters — `hris-primary`, `itsm-primary` — run offline against the synthetic
pack through the same webhook/ingestion seam a real client would use; no live HRIS/ITSM tenant is
connected), the owner directory,
the CSV pack (a frozen in-memory constant — ingestion validates, quarantines and dedups, but the
pack ships in code so a clone always demos identically).

Deliberately not built, and named here rather than hidden:

- **No SSE streaming.** `/api/v1/ask` is request/response with staged progress in the payload.
  The staged "checking your journey → reading policy → drafting" UX is real; the transport is not
  token-streamed.
- **Keyword retrieval, not hybrid.** BM25-style scoring with section/title boosts. No embeddings,
  no vector store, no reranker.
- **No Redis, no external broker.** The hot path is in-process and sub-millisecond, so the budgets
  hold without a cache. Slow, fallible work (connector syncs) goes through a durable in-process
  execution queue with idempotent enqueue, exponential backoff, dead-lettering, per-target circuit
  breakers and an opt-in worker (`ASTROLABE_ASYNC_WORKER=1`); it is not a distributed broker, and
  the swap point is stated in the architecture doc. The degradation ladder, kill switches and the
  L0–L4 banner are implemented and demonstrable in Judge mode; the distributed plumbing they would
  drive is not.
  Connector ingestion does have its production-shaped front door — idempotent admission, replay
  ordering and a dead-letter list for conflicts (`src/lib/events/store.ts`) — as do workflow and
  policy administration (versioned registries with four-eyes approval and hot-swap publishing into
  the live map, `src/lib/ops/`). Those stores are durable when `ASTROLABE_PERSISTENCE=prisma`
  (write-through to `DurableRecord`, rehydrated on boot with the published map re-applied;
  Postgres is a one-line datasource change) — unset, they run in-memory exactly as before.
- **Export is JSON + a print-ready HTML document**, not a generated PDF binary.
- **Prisma/SQLite is scaffolding from the template.** `/api/readyz` reports `db` honestly; the
  product's durable state is the append-only log the engine replays.

## 5. The guardrails, as behaviour you can click

| The rule | Where you can see it working |
| --- | --- |
| Works for the employee, not on the employee | Manager console returns a declared type with no field for sentiment, scores or comments; the serialisation layer asserts it |
| Opt-in consent gates computation | In Me, switch pulse off: the band recomputes live, the PS family reports 0, and the explanation names the exclusion |
| The employee sees what is held | Me → Everything I know about you, with source, purpose, retention, who viewed it, and an export |
| Nothing about a person without a named human | An escalation with no owner is rejected with 422 at the schema layer, not in the UI |
| Cite or say nothing | Every policy claim carries document, section and effective date; below the grounding threshold the answer abstains and hands off |
| No performance use | Purpose limitation is asserted when a manager or HRBP payload is serialised |
| Respect the employee's time | Quiet hours (their timezone), approved leave and an hourly cap hold non-urgent notifications; held messages wait in a digest; one kill switch stops everything |

Try the move the judges will test: revoke pulse consent while the band card is on screen, then
open the manager console and look at the network payload.

## 6. Known issues

- **`next start` fails sign-in without `SESSION_SECRET`.** The session layer refuses to
  self-assign a production key, so the API returns 500 on `/api/v1/auth/sign-in` until you set one.
  This is intentional fail-closed behaviour, not a bug to work around — but it means `bun run dev`
  and `bun run start` are not equally turn-key.
- **A route-level `loading.tsx` strands the shell.** React 19 parked the streamed page in a hidden
  boundary (`div#S:0`) that no reveal step ever swapped, so the fallback stayed on screen while the
  app rendered at zero height behind it — silently, in dev and production alike. The file is gone;
  each surface has its own skeleton. Note two traps when changing the shell: the stale prerender in
  `.next` keeps serving the broken HTML until you rebuild clean, and the browser cache serves it
  after that, so verify with a cache-busting URL rather than a reload.
- Golden assessment snapshots drift whenever a weight, threshold or pack row changes. That is the
  gate working: re-record with `UPDATE_SNAPSHOTS=1 bun test tests/engine/snapshot.test.ts` and put
  the change note in the commit.
- `bun run build` needs the dev server stopped so it can own `.next`.
- Admin and judge keys fall back to documented dev values outside production. Rotate both before
  any real pilot — and note that on a production host an unset key closes that console rather than
  opening it, which is why the deployed instance serves the employee, HRBP, manager and service-owner
  surfaces but not the admin or judge consoles.

## 7. Submission artifacts

- `README.md` — this file: what it is, how to run it, what is real.
- `SOLUTION_NOTE.md` — the two-page note: architecture, consent, privacy, human oversight.
- `DEMO_SCRIPT.md` — the three-minute walkthrough, shot by shot, plus the hidden-scenario
  rehearsal and the no-network fallback.
- `docs/enterprise/` — the Emirates handover pack: administrator manual, workflow & policy
  administration guides, service-owner manual, integration contracts, API reference, RBAC matrix,
  data dictionary, runbooks, security/backup/incident procedures, and the §14 acceptance matrix
  distinguishing working features from simulated integrations.
- `tool-results/backtest-scorecard.md` — the metric gates, generated by `bun run backtest`.
- `demo/astrolabe-demo.mp4` — 2:58 narrated walkthrough over eleven real screens of the built app;
  attached to the GitHub release. Frames are captured from the running production build, and
  `scripts/make-demo-video.ts` refuses to present a beat it could not capture as a real screen.
