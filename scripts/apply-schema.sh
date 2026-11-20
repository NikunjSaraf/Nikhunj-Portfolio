#!/usr/bin/env bash
# =============================================================================
# Apply MongoDB collections, validators and search indexes to the dev stack.
#
#   make indexes
#   scripts/apply-schema.sh
#
# Reads credentials from .env without sourcing it (the connection string
# contains `&`, which a shell would treat as a background operator), copies the
# schema script into the container and runs it with `mongosh --file` so output
# is not interleaved with REPL prompts.
# =============================================================================
set -euo pipefail

cd "$(dirname "$0")/.."

ENV_FILE=.env
SCHEMA=infra/mongo/init/01-indexes.js
SERVICE=mongo
COMPOSE=(docker compose -f compose.yaml -f compose.dev.yaml)

if [[ ! -f $ENV_FILE ]]; then
  echo "error: $ENV_FILE not found. Run 'make env' first." >&2
  exit 1
fi

# Read one KEY=value from .env, stripping surrounding single or double quotes.
read_env() {
  sed -n "s/^$1=//p" "$ENV_FILE" | head -1 | sed -e "s/^['\"]//" -e "s/['\"]$//"
}

MONGO_USER=$(read_env MONGO_ROOT_USERNAME)
MONGO_PASS=$(read_env MONGO_ROOT_PASSWORD)
MONGO_DB=$(read_env MONGO_DB)
EMBEDDING_DIMENSIONS=$(read_env EMBEDDING_DIMENSIONS)
CONVERSATION_TTL_DAYS=$(read_env CONVERSATION_TTL_DAYS)

: "${MONGO_USER:?MONGO_ROOT_USERNAME missing from .env}"
: "${MONGO_PASS:?MONGO_ROOT_PASSWORD missing from .env}"
: "${MONGO_DB:=portfolio}"
: "${EMBEDDING_DIMENSIONS:=384}"
: "${CONVERSATION_TTL_DAYS:=90}"

"${COMPOSE[@]}" cp "$SCHEMA" "$SERVICE:/tmp/01-indexes.js"

"${COMPOSE[@]}" exec -T \
  -e MONGO_DB="$MONGO_DB" \
  -e EMBEDDING_DIMENSIONS="$EMBEDDING_DIMENSIONS" \
  -e CONVERSATION_TTL_DAYS="$CONVERSATION_TTL_DAYS" \
  "$SERVICE" \
  mongosh --quiet \
    -u "$MONGO_USER" -p "$MONGO_PASS" --authenticationDatabase admin \
    --file /tmp/01-indexes.js

# Search index builds are asynchronous. Block until both are queryable so a
# deploy never reports success while retrieval would still return nothing.
echo
echo "waiting for search indexes to become queryable..."
"${COMPOSE[@]}" exec -T "$SERVICE" \
  mongosh --quiet -u "$MONGO_USER" -p "$MONGO_PASS" --authenticationDatabase admin \
  --eval "
    const want = ['chunks_vector', 'chunks_text'];
    const coll = db.getSiblingDB('$MONGO_DB').chunks;
    for (let i = 0; i < 60; i++) {
      const idx = coll.aggregate([{ \$listSearchIndexes: {} }]).toArray();
      const ready = idx.filter((x) => x.queryable).map((x) => x.name);
      if (want.every((n) => ready.includes(n))) {
        idx.forEach((x) => print('  ' + x.name + '  ' + x.type + '  ' + x.status));
        print('ready');
        quit(0);
      }
      sleep(1000);
    }
    print('timed out waiting for: ' + want.join(', '));
    quit(1);
  "
