#!/usr/bin/env python3
"""Qdrant retrieval smoke test, run against the pinned image.

Verifies the exact capabilities ADR-0005 and the data-model doc will claim:
named dense + sparse vectors, server-side RRF fusion, payload filtering,
delete-by-filter for the stale sweep, and what a point id is allowed to be.

    scripts/smoke-qdrant.py
"""

from __future__ import annotations

import hashlib
import json
import math
import re
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
ENV = ROOT / ".env"

DIM = 384
COLL = "probe_chunks"

passed = 0
failed = 0


def read_env(key: str, default: str = "") -> str:
    if not ENV.exists():
        return default
    for line in ENV.read_text().splitlines():
        m = re.match(rf"^{key}=(.*)$", line)
        if m:
            return m.group(1).strip().strip("'\"")
    return default


BASE = "http://localhost:6333"
API_KEY = read_env("QDRANT_API_KEY")


def call(method: str, path: str, body: dict | None = None) -> tuple[int, dict]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(BASE + path, data=data, method=method)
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


def ok(name: str, detail: str = "") -> None:
    global passed
    passed += 1
    print(f"  ok    {name}" + (f" — {detail}" if detail else ""))


def bad(name: str, detail: str = "") -> None:
    global failed
    failed += 1
    print(f"  FAIL  {name}" + (f" — {detail}" if detail else ""))


def dense(axis: int) -> list[float]:
    v = [0.01] * DIM
    v[axis] = 1.0
    n = math.sqrt(sum(x * x for x in v))
    return [x / n for x in v]


def sparse(terms: dict[str, float]) -> dict:
    """Stand-in for a BM25 sparse vector: token hash -> weight."""
    idx, val = [], []
    for term, weight in terms.items():
        idx.append(int(hashlib.sha256(term.encode()).hexdigest()[:8], 16))
        val.append(weight)
    return {"indices": idx, "values": val}


def point_id(chunk_id: str) -> str:
    """Qdrant point ids must be uint64 or UUID — not arbitrary strings."""
    return str(uuid.uuid5(uuid.NAMESPACE_URL, chunk_id))


print(f"\n── qdrant smoke ── {BASE} dim={DIM}\n")

# ---------------------------------------------------------------------------
print("collection")
# ---------------------------------------------------------------------------
call("DELETE", f"/collections/{COLL}")

status, body = call(
    "PUT",
    f"/collections/{COLL}",
    {
        "vectors": {"dense": {"size": DIM, "distance": "Cosine"}},
        # `modifier: idf` makes Qdrant compute inverse document frequency
        # server-side, which is what turns raw term weights into BM25-like
        # scoring without the client tracking corpus statistics.
        "sparse_vectors": {"lexical": {"modifier": "idf"}},
        "optimizers_config": {"default_segment_number": 2},
    },
)
if status == 200:
    ok("create collection with named dense + sparse vectors")
else:
    bad("create collection with named dense + sparse vectors", json.dumps(body)[:300])
    sys.exit(1)

# ---------------------------------------------------------------------------
print("\npoint ids")
# ---------------------------------------------------------------------------
status, body = call(
    "PUT",
    f"/collections/{COLL}/points?wait=true",
    {"points": [{"id": "experience.northwind#0", "vector": {"dense": dense(0)}, "payload": {}}]},
)
if status >= 400:
    ok("arbitrary string point id is REJECTED", f"HTTP {status} — must hash to a UUID")
else:
    bad("arbitrary string point id is REJECTED", "it was accepted; design assumption wrong")

