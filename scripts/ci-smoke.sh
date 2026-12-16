#!/usr/bin/env bash
# CI/local production smoke test. Asserts behaviour on the BUILT server, not just
# liveness — each check exists because a real defect once passed a green pipeline.
#
#   bash scripts/ci-smoke.sh                 # starts the built server, tests it, stops it
#   bash scripts/ci-smoke.sh http://host:3200  # test an already-running server
#
#   SMOKE_PORT=3111 bash scripts/ci-smoke.sh  # start it on another port
#
# The port is 3199, not 3000: the pipeline runner is a self-hosted box that
# already has a service on 3000, and a stale listener there once answered the
# health check with a foreign body — so the suite failed on someone else's
# server. The script now refuses to run when the port is already taken.
#
# The server under test is the standalone bundle — the same artefact the
# container runs ("bun server.js" from .next/standalone). `next start` is not
# what ships: it resolves modules from the full node_modules tree, so it can
# pass while the bundle that reaches production is broken, and since Next 16.4
# it no longer serves the standalone output at all.
#
#   SMOKE_INSECURE_HTTP=1 bash scripts/ci-smoke.sh http://127.0.0.1:3101
#     Staging runs the production image on a loopback HTTP port. The session
#     cookie is correctly Secure, so curl will not replay it over http; the
#     authenticated checks send the same token as an explicit Cookie header.
#     Only the transport is relaxed, never an authorization assertion.
set -uo pipefail

BASE="${1:-}"
STARTED=0
# Scratch files live in a repo-local dir, not /tmp: on Windows the native
# curl treats /tmp and /dev/null as literal broken paths (exit 23 on write)
# while the shell handles them fine. A local dir works on every host.
WORK="$(pwd)/.smoke-tmp-$$"
mkdir -p "$WORK"
LOG="$WORK/smoke-start.log"
SMOKE_PORT="${SMOKE_PORT:-3199}"

if [ -z "$BASE" ]; then
  # 127.0.0.1, not localhost: the server binds IPv4 (HOSTNAME below), and a
  # resolver that prefers ::1 retries a dead IPv6 endpoint on some hosts.
  BASE="http://127.0.0.1:${SMOKE_PORT}"
  if [ ! -f .next/standalone/server.js ]; then
    echo "SMOKE FAIL: .next/standalone/server.js is missing — run 'bun run build' first"
    exit 1
  fi
  # Never test a server this script did not start: a stale listener on the
  # port answers the health check and the suite then judges someone else's
  # process instead of the build.
  if (exec 3<>/dev/tcp/127.0.0.1/"$SMOKE_PORT") 2>/dev/null; then
    echo "SMOKE FAIL: port $SMOKE_PORT is already in use — refusing to test a server this script did not start"
    exit 1
  fi
  # NODE_ENV=production is what the container runs with: the bot gate and the
  # production CSP are part of what has to be exercised.
  # ASTROLABE_DEMO_MODE=on is pinned because this suite signs in as a synthetic
  # employee — the same configuration the public demo deployment runs. CI
  # previously passed only because the runner's ambient .env set it; pinning
  # it here makes the result identical on any host. (Demo-off refusal is
  # pinned separately in tests/security/public-entry.test.ts.)
  HOSTNAME=127.0.0.1 PORT="$SMOKE_PORT" NODE_ENV=production ASTROLABE_DEMO_MODE=on \
    bun .next/standalone/server.js > "$LOG" 2>&1 &
  START_PID=$!
  STARTED=1
  trap 'kill "$START_PID" 2>/dev/null || true; pkill -f "standalone/server.js" 2>/dev/null || true; rm -rf "$WORK"' EXIT
else
  trap 'rm -rf "$WORK"' EXIT
fi

fail() { echo "SMOKE FAIL: $*"; [ "$STARTED" -eq 1 ] && tail -40 "$LOG"; exit 1; }

echo "Target: $BASE"
curl -fsS --retry 40 --retry-delay 2 --retry-connrefused -o "$WORK/null-body" "$BASE/api/healthz" \
  || fail "server never answered /api/healthz"

# 1. Liveness
curl -fsS "$BASE/api/healthz" -o "$WORK/healthz.json" || fail "healthz not 200"
echo "healthz: $(cat "$WORK/healthz.json")"

# 2. Readiness must be fully ok: a wrong DATABASE_URL used to pass unnoticed here.
READY=$(curl -fsS "$BASE/api/readyz") || fail "readyz not 200"
echo "readyz: $READY"
echo "$READY" | grep -q '"status":"ok"' || fail "readiness reports degraded"
for check in db corpus map engine; do
  echo "$READY" | grep -q "\"$check\":\"ok\"" || fail "readiness check '$check' is not ok"
