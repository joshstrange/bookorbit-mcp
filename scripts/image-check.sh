#!/usr/bin/env bash
# Check a built container image on this machine's platform, without a BookOrbit
# server: pdf.js's native canvas loads, and HTTP mode answers /health and
# tools/list. Usage: scripts/image-check.sh <image>
set -euo pipefail

image=${1:?usage: scripts/image-check.sh <image>}

# @napi-rs/canvas is a per-platform optional dependency. pdf.js takes its
# DOMMatrix from it, and only warns when it is missing.
docker run --rm "$image" node --import pdfjs-dist/legacy/build/pdf.mjs --eval 'new DOMMatrix()'
echo "canvas: ok"

container=$(docker run --detach --publish 127.0.0.1::8000 \
  --env BOOKORBIT_URL=https://bookorbit.invalid \
  --env "BOOKORBIT_API_KEY=bok_$(printf 'x%.0s' {1..49})" \
  "$image")
trap 'docker rm --force "$container" >/dev/null' EXIT

base="http://$(docker port "$container" 8000/tcp | head -n 1)"
if ! curl --fail --silent --show-error --max-time 5 --retry 20 --retry-delay 1 \
  --retry-all-errors --output /dev/null "$base/health"; then
  docker logs "$container" >&2
  exit 1
fi
echo "health: ok"

curl --fail --silent --show-error --max-time 10 \
  --header 'Content-Type: application/json' \
  --header 'Accept: application/json, text/event-stream' \
  --data '{"jsonrpc":"2.0","id":1,"method":"tools/list"}' "$base/mcp" |
  jq --exit-status '[.result.tools[].name] | index("get_book_text") != null' >/dev/null
echo "tools/list: ok"