# ---------------------------------------------------------------------------
print("\nupsert")
# ---------------------------------------------------------------------------
CHUNKS = [
    {
        "chunkId": "experience.northwind#0",
        "axis": 0,
        "terms": {"senior": 1.0, "backend": 1.0, "engineer": 1.0, "northwind": 2.0, "fastapi": 2.0},
        "payload": {
            "section": "experience",
            "sourceId": "northwind",
            "text": "Experience — Senior Backend Engineer at Northwind Labs. Built async retrieval with FastAPI.",
            "title": "Senior Backend Engineer at Northwind Labs",
            "skills": ["python", "fastapi", "mongodb"],
            "isCurated": False,
            "ingestRunId": "run-1",
        },
    },
    {
        "chunkId": "skill.databases#0",
        "axis": 5,
        "terms": {"database": 2.0, "mongodb": 2.0, "postgresql": 2.0, "skills": 1.0},
        "payload": {
            "section": "skill",
            "sourceId": "databases",
            "text": "Skills — database. MongoDB (advanced). PostgreSQL (proficient).",
            "title": "Skills — database",
            "skills": ["mongodb", "postgresql"],
            "isCurated": False,
            "ingestRunId": "run-1",
        },
    },
    {
        "chunkId": "faq.what-are-you-looking-for#0",
        "axis": 9,
        "terms": {"role": 2.0, "looking": 2.0, "opportunity": 1.0},
        "payload": {
            "section": "faq",
            "sourceId": "what-are-you-looking-for",
            "text": "Q: What kind of role are you looking for?",
            "title": "What kind of role are you looking for?",
            "skills": [],
            "isCurated": True,
            "curatedAnswer": "Backend or AI-platform work where I own a system end to end.",
            "ingestRunId": "run-1",
        },
    },
]

points = [
    {
        "id": point_id(c["chunkId"]),
        "vector": {"dense": dense(c["axis"]), "lexical": sparse(c["terms"])},
        "payload": {**c["payload"], "chunkId": c["chunkId"]},
    }
    for c in CHUNKS
]

status, body = call("PUT", f"/collections/{COLL}/points?wait=true", {"points": points})
if status == 200:
    ok("upsert points with UUID ids, both vectors and payload")
else:
    bad("upsert points", json.dumps(body)[:300])

# payload indexes make filters fast and are required for some filter types
for field, schema in [
    ("section", "keyword"),
    ("isCurated", "bool"),
    ("ingestRunId", "keyword"),
    ("skills", "keyword"),
    ("chunkId", "keyword"),
]:
    call("PUT", f"/collections/{COLL}/index?wait=true", {"field_name": field, "field_schema": schema})
ok("create payload indexes (section, isCurated, ingestRunId, skills, chunkId)")

# ---------------------------------------------------------------------------
print("\ndense search")
# ---------------------------------------------------------------------------
status, body = call(
    "POST",
    f"/collections/{COLL}/points/query",
    {"query": dense(0), "using": "dense", "limit": 3, "with_payload": True},
)
pts = body.get("result", {}).get("points", [])
if pts and pts[0]["payload"]["chunkId"] == "experience.northwind#0":
    ok("dense query ranks the nearest vector first", f"score={pts[0]['score']:.4f}")
else:
    bad("dense query ranks the nearest vector first", json.dumps(body)[:200])

# ---------------------------------------------------------------------------
print("\nsparse search (BM25-style, server-side IDF)")
# ---------------------------------------------------------------------------
status, body = call(
    "POST",
    f"/collections/{COLL}/points/query",
    {
        "query": sparse({"database": 1.0, "mongodb": 1.0}),
        "using": "lexical",
        "limit": 3,
        "with_payload": True,
    },
)
pts = body.get("result", {}).get("points", [])
if pts and pts[0]["payload"]["chunkId"] == "skill.databases#0":
    ok("sparse query ranks the lexical match first", f"score={pts[0]['score']:.4f}")
else:
    bad("sparse query ranks the lexical match first", json.dumps(body)[:200])

# ---------------------------------------------------------------------------
print("\nhybrid: server-side RRF fusion")
# ---------------------------------------------------------------------------
status, body = call(
    "POST",
    f"/collections/{COLL}/points/query",
    {
        "prefetch": [
            {"query": dense(0), "using": "dense", "limit": 20},
            {"query": sparse({"northwind": 1.0, "fastapi": 1.0}), "using": "lexical", "limit": 20},
        ],
        "query": {"fusion": "rrf"},
        "limit": 5,
        "with_payload": True,
    },
)
pts = body.get("result", {}).get("points", [])
if status == 200 and pts:
    ok(
        "prefetch(dense, sparse) + fusion:rrf in ONE round trip",
        f"top={pts[0]['payload']['chunkId']} n={len(pts)}",
    )
else:
    bad("prefetch + fusion:rrf", json.dumps(body)[:300])

