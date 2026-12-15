#!/bin/sh
# Install and start this project's loopback verification edge on the box.
#
#   ./deploy/edge/provision.sh              # install from this checkout
#   INSTALL_DIR=/srv/astrolabe-edge ./deploy/edge/provision.sh
#
# ── What it does, and why each step is here ───────────────────────────────────
#
#   1. COPIES THE EDGE INTO ITS OWN DIRECTORY. The application stack is
#      deployed by `scripts/deploy-vps.sh` from the checkout; the edge is
#      deployed from here, into a directory of its own, so that an
#      application deploy can never tear down the edge (and an edge deploy
#      can never touch the application).
#
#   2. STARTS IT AND WAITS FOR HEALTH. `docker compose up -d` returns before
#      the container is serving.
#
#   3. VERIFIES IT ANSWERS, ON THE LOOPBACK PORT. The public edge on this host
#      is Traefik (see Caddyfile); this Caddy is the pre-cutover check. The
#      check sends the Host header the block matches on.
#
# It used to compare nginx front-door map files against this edge's ports.
# That front door belonged to another host and those files no longer exist
# here, so the comparison was checking a machine that is not this one.
set -eu

SRC="$(cd "$(dirname "$0")" && pwd)"
INSTALL_DIR="${INSTALL_DIR:-$HOME/astrolabe-edge}"
NAME="astrolabe.svalley.tech"
HTTP_PORT=8082

# ── 1. install ────────────────────────────────────────────────────────────────
mkdir -p "$INSTALL_DIR"
cp "$SRC/Caddyfile" "$INSTALL_DIR/Caddyfile"
cp "$SRC/compose.yaml" "$INSTALL_DIR/compose.yaml"

cd "$INSTALL_DIR"

# ── 2. start and wait ─────────────────────────────────────────────────────────
docker compose -f compose.yaml up -d

status=""
for _ in $(seq 1 30); do
	status="$(docker inspect --format '{{.State.Health.Status}}' astrolabe-edge-caddy-1 2>/dev/null || echo starting)"
	[ "$status" = "healthy" ] && break
	sleep 2
done
echo "    health: $status"
[ "$status" = "healthy" ] || {
	echo "the edge did not become healthy" >&2
	exit 1
}

# ── 3. verify it serves ───────────────────────────────────────────────────────
code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 20 \
	-H "Host: $NAME" "http://127.0.0.1:$HTTP_PORT/" || echo 000)"
echo "    $NAME on $HTTP_PORT (loopback) -> $code"
[ "$code" != "000" ] || {
	echo "the edge does not answer on its loopback port" >&2
	exit 1
}

echo "==> the edge is serving $NAME on 127.0.0.1:$HTTP_PORT"
echo "    public traffic is served by the host's Traefik edge, not by this container."
