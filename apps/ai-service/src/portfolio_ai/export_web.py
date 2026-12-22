"""
Embed the site's chunks and write them into the web bundle.

WHY THIS EXISTS
The portfolio has no deployed backend. Every free host either sleeps, or
deletes an idle database, and a portfolio is idle by nature — nobody visits
it daily. So retrieval runs in the visitor's browser instead, over vectors
computed here, at build time, by the same model the server would have used.

WHAT MAKES IT HONEST
The browser loads BAAI/bge-small-en-v1.5 through transformers.js with
`{ pooling: 'cls', normalize: true }`, which was measured against fastembed's
output at cosine 0.999998 — the same vectors, not an approximation. If that
config ever drifts, query and passage vectors stop sharing a space and every
answer silently degrades, so it is asserted in a test rather than trusted.

THE FAQ RULE
Half the corpus is hand-written Q&A. Embedding `question + long answer`
buries the question: "what do you do" scored 0.594 against its own
"Q: What do you do?" entry and ranked third. Embedding the question alone
takes that to 0.904 and first. So curated chunks embed their question; plain
passages embed title and body.
"""

from __future__ import annotations

import base64
import json
import struct
import sys
from pathlib import Path
from typing import Any

from portfolio_ai.config import Settings
from portfolio_ai.embedding import QUERY_PREFIX, embed_passages

# Read the defaults off the class rather than instantiating Settings, which
# requires MONGODB_URI, QDRANT_URL and an INTERNAL_API_KEY. This script talks
# to no database and runs at build time, often with none of them set.
EMBEDDING_MODEL: str = Settings.model_fields["EMBEDDING_MODEL"].default
EMBEDDING_DIMENSIONS: int = Settings.model_fields["EMBEDDING_DIMENSIONS"].default


def embed_text_for(chunk: dict[str, Any]) -> str:
    """The text that represents a chunk in vector space. See THE FAQ RULE."""
    if chunk.get("isCurated"):
        title: str = chunk["title"]
        return title.removeprefix("Q: ").strip()
    text: str = chunk["text"]
    return text


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: export_web <chunks.json> <out.ts>", file=sys.stderr)
        return 2

    chunks = json.loads(Path(sys.argv[1]).read_text())

    texts = [embed_text_for(c) for c in chunks]
    vectors = embed_passages(texts)

    dim = len(vectors[0])
    if dim != EMBEDDING_DIMENSIONS:
        print(
            f"dim mismatch: got {dim}, config says {EMBEDDING_DIMENSIONS}",
            file=sys.stderr,
        )
        return 1

    flat = [v for vec in vectors for v in vec]
    blob = base64.b64encode(struct.pack(f"<{len(flat)}f", *flat)).decode()

    ids = json.dumps([c["chunkId"] for c in chunks], indent=2)
    out = f"""// GENERATED FILE — do not edit by hand.
// Regenerate with: npm run build:vectors
//
// {len(chunks)} chunks embedded by {EMBEDDING_MODEL} at build time.
// The browser embeds the visitor's question with the same model and compares
// against these. See apps/ai-service/src/portfolio_ai/export_web.py.

export const EMBEDDING_MODEL = {json.dumps(EMBEDDING_MODEL)};
export const EMBEDDING_DIM = {dim};

/** Applied to QUERIES only, never to stored passages. */
export const QUERY_PREFIX = {json.dumps(QUERY_PREFIX)};

/** Chunk ids, in the same order as the vectors below. */
export const VECTOR_IDS: string[] = {ids};

/** {len(chunks)} x {dim} little-endian float32, L2-normalised, base64. */
export const VECTORS_B64 =
  {json.dumps(blob)};
"""
    dest = Path(sys.argv[2])
    dest.write_text(out)
    print(f"  {len(chunks)} vectors x {dim} dims -> {dest}")
    print(f"  payload: {len(blob) / 1024:.0f} KB base64 ({len(flat) * 4 / 1024:.0f} KB raw)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
