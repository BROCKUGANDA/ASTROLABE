# Session checkpoint — 2026-12-07 (late)

## What was done
- Rebased the local checkout onto `origin/main` (the user's "yes"). The peer's commit
  `70627fa` was replayed as `e293280` on top of `b816a66`; two conflicts
  (`src/app/page.tsx`, `src/lib/integrations/contracts.ts`) were resolved by keeping
  the peer's content and reapplying formatting.
- Diagnosed and fixed the CI-only 401s: `src/lib/privacy/session-store.ts` marked whole
  seconds and the second *after* the sign-out, so "sign out everywhere" refused the very
  next sign-in. Sessions now carry `issuedAtMs`, `issueInstant()` is strictly increasing,
  revocation stores a millisecond boundary. New test: `tests/security/session-revocation.test.ts`.
  Commit `b816a66`.
- Reformatted the peer's work so the format gate passes: `b4547d3` (control centre),
  `c1e2eb1` (honest-actions work: 3 files).
- Peer commit `a09858d` ("every button either does something or says it is a prototype")
  verified in a clean worktree (429 tests, lint/typecheck clean) and deployed.
- Docs: `ae989d4` records how the limiter scales past one process.
- Deleted the throwaway branch `chore/ci-session-diagnostic` from origin.

## State
- `main` == `origin/main` == `c1e2eb1`. Pipelines green (verify, version, stage, promote, record).
- Production `https://astrolabe.svalley.tech` smoke PASSES; sign-in door renders, "Enter the
  journey" opens the console; `/api/v1/me/data?format=print`, `/api/v1/me/correction`
  (receipt `RC-…`), `/api/v1/ask/report` all 200 with honest handling text.
- Tags: v1.3.0 (latest release).
- Peer agent `8778ce39-073f-48d7-a630-209f74fede9c` owns the sign-in/console/control-centre
  work and is now writing the durable outbox (`src/lib/integrations/events.ts`,
  `src/lib/persistence/durable.ts` modified, uncommitted).

## Decisions
- Formatting-only commits are the mechanism for landing the peer's work; the gate refuses
  the tree before it runs a test.
- Do not commit the peer's in-flight files; stage explicit paths only.
- The privileged demo consoles stay closed in production (peer default): `/api/v1/auth/console`
  → 403, `demoAdmin=false`. The operations half of the product is therefore not reachable on
  the public URL — flagged to the user as an open decision.
- Local `core.autocrlf=true` makes `prettier --check` report CRLF false positives; trust a
  clean worktree checkout (`.gitattributes` sets `* text=auto eol=lf`) over the main checkout.

## Next steps
1. The peer is implementing the durable outbox. When they commit, format, verify in a clean
   worktree, push, and watch the pipeline.
2. Ask the user to decide on `ASTROLABE_DEMO_ADMIN=on` for the public deployment
   (opens the Operations Centre and the Integration Control Centre to any visitor).
3. Remaining product work: mount the Integration Control Centre as Operations section #12 once
   the peer hands it over; the reconciliation diff (canonical map vs upstream) is mine to take.
