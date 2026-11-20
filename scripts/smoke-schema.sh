#!/usr/bin/env bash
# =============================================================================
# Run the schema smoke test against the dev stack.
#
#   make smoke
#   scripts/smoke-schema.sh
#
# Proves the validators reject bad documents and that BOTH search indexes
# return the results the retrieval design assumes. Writes throwaway documents
# and deletes them at the end.
# =============================================================================
set -euo pipefail

cd "$(dirname "$0")/.."

ENV_FILE=.env
SERVICE=mongo
COMPOSE=(docker compose -f compose.yaml -f compose.dev.yaml)

if [[ ! -f $ENV_FILE ]]; then
  echo "error: $ENV_FILE not found. Run 'make env' first." >&2
  exit 1
fi

read_env() {
  sed -n "s/^$1=//p" "$ENV_FILE" | head -1 | sed -e "s/^['\"]//" -e "s/['\"]$//"
}

MONGO_USER=$(read_env MONGO_ROOT_USERNAME)
MONGO_PASS=$(read_env MONGO_ROOT_PASSWORD)
MONGO_DB=$(read_env MONGO_DB)
EMBEDDING_DIMENSIONS=$(read_env EMBEDDING_DIMENSIONS)

: "${MONGO_USER:?MONGO_ROOT_USERNAME missing from .env}"
: "${MONGO_PASS:?MONGO_ROOT_PASSWORD missing from .env}"
: "${MONGO_DB:=portfolio}"
: "${EMBEDDING_DIMENSIONS:=384}"

"${COMPOSE[@]}" cp scripts/smoke-schema.js "$SERVICE:/tmp/smoke-schema.js"

"${COMPOSE[@]}" exec -T \
  -e MONGO_DB="$MONGO_DB" \
  -e EMBEDDING_DIMENSIONS="$EMBEDDING_DIMENSIONS" \
  "$SERVICE" \
  mongosh --quiet \
    -u "$MONGO_USER" -p "$MONGO_PASS" --authenticationDatabase admin \
    --file /tmp/smoke-schema.js
