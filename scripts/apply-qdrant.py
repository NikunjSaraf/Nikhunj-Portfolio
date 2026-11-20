#!/usr/bin/env python3
"""Create or update the Qdrant collection that backs retrieval.

    make schema          # runs this plus the Mongo half
    scripts/apply-qdrant.py
    scripts/apply-qdrant.py --recreate   # drop and rebuild (DESTROYS the index)

Idempotent. Safe to run on every deploy.

Qdrant holds DERIVED data only. Every point here can be rebuilt from the Mongo
`chunks` collection without a single embedding call, because chunks keep their
vectors in Mongo too. `--recreate` is therefore cheap: drop, recreate, re-upsert
from Mongo. See ADR-0005.
"""

from __future__ import annotations

import argparse
import json
import re
import sys
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENV = ROOT / ".env"


def read_env(key: str, default: str = "") -> str:
    if ENV.exists():
        for line in ENV.read_text().splitlines():
            m = re.match(rf"^{re.escape(key)}=(.*)$", line)
            if m:
                return m.group(1).strip().strip("'\"")
    return default


# Inside Compose the host is `qdrant`; from the developer's machine it is
# localhost. Default to localhost since this script runs on the host.
QDRANT_URL = read_env("QDRANT_URL", "http://localhost:6333").replace("//qdrant:", "//localhost:")
API_KEY = read_env("QDRANT_API_KEY")
COLLECTION = read_env("QDRANT_COLLECTION", "portfolio_chunks")
DIM = int(read_env("EMBEDDING_DIMENSIONS", "384"))

# Payload fields that are filtered on. An unindexed payload filter still works
# but degrades to a full scan; at this corpus size it would not matter, but the
# index is free and the habit is right.
PAYLOAD_INDEXES: list[tuple[str, str]] = [
    ("chunkId", "keyword"),  # the real identity; the point id is a UUID of it
    ("sourceId", "keyword"),
    ("section", "keyword"),
    ("isCurated", "bool"),
    ("ingestRunId", "keyword"),  # drives the stale sweep
    ("skills", "keyword"),
    ("tags", "keyword"),
]

COLLECTION_CONFIG = {
    "vectors": {
        # Named explicitly rather than using the unnamed default vector: adding
        # a second vector later to an unnamed collection means a full rebuild.
        "dense": {
            "size": DIM,
            "distance": "Cosine",  # bge embeddings are normalised; cosine is what it was trained for
            "on_disk": False,  # the whole index is ~1MB; keep it in memory
        }
    },
    "sparse_vectors": {
        # `modifier: idf` makes Qdrant compute inverse document frequency
        # server-side, turning raw term weights into BM25-style scoring without
        # the client having to track corpus statistics.
        "lexical": {"modifier": "idf"}
    },
    "optimizers_config": {"default_segment_number": 2},
}


def call(method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(QDRANT_URL + path, data=data, method=method)
    req.add_header("Content-Type", "application/json")
    if API_KEY:
        req.add_header("api-key", API_KEY)
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            raw = r.read()
            try:
                return r.status, json.loads(raw or b"{}")
            except json.JSONDecodeError:
                # /readyz and /healthz answer in plain text, not JSON.
                return r.status, {"raw": raw.decode(errors="replace")}
    except urllib.error.HTTPError as e:
        raw = e.read().decode()
        try:
            return e.code, json.loads(raw)
        except json.JSONDecodeError:
            return e.code, {"raw": raw}
    except urllib.error.URLError as e:
        print(f"error: cannot reach Qdrant at {QDRANT_URL} — {e.reason}", file=sys.stderr)
        print("       is the stack up?  make up", file=sys.stderr)
        sys.exit(1)


def main() -> int:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument(
        "--recreate",
        action="store_true",
        help="drop the collection first (destroys the index; rebuild with `make ingest`)",
    )
    args = ap.parse_args()

    print(f"\n── qdrant ── {QDRANT_URL} collection={COLLECTION} dim={DIM}\n")

    status, _ = call("GET", "/readyz")
    if status != 200:
        print(f"  ! Qdrant is not ready (HTTP {status})", file=sys.stderr)
        return 1

    if args.recreate:
        call("DELETE", f"/collections/{COLLECTION}")
        print(f"  - dropped collection   {COLLECTION}")

    status, body = call("GET", f"/collections/{COLLECTION}")
    exists = status == 200

    if exists:
        params = body["result"]["config"]["params"]
        current = params.get("vectors", {}).get("dense", {}).get("size")
        if current != DIM:
            print(
                f"  ! dimension mismatch: collection has {current}, config wants {DIM}.\n"
                f"    Vectors from different models are not comparable. Re-run with\n"
                f"    --recreate, then `make ingest` to rebuild from Mongo.",
                file=sys.stderr,
            )
            return 1
        if "lexical" not in (params.get("sparse_vectors") or {}):
            print(
                "  ! collection has no `lexical` sparse vector — it predates hybrid\n"
                "    retrieval. Re-run with --recreate.",
                file=sys.stderr,
            )
            return 1
        print(f"  = collection exists    {COLLECTION} (dense {DIM} cosine + sparse lexical)")
    else:
        status, body = call("PUT", f"/collections/{COLLECTION}", COLLECTION_CONFIG)
        if status != 200:
            print(f"  ! create failed: {json.dumps(body)[:300]}", file=sys.stderr)
            return 1
        print(f"  + created collection   {COLLECTION} (dense {DIM} cosine + sparse lexical)")

    for field, schema in PAYLOAD_INDEXES:
        status, body = call(
            "PUT",
            f"/collections/{COLLECTION}/index?wait=true",
            {"field_name": field, "field_schema": schema},
        )
        if status == 200:
            print(f"  = payload index        {field} ({schema})")
        else:
            print(f"  ! payload index {field}: {json.dumps(body)[:160]}", file=sys.stderr)
            return 1

    status, body = call("POST", f"/collections/{COLLECTION}/points/count", {"exact": True})
    count = body.get("result", {}).get("count", 0)
    print(f"\n✓ ready — {count} point(s) indexed")
    if count == 0:
        print("  the collection is empty; run `make ingest` to populate it")
    return 0


if __name__ == "__main__":
    sys.exit(main())