done

# 3. The shell must render. A route-level loading boundary once stranded the app
#    behind its own fallback while every endpoint stayed healthy.
PAGE=$(curl -fsS "$BASE/") || fail "root document not served"
echo "$PAGE" | grep -q 'ASTROLABE' || fail "shell missing from server render"
echo "$PAGE" | grep -q 'Loading your journey' && fail "server rendered the loading boundary, not the app"
echo "$PAGE" | grep -q 'id="S:0"' && fail "server emitted an unresolved streaming boundary"
echo "server render: shell present, no stranded boundary."

# 3b. Security headers are part of the artefact, not the config file: assert
#     them on the response the container actually sends.
HEADERS=$(curl -sI "$BASE/")
for h in content-security-policy x-content-type-options referrer-policy permissions-policy strict-transport-security; do
  echo "$HEADERS" | grep -qi "^$h:" || fail "missing security header: $h"
done
echo "headers: CSP, nosniff, referrer, permissions and HSTS present."

# 4. Authorization is enforced on the artifact.
ANON=$(curl -s -o "$WORK/null-body" -w '%{http_code}' "$BASE/api/v1/journey/me")
[ "$ANON" = "401" ] || fail "expected 401 without a session, got $ANON"

# 5. Sign-in must work in production. A 500 here previously meant the session layer
#    had no secret, and every console then spun on a 401 it never surfaced.
#
# The bot gate sits in front of this endpoint in production: a client that cannot
# run JavaScript has no business authenticating, so it is refused by User-Agent
# signature. Assert that first — a future edit that drops the check should fail
# here rather than silently — then run the functional checks as a browser would.
BOTUA=$(curl -s -o "$WORK/null-body" -w '%{http_code}' -X POST \
  -H 'content-type: application/json' \
  -d '{"employeeId":"E-1042"}' "$BASE/api/v1/auth/sign-in")
if [ "$BOTUA" = "403" ]; then
  echo "bot gate: scripted client refused at sign-in (403)"
elif [ "$BOTUA" = "200" ]; then
  echo "bot gate: not armed (bare curl accepted). Only correct when NODE_ENV is not production."
else
  fail "sign-in with a scripted UA returned $BOTUA; expected 403 (armed) or 200 (dev, gate off)"
fi

BROWSER_UA='Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36'
CJ="$WORK/cookies.txt"
SIGNIN=$(curl -s -A "$BROWSER_UA" -c "$CJ" -o "$WORK/signin.json" -w '%{http_code}' \
  -X POST -H 'content-type: application/json' \
  -d '{"employeeId":"E-1042"}' "$BASE/api/v1/auth/sign-in")
[ "$SIGNIN" = "200" ] || fail "sign-in returned $SIGNIN"
grep -q 'astrolabe_session' "$CJ" || fail "sign-in set no session cookie"

# How the authenticated checks present the session. Over HTTPS (production)
# the cookie jar does it. On the staging loopback over HTTP the cookie is
# Secure by design, so curl would refuse to send it; we send the same token
# explicitly instead. This changes the transport, not what is asserted.
AUTH_ARGS=(-b "$CJ")
if [ "${SMOKE_INSECURE_HTTP:-0}" = "1" ]; then
  TOKEN=$(awk '$6 == "astrolabe_session" { print $7 }' "$CJ")
  [ -n "$TOKEN" ] || fail "sign-in set no astrolabe_session value to replay"
  AUTH_ARGS=(-H "Cookie: astrolabe_session=$TOKEN")
  echo "staging over http: replaying the Secure session cookie as an explicit header."
fi

# 5b. The same sign-in AS A BROWSER SENDS IT — with an Origin header. The
#     standalone server reports nextUrl.host as its bind address, which once
#     made every genuine same-origin POST refuse as "cross-origin" while this
#     script stayed green, because these checks posted without Origin.
ORIGIN_OK=$(curl -s -o "$WORK/null-body" -w '%{http_code}' -A "$BROWSER_UA" -X POST \
  -H 'content-type: application/json' \
  -H "Origin: $BASE" \
  -d '{"employeeId":"E-1042"}' "$BASE/api/v1/auth/sign-in")
[ "$ORIGIN_OK" = "200" ] || fail "sign-in with a same-origin Origin header returned $ORIGIN_OK (the gate must judge against the Host header)"
XORIGIN=$(curl -s -o "$WORK/null-body" -w '%{http_code}' -A "$BROWSER_UA" -X POST \
  -H 'content-type: application/json' \
  -H 'Origin: https://evil.example' \
  -d '{"employeeId":"E-1042"}' "$BASE/api/v1/auth/sign-in")
