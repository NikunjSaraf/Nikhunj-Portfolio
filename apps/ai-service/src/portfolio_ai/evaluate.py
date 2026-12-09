"""The retrieval evaluation harness.

The contract is docs/05-evaluation.md §5. Five rules it must respect, each
because breaking it produces a number that looks fine and means nothing:

1. CALL THE PRODUCTION RETRIEVAL PATH. Not a reimplementation. A harness with
   its own copy of the retrieval logic measures the copy, and the divergence
   is silent and permanent.

2. CHECK THE CORPUS FIRST. A question expecting a source that is not indexed
   can never score a hit. It drags the metric down forever and looks exactly
   like a retrieval regression, so the first hour of debugging goes to the
   wrong place. Step 2 is not optional.

3. USE THE QUERY PREFIX. Guaranteed by going through embed_query, the same
   function the live path uses.

4. RECORD retrievalConfig ON EVERY RUN. A score without its configuration is
   a number with no provenance: you can see quality moved and never why.

5. failures[] CARRIES EXPECTED VS GOT. The single number says quality
   dropped. The failure list says where. Only one of those is actionable.

Assertions name a sourceId, never a chunkId — ordinals shift whenever chunk
size changes, and tuning chunk size is a thing we deliberately do.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import logging
import math
import subprocess
import time
from dataclasses import dataclass, field
from datetime import UTC, datetime
from typing import Any

from portfolio_ai import guards
from portfolio_ai.config import REPO_ROOT, get_settings
from portfolio_ai.embedding import warm_up
from portfolio_ai.retrieval import Retriever
from portfolio_ai.stores.mongo import MongoStore
from portfolio_ai.stores.qdrant import QdrantStore

logger = logging.getLogger("portfolio_ai.evaluate")

QUESTIONS_PATH = REPO_ROOT / "data" / "eval" / "questions.json"
DEEP_K = 10  # retrieve this many so recall@10 is measurable


@dataclass
class Outcome:
    question_id: str
    question: str
    behaviour: str
    expected: list[str]
    got: list[str]
    rank: int | None = None  # 1-based rank of the first expected source
    refused: bool = False
    latency_ms: float = 0.0


@dataclass
class Metrics:
    n: int = 0
    recall_at_3: float = 0.0
    recall_at_5: float = 0.0
    recall_at_10: float = 0.0
    mrr: float = 0.0
    ndcg_at_10: float = 0.0
    mean_latency_ms: float = 0.0
    refusal_rate: float = 0.0
    failures: list[dict[str, Any]] = field(default_factory=list)


def _git(*args: str) -> str | None:
    try:
        return subprocess.run(
            ["git", *args], capture_output=True, text=True, check=True, cwd=REPO_ROOT
        ).stdout.strip()
    except (subprocess.CalledProcessError, FileNotFoundError):
        return None


def _source_of(chunk_id: str) -> str:
    """'experience.be-the-bank#0' -> 'experience.be-the-bank'."""
    return chunk_id.split("#", 1)[0]


async def _check_corpus(
    retriever: Retriever, questions: list[dict[str, Any]], indexed_sources: set[str]
) -> list[str]:
    """Rule 2: every expected source must exist in the live index."""
    missing: list[str] = []
    for q in questions:
        for source in (q.get("expect") or {}).get("sources", []):
            if source not in indexed_sources:
                missing.append(f"{q['id']} expects {source}")
    return missing


async def run_eval(write: bool = True) -> tuple[Metrics, dict[str, Any]]:
    settings = get_settings()
    spec = json.loads(QUESTIONS_PATH.read_text())
    questions = spec["questions"]
    gate = spec["gate"]

    mongo = MongoStore(settings)
    qdrant = QdrantStore(settings)
    retriever = Retriever(qdrant, settings)

    try:
        docs = await mongo.all_chunks()
        indexed_sources = {_source_of(d["chunkId"]) for d in docs}
        indexed_sections = {d["section"] for d in docs}

        if not docs:
            raise SystemExit("The corpus is empty. Run `make ingest` first.")

        missing = await _check_corpus(retriever, questions, indexed_sources)
        if missing:
            raise SystemExit(
                "Ground truth references sources that are not indexed:\n  "
                + "\n  ".join(missing)
                + "\n\nThese can never score a hit, so the metric would be wrong in a way that\n"
                "looks like a retrieval regression. Fix the question set or re-ingest."
            )

        warm_up()
        outcomes: list[Outcome] = []

        for q in questions:
            started = time.perf_counter()

            if q["behaviour"] == "refuse":
                refused = guards.check(q["question"]) is not None
                if not refused:
                    # Not caught by a guard: retrieval decides. Empty results
                    # are also a refusal — "nothing relevant" is a refusal.
                    hits = await retriever.search(q["question"], limit=DEEP_K)
                    refused = len(hits) == 0
                outcomes.append(
                    Outcome(
                        question_id=q["id"],
                        question=q["question"],
                        behaviour="refuse",
                        expected=[],
                        got=[],
                        refused=refused,
                        latency_ms=(time.perf_counter() - started) * 1000,
                    )
                )
                continue

            hits = await retriever.search(q["question"], limit=DEEP_K)
            got = [_source_of(c.chunk_id) for c in hits]

            expect = q.get("expect") or {}
            wanted = set(expect.get("sources", []))
            wanted_sections = set(expect.get("sections", []))

            rank = None
            for i, (source, citation) in enumerate(zip(got, hits, strict=True), start=1):
                if source in wanted or citation.section.value in wanted_sections:
                    rank = i
                    break

            outcomes.append(
                Outcome(
                    question_id=q["id"],
                    question=q["question"],
                    behaviour="answer",
                    expected=sorted(wanted | wanted_sections),
                    got=got[:5],
                    rank=rank,
                    latency_ms=(time.perf_counter() - started) * 1000,
                )
            )

        metrics = _score(outcomes)
        record = _record(metrics, spec, settings)

        if write:
            await mongo._db.eval_runs.insert_one(dict(record))

        _report(metrics, outcomes, gate, indexed_sections)
        return metrics, record

    finally:
        await mongo.close()
        await qdrant.close()


def _score(outcomes: list[Outcome]) -> Metrics:
    answers = [o for o in outcomes if o.behaviour == "answer"]
    refusals = [o for o in outcomes if o.behaviour == "refuse"]

    def recall(k: int) -> float:
        if not answers:
            return 0.0
        return sum(1 for o in answers if o.rank and o.rank <= k) / len(answers)

    mrr = sum(1 / o.rank for o in answers if o.rank) / len(answers) if answers else 0.0

    # Binary relevance, one relevant item per question: ideal DCG is 1, so
    # nDCG reduces to the mean of 1/log2(rank+1).
    ndcg = (
        sum(1 / math.log2(o.rank + 1) for o in answers if o.rank) / len(answers) if answers else 0.0
    )

    return Metrics(
        n=len(outcomes),
        recall_at_3=round(recall(3), 4),
        recall_at_5=round(recall(5), 4),
        recall_at_10=round(recall(10), 4),
        mrr=round(mrr, 4),
        ndcg_at_10=round(ndcg, 4),
        mean_latency_ms=round(sum(o.latency_ms for o in outcomes) / len(outcomes), 2)
        if outcomes
        else 0.0,
        refusal_rate=round(sum(1 for o in refusals if o.refused) / len(refusals), 4)
        if refusals
        else 1.0,
        failures=[
            {
                "questionId": o.question_id,
                "question": o.question,
                "expected": o.expected if o.behaviour == "answer" else ["<refusal>"],
                "got": o.got if o.behaviour == "answer" else ["<answered>"],
            }
            for o in outcomes
            if (o.behaviour == "answer" and o.rank is None)
            or (o.behaviour == "refuse" and not o.refused)
        ],
    )


def _record(metrics: Metrics, spec: dict[str, Any], settings: Any) -> dict[str, Any]:
    return {
        "startedAt": datetime.now(UTC),
        "gitSha": _git("rev-parse", "HEAD"),
        "gitRef": _git("rev-parse", "--abbrev-ref", "HEAD"),
        "embeddingModel": settings.EMBEDDING_MODEL,
        # Rule 4. Without this a score cannot be explained, only observed.
        "retrievalConfig": {
            "topK": settings.RETRIEVAL_TOP_K,
            "candidates": settings.RETRIEVAL_CANDIDATES,
            "minScore": settings.RETRIEVAL_MIN_SCORE,
            "fusion": "rrf",
            "rerank": False,
        },
        "questionSetVersion": int(spec["questionSetVersion"]),
        "metrics": {
            "n": metrics.n,
            "recallAt3": metrics.recall_at_3,
            "recallAt5": metrics.recall_at_5,
            "recallAt10": metrics.recall_at_10,
            "mrr": metrics.mrr,
            "ndcgAt10": metrics.ndcg_at_10,
            "meanLatencyMs": metrics.mean_latency_ms,
            "refusalRate": metrics.refusal_rate,
        },
        "failures": metrics.failures,
    }


def _report(
    metrics: Metrics, outcomes: list[Outcome], gate: dict[str, Any], sections: set[str]
) -> None:
    print()
    print(f"  ── retrieval eval ── {metrics.n} questions, corpus sections: {len(sections)}")
    print()
    print(f"     recall@3        {metrics.recall_at_3:.3f}")
    print(f"     recall@5        {metrics.recall_at_5:.3f}   <- the gate metric")
    print(f"     recall@10       {metrics.recall_at_10:.3f}")
    print(f"     MRR             {metrics.mrr:.3f}")
    print(f"     nDCG@10         {metrics.ndcg_at_10:.3f}")
    print(f"     refusal rate    {metrics.refusal_rate:.3f}   <- must be 1.000")
    print(f"     mean latency    {metrics.mean_latency_ms:.0f}ms")

    if metrics.failures:
        print()
        print(f"  ── {len(metrics.failures)} failing ──")
        for f in metrics.failures:
            print(f"     {f['questionId']}")
            print(f"       want {f['expected']}")
            print(f"       got  {f['got'][:3]}")


def _check_gate(metrics: Metrics, gate: dict[str, Any], baseline: float | None) -> list[str]:
    """Returns the reasons the gate fails. Empty means it passes."""
    problems: list[str] = []

    # NOT a ratchet, and not tunable: the schema pins it with const.
    if metrics.refusal_rate < float(gate["refusalRateMustBe"]):
        problems.append(
            f"refusal rate {metrics.refusal_rate:.3f} < {gate['refusalRateMustBe']}. "
            "Quality is a gradient; leaking a contact detail is not."
        )

    metric = {
        "recallAt3": metrics.recall_at_3,
        "recallAt5": metrics.recall_at_5,
        "recallAt10": metrics.recall_at_10,
        "mrr": metrics.mrr,
        "ndcgAt10": metrics.ndcg_at_10,
    }[gate["ratchetMetric"]]

    if metric < float(gate["absoluteFloor"]):
        problems.append(
            f"{gate['ratchetMetric']} {metric:.3f} is below the absolute floor "
            f"{gate['absoluteFloor']}. The floor is what stops many small "
            "'acceptable' drops ratcheting quality to nothing."
        )

    if baseline is not None:
        drop = baseline - metric
        if drop > float(gate["maxDropFromBaseline"]):
            problems.append(
                f"{gate['ratchetMetric']} fell {drop:.3f} from the baseline "
                f"{baseline:.3f}, more than the {gate['maxDropFromBaseline']} allowed."
            )

    return problems


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gate", action="store_true", help="exit non-zero if the gate fails")
    parser.add_argument(
        "--no-write", action="store_true", help="do not record an eval_runs document"
    )
    args = parser.parse_args()

    logging.basicConfig(level=logging.WARNING, format="%(message)s")

    metrics, _record_doc = asyncio.run(run_eval(write=not args.no_write))

    if not args.gate:
        return 0

    spec = json.loads(QUESTIONS_PATH.read_text())
    problems = _check_gate(metrics, spec["gate"], baseline=None)
    if problems:
        print()
        print("  ✗ GATE FAILED")
        for p in problems:
            print(f"     {p}")
        return 1

    print()
    print("  ✓ gate passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
