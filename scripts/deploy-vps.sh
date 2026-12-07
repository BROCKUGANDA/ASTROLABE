#!/usr/bin/env bash
# Deploy ASTROLABE to the submission VPS. Run ON the box, from a checkout.
#
#   ./scripts/deploy-vps.sh                 # build the current checkout and swap it in
#   ./scripts/deploy-vps.sh v1.1.0          # build a tag
#   DEPLOY_ENV=staging ./scripts/deploy-vps.sh v1.1.0   # the staging slot (port 3101)
#
# DEPLOY_ENV picks the isolated environment (container, port and data dir):
# staging by default in the pipeline's first stage, production for promotion.
# The staging slot exists so an artefact is exercised on the same host before a
# human approves production, without a second machine to keep patched.
#
# What this does and why each step is here, in the order it happens:
#
#   1. The image is built on the box rather than pulled. ghcr.io packages
#      created by a workflow are private by default, and the runner IS this
#      machine, so building here is one fewer credential in the path.
#   2. The container joins ASTROLABE's OWN network with a name alias, and the
#      edge is on that same network. The edge used to belong to a different
#      project entirely, and this container used to be attached to THAT
#      project's network by hand — so a recreate of their edge dropped the
#      attachment and left this hostname answering 502 while every container
#      here reported itself healthy. The membership is in this script now, so
#      it survives a recreate instead of being a hand-made attachment that a
#      recreate drops.
#   3. The old container is stopped before the new one takes the port (only one
#      can bind it), but its image is remembered: if the new container never
#      reports healthy, or the smoke suite fails, the previous image is started
#      again instead of leaving the site dark. Auto-deploy is only safe when a
#      bad build rolls itself back.
#   4. The smoke suite runs at the end: against the loopback HTTP port for
#      staging, against the PUBLIC URL through the edge for production. A green
#      local port means nothing if the edge is not routing.
#
# Secrets stay on the box: /home/ubuntu/astrolabe-data/.env is never written by
# this script and never carried in a commit.
set -euo pipefail

REF="${1:-}"
APP_DIR="${APP_DIR:-$HOME/astrolabe}"
EDGE_NET="${EDGE_NET:-astrolabe_default}"
IMAGE="astrolabe"

# Two environments on one host, isolated by container, port and data dir:
#   staging    astrolabe-staging · 127.0.0.1:3101 · ~/astrolabe-staging-data
#   production astrolabe         · 127.0.0.1:3100 · ~/astrolabe-data
# Staging has no public route: it is smoke-tested over loopback HTTP (the
# session cookie is Secure, so the smoke script replays the token explicitly).
# Production is smoke-tested through the public edge. DEPLOY_ENV picks one.
DEPLOY_ENV="${DEPLOY_ENV:-production}"
case "$DEPLOY_ENV" in
  production)
    CONTAINER="astrolabe"
    PORT="${PORT:-3100}"
    ALIAS="astrolabe"
    DEFAULT_DATA_DIR="$HOME/astrolabe-data"
    DEFAULT_PUBLIC_URL="https://astrolabe.svalley.tech"
    ;;
  staging)
    CONTAINER="astrolabe-staging"
    PORT="${PORT:-3101}"
    ALIAS="astrolabe-staging"
    DEFAULT_DATA_DIR="$HOME/astrolabe-staging-data"
    DEFAULT_PUBLIC_URL="http://127.0.0.1:3101"
    ;;
  *)
    echo "DEPLOY_ENV must be 'production' or 'staging' (got '$DEPLOY_ENV')" >&2
    exit 2
    ;;
esac
DATA_DIR="${DATA_DIR:-$DEFAULT_DATA_DIR}"
PUBLIC_URL="${PUBLIC_URL:-$DEFAULT_PUBLIC_URL}"
echo "==> environment: $DEPLOY_ENV (container $CONTAINER, 127.0.0.1:$PORT)"

cd "$APP_DIR"
if [ -n "$REF" ]; then
  git fetch --tags --quiet origin
  git checkout --quiet "$REF"
else
  git fetch --quiet origin
  git reset --hard --quiet origin/main