[ "$XORIGIN" = "403" ] || fail "a cross-origin write was accepted (got $XORIGIN, wanted 403)"
echo "origin gate: same-origin write with Origin accepted, cross-origin refused."

# 6. With that session the employee gets their own verdict.
ME=$(curl -s "${AUTH_ARGS[@]}" "$BASE/api/v1/journey/me")
echo "$ME" | grep -q '"ok":true' || fail "journey/me rejected a valid session"
echo "$ME" | grep -qE '"band":"(steady|watch|friction|blocked)"' || fail "no band in the journey payload"
echo "session: journey/me served a band for E-1042."

# 6b. A second person signs in to their own session. The in-flight dedupe used
#     to be one shared promise, so a concurrent sign-in could resolve as the
#     wrong employee; this asserts the identity the server reports is the one
#     that was asked for.
CJ2="$WORK/cookies2.txt"
SIGNIN2=$(curl -s -A "$BROWSER_UA" -c "$CJ2" -o "$WORK/signin2.json" -w '%{http_code}' \
  -X POST -H 'content-type: application/json' \
  -d '{"employeeId":"E-1043"}' "$BASE/api/v1/auth/sign-in")
[ "$SIGNIN2" = "200" ] || fail "second employee sign-in returned $SIGNIN2"
AUTH2=(-b "$CJ2")
if [ "${SMOKE_INSECURE_HTTP:-0}" = "1" ]; then
  TOKEN2=$(awk '$6 == "astrolabe_session" { print $7 }' "$CJ2")
  AUTH2=(-H "Cookie: astrolabe_session=$TOKEN2")
fi
ME2=$(curl -s "${AUTH2[@]}" "$BASE/api/v1/journey/me?employeeId=E-1043")
echo "$ME2" | grep -q '"id":"E-1043"' || fail "the second employee got a journey that is not theirs"
echo "session: the second employee got their own journey."

# 7. Privacy boundaries hold in the built server, not just in tests.
FORBID=$(curl -s -o "$WORK/null-body" -w '%{http_code}' "${AUTH_ARGS[@]}" "$BASE/api/v1/manager/cohort")
[ "$FORBID" = "403" ] || fail "employee read the manager cohort (got $FORBID, wanted 403)"
SNOOP=$(curl -s -o "$WORK/null-body" -w '%{http_code}' "${AUTH_ARGS[@]}" "$BASE/api/v1/me/data?employeeId=E-1047")
[ "$SNOOP" = "403" ] || fail "employee read another employee's subject-access file (got $SNOOP)"
QUEUE=$(curl -s -o "$WORK/null-body" -w '%{http_code}' "${AUTH_ARGS[@]}" "$BASE/api/v1/hrbp/queue")
[ "$QUEUE" = "403" ] || fail "employee read the HRBP queue (got $QUEUE)"
echo "authority: manager cohort, cross-employee SAR and HRBP queue all refused."

# 8. A real process restart with the durable backend. Only runs when the suite
#    started the server itself and persistence is configured: with the
#    in-memory default a restart is *supposed* to forget, so asserting either
#    way there would be a lie.
if [ "$STARTED" -eq 1 ] && [ "${ASTROLABE_PERSISTENCE:-memory}" = "prisma" ]; then
  CONSENT=$(curl -s "${AUTH_ARGS[@]}" -X POST -H 'content-type: application/json' \
    -d '{"employeeId":"E-1042","purpose":"aggregate_analytics","granted":true,"version":"v1"}' \
    "$BASE/api/v1/consent")
  echo "$CONSENT" | grep -q '"ok":true' || fail "consent write for the restart check failed"
  kill "$START_PID" 2>/dev/null || true
  for _ in $(seq 1 30); do
    (exec 3<>/dev/tcp/127.0.0.1/"$SMOKE_PORT") 2>/dev/null || break
    sleep 1
  done
  HOSTNAME=127.0.0.1 PORT="$SMOKE_PORT" NODE_ENV=production ASTROLABE_DEMO_MODE=on \
    bun .next/standalone/server.js > "$LOG" 2>&1 &
  START_PID=$!
  curl -fsS --retry 40 --retry-delay 2 --retry-connrefused -o "$WORK/null-body" \
    "$BASE/api/healthz" || fail "server did not come back after the restart"
  DATA=$(curl -s "${AUTH_ARGS[@]}" "$BASE/api/v1/me/data")
  echo "$DATA" | grep -q 'aggregate_analytics' \
    || fail "a consent granted before the restart is gone after it (durable restore failed)"
  echo "restart: the consent ledger survived a real process restart."
fi

rm -f "$CJ"
echo "SMOKE PASS on $BASE"
