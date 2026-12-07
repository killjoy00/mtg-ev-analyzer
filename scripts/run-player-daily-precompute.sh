#!/usr/bin/env bash
# Shared scheduled and protected QA entrypoint; no credential discovery.
set -euo pipefail
if [[ "${PACK1_PLAYER_DAILY_PRECOMPUTE:-}" != 1 || -z "${DATABASE_URL:-}" ]]; then
  echo 'Explicit precompute enablement and a private connection are required.' >&2
  exit 1
fi
day="${1:---refresh}"
if [[ "$day" == --verify ]]; then
  exec node scripts/packone-materialize-player-daily.mjs --verify --read-only
fi
if [[ "$day" != --refresh && ! "$day" =~ ^[0-9]{4}-[0-9]{2}-[0-9]{2}$ ]]; then
  echo 'Invalid player Daily serving date.' >&2
  exit 1
fi
exec node scripts/packone-materialize-player-daily.mjs "$day" --write