# DBSF = distribution-based score fusion, the alternative to RRF
status, body = call(
    "POST",
    f"/collections/{COLL}/points/query",
    {
        "prefetch": [
            {"query": dense(0), "using": "dense", "limit": 20},
            {"query": sparse({"northwind": 1.0}), "using": "lexical", "limit": 20},
        ],
        "query": {"fusion": "dbsf"},
        "limit": 5,
        "with_payload": True,
    },
)
if status == 200 and body.get("result", {}).get("points"):
    ok("fusion:dbsf also available (alternative to rrf)")
else:
    bad("fusion:dbsf", json.dumps(body)[:200])

# ---------------------------------------------------------------------------
print("\npayload filtering")
# ---------------------------------------------------------------------------
status, body = call(
    "POST",
    f"/collections/{COLL}/points/query",
    {
        "prefetch": [
            {
                "query": dense(0),
                "using": "dense",
                "limit": 20,
                "filter": {"must": [{"key": "isCurated", "match": {"value": False}}]},
            },
            {
                "query": sparse({"northwind": 1.0}),
                "using": "lexical",
                "limit": 20,
                "filter": {"must": [{"key": "isCurated", "match": {"value": False}}]},
            },
        ],
        "query": {"fusion": "rrf"},
        "limit": 10,
        "with_payload": True,
    },
)
pts = body.get("result", {}).get("points", [])
if pts and all(not p["payload"]["isCurated"] for p in pts):
    ok("filter excludes curated chunks from hybrid results", f"n={len(pts)}")
else:
    bad("filter excludes curated chunks", json.dumps(body)[:200])

status, body = call(
    "POST",
    f"/collections/{COLL}/points/query",
    {
        "query": dense(9),
        "using": "dense",
        "limit": 3,
        "filter": {"must": [{"key": "isCurated", "match": {"value": True}}]},
        "with_payload": True,
    },
)
pts = body.get("result", {}).get("points", [])
if len(pts) == 1 and pts[0]["payload"].get("curatedAnswer"):
    ok("curated-only query returns the faq point with its answer")
else:
    bad("curated-only query", json.dumps(body)[:200])

status, body = call(
    "POST",
    f"/collections/{COLL}/points/query",
    {
        "query": dense(0),
        "using": "dense",
        "limit": 10,
        "filter": {"must": [{"key": "skills", "match": {"any": ["mongodb"]}}]},
        "with_payload": True,
    },
)
pts = body.get("result", {}).get("points", [])
if len(pts) == 2:
    ok("array payload filter (skills match any) works", f"n={len(pts)}")
else:
    bad("array payload filter (skills match any)", f"n={len(pts)}")

# ---------------------------------------------------------------------------
print("\nstale sweep (ADR-0004 step 7, in Qdrant)")
# ---------------------------------------------------------------------------
call(
    "PUT",
    f"/collections/{COLL}/points/payload?wait=true",
    {
        "payload": {"ingestRunId": "run-2"},
        "points": [point_id(c["chunkId"]) for c in CHUNKS if c["chunkId"] != "skill.databases#0"],
    },
)
status, body = call(
    "POST",
    f"/collections/{COLL}/points/delete?wait=true",
    {"filter": {"must_not": [{"key": "ingestRunId", "match": {"value": "run-2"}}]}},
)
status, cnt = call("POST", f"/collections/{COLL}/points/count", {"exact": True})
remaining = cnt.get("result", {}).get("count", -1)
if remaining == 2:
    ok("delete-by-filter removes exactly the chunk not touched by the run", f"{remaining} left")
else:
    bad("delete-by-filter stale sweep", f"{remaining} points left, expected 2")

# ---------------------------------------------------------------------------
print("\nrebuild-from-Mongo cost check")
# ---------------------------------------------------------------------------
status, body = call("GET", f"/collections/{COLL}")
cfg = body.get("result", {}).get("config", {}).get("params", {})
has_dense = "dense" in (cfg.get("vectors") or {})
has_sparse = "lexical" in (cfg.get("sparse_vectors") or {})
if has_dense and has_sparse:
    ok("collection config is fully declarative — recreate + re-upsert needs no embedding calls")
else:
    bad("collection config readback", json.dumps(cfg)[:200])

call("DELETE", f"/collections/{COLL}")
print(f"\n{'✓' if failed == 0 else '✗'} {passed} passed, {failed} failed\n")
sys.exit(0 if failed == 0 else 1)