fi
SHA="$(git rev-parse --short HEAD)"
TAG="$(git describe --tags --exact-match 2>/dev/null || echo "$SHA")"
# Staging builds first and production reuses the SAME image for that tag: the
# artefact promoted is the one tested. FORCE_BUILD=1 rebuilds anyway.
if docker image inspect "$IMAGE:$TAG" >/dev/null 2>&1 && [ "${FORCE_BUILD:-0}" != "1" ]; then
  echo "==> reusing $IMAGE:$TAG for commit $SHA"
else
  echo "==> building $IMAGE:$TAG (commit $SHA)"
  # APP_VERSION is display-only and the shell renders its own "v" prefix.
  docker build -q --build-arg APP_VERSION="${TAG#v}" -t "$IMAGE:$TAG" -t "$IMAGE:latest" . >/dev/null
fi

if [ ! -f "$DATA_DIR/.env" ]; then
  echo "==> first run: creating $DATA_DIR/.env with a generated session secret"
  mkdir -p "$DATA_DIR/db"
  umask 077
  {
    echo "SESSION_SECRET=$(openssl rand -hex 32)"
    echo "NODE_ENV=production"
    echo "DATABASE_URL=file:/app/db/custom.db"
    echo "SITE_URL=$PUBLIC_URL"
  } >"$DATA_DIR/.env"
  # The Prisma schema has to exist before the container can report db:ok.
  (cd "$APP_DIR" && bun install --frozen-lockfile >/dev/null && \
    DATABASE_URL="file:$DATA_DIR/db/custom.db" bun run db:push >/dev/null)
fi

# One place for the container flags, so the rollback starts the previous image
# with exactly the same network, env, volume and security posture.
run_container() {
  local image="$1"
  docker run -d --name "$CONTAINER" \
    --restart unless-stopped \
    --network "$EDGE_NET" \
    --network-alias "$ALIAS" \
    --publish "127.0.0.1:$PORT:3000" \
    --env-file "$DATA_DIR/.env" \
    --volume "$DATA_DIR/db:/app/db" \
    --cap-drop ALL \
    --security-opt no-new-privileges \
    "$image" >/dev/null
}

wait_healthy() {
  local status=starting
  for _ in $(seq 1 30); do
    status="$(docker inspect --format '{{.State.Health.Status}}' "$CONTAINER" 2>/dev/null || echo starting)"
    [ "$status" = "healthy" ] && break
    sleep 2
  done
  echo "$status"
}

PREV_IMAGE="$(docker inspect --format '{{.Config.Image}}' "$CONTAINER" 2>/dev/null || true)"

rollback() {
  if [ -z "${PREV_IMAGE:-}" ]; then
    echo "!! no previous image to roll back to (first deploy of $DEPLOY_ENV)"
    return 0
  fi
  echo "==> rolling back to $PREV_IMAGE"
  docker stop -t 10 "$CONTAINER" >/dev/null 2>&1 || true
  docker rm "$CONTAINER" >/dev/null 2>&1 || true
  run_container "$PREV_IMAGE"
  echo "    rolled back; health: $(wait_healthy)"
}

echo "==> swapping the running $DEPLOY_ENV container"
docker stop -t 10 "$CONTAINER" >/dev/null 2>&1 || true
docker rm "$CONTAINER" >/dev/null 2>&1 || true
run_container "$IMAGE:$TAG"

echo "==> waiting for the container to report healthy"
status="$(wait_healthy)"
echo "    health: $status"
if [ "$status" != "healthy" ]; then
  echo "!! $IMAGE:$TAG never became healthy"
  rollback
  exit 1
fi

echo "==> smoke suite against $PUBLIC_URL"
SMOKE_ENV=()
[ "$DEPLOY_ENV" = "staging" ] && SMOKE_ENV=(SMOKE_INSECURE_HTTP=1)
if ! env "${SMOKE_ENV[@]}" bash scripts/ci-smoke.sh "$PUBLIC_URL"; then
  echo "!! smoke suite failed against $IMAGE:$TAG"
  rollback
  exit 1
fi

echo "==> done: $IMAGE:$TAG serving $DEPLOY_ENV at $PUBLIC_URL"
docker image prune -f --filter "until=168h" >/dev/null 2>&1 || true
