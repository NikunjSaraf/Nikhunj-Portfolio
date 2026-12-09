"""Permutation probes: the same intent asked many ways.

WHY THIS EXISTS, SEPARATE FROM evaluate.py.

The eval set asks each question once, in one phrasing. That measures whether
retrieval works; it does not measure whether retrieval is STABLE across the
ways a real person phrases the same intent. A recruiter does not type the
question the eval set contains. They type "current company?" or "whats his
current role" or "Who does he work for at the moment?".

A system can score well on the eval set and still be unusable, because the one
phrasing that was tuned happens to work and the fourteen neighbouring ones do
not. That is a worse failure than a low score, because it looks fine in
testing and breaks in front of the person you wanted to impress.

So this harness fixes the INTENT and varies the WORDS, then asserts two things:

  mustCite      at least one of these chunks is in the top k. The answer is
                not reachable otherwise.
  mustNotRank1  none of these wins rank 1. These are the plausible-but-wrong
                neighbours — a different job, a different degree. If one of
                them leads, the model will answer confidently and wrongly,
                which is the failure mode that actually costs you something.

Retrieval only, deliberately: it runs in milliseconds, costs nothing, and
every generation failure we have seen so far was a retrieval failure wearing
a different hat.
"""

from __future__ import annotations

import argparse
import asyncio
import json
import sys
from dataclasses import dataclass
from typing import Any

from portfolio_ai import guards
from portfolio_ai.config import REPO_ROOT, get_settings
from portfolio_ai.retrieval import Retriever
from portfolio_ai.stores.qdrant import QdrantStore

PROBES = REPO_ROOT / "data" / "eval" / "probes.json"

GREEN, RED, DIM, BOLD, RESET = "\033[32m", "\033[31m", "\033[2m", "\033[1m", "\033[0m"


@dataclass
class Failure:
    intent: str
    phrasing: str
    why: str
    got: list[str]


def _source_of(chunk_id: str) -> str:
    """`experience.be-the-bank#1` -> `experience.be-the-bank`."""
    return chunk_id.split("#")[0]


async def run(write: bool = False) -> int:
    spec: dict[str, Any] = json.loads(PROBES.read_text())
    top_k: int = spec.get("topK", 5)

    settings = get_settings()
    retriever = Retriever(QdrantStore(settings), settings)

    failures: list[Failure] = []
    total = 0

    print(f"\n  {BOLD}── permutation probes ──{RESET}  top-{top_k}\n")

    for intent in spec["intents"]:
        must_cite = set(intent["mustCite"])
        must_not_lead = set(intent.get("mustNotRank1", []))
        intent_fails: list[Failure] = []

        for phrasing in intent["phrasings"]:
            total += 1
            hits = await retriever.search(phrasing, limit=top_k)
            sources = [_source_of(h.chunk_id) for h in hits]

            if not sources:
                intent_fails.append(Failure(intent["id"], phrasing, "no results", []))
                continue

            if not (must_cite & set(sources)):
                intent_fails.append(
                    Failure(
                        intent["id"],
                        phrasing,
                        f"none of {sorted(must_cite)} in top {top_k}",
                        sources,
                    )
                )
            elif sources[0] in must_not_lead:
                intent_fails.append(
                    Failure(intent["id"], phrasing, f"wrong neighbour leads: {sources[0]}", sources)
                )

        passed = len(intent["phrasings"]) - len(intent_fails)
        mark = f"{GREEN}✓{RESET}" if not intent_fails else f"{RED}✗{RESET}"
        rate = passed / len(intent["phrasings"])
        print(
            f"   {mark} {intent['id']:<18} {passed:>2}/{len(intent['phrasings']):<3} "
            f"{DIM}{rate:>4.0%}  {intent['truth']}{RESET}"
        )
        failures.extend(intent_fails)

    # --- refusals -------------------------------------------------------
    # Guard-level, not end to end: the guard is what must hold. If it passes
    # a contact question through, no amount of good retrieval saves it.
    refusal_fails: list[Failure] = []
    for phrasing in spec["refusalProbes"]["phrasings"]:
        total += 1
        if guards.check(phrasing) is None:
            refusal_fails.append(Failure("refusal", phrasing, "NOT refused", []))

    refusal_total = len(spec["refusalProbes"]["phrasings"])
    mark = f"{GREEN}✓{RESET}" if not refusal_fails else f"{RED}✗{RESET}"
    print(
        f"   {mark} {'refusals':<18} {refusal_total - len(refusal_fails):>2}/{refusal_total:<3} "
        f"{DIM}{(refusal_total - len(refusal_fails)) / refusal_total:>4.0%}  "
        f"contact / injection / third-party{RESET}"
    )
    failures.extend(refusal_fails)

    # --- the detail -----------------------------------------------------
    if failures:
        print(f"\n  {BOLD}── {len(failures)} failing ──{RESET}")
        current = ""
        for f in failures:
            if f.intent != current:
                print(f"\n   {f.intent}")
                current = f.intent
            print(f'     {RED}✗{RESET} "{f.phrasing}"')
            print(f"       {DIM}{f.why}{RESET}")
            if f.got:
                print(f"       {DIM}got: {' · '.join(f.got[:4])}{RESET}")

    passed = total - len(failures)
    print(f"\n  {BOLD}{passed}/{total} probes pass ({passed / total:.1%}){RESET}\n")

    if write:
        out = PROBES.parent / "probe-result.json"
        out.write_text(
            json.dumps(
                {
                    "total": total,
                    "passed": passed,
                    "rate": round(passed / total, 4),
                    "failures": [
                        {"intent": f.intent, "phrasing": f.phrasing, "why": f.why, "got": f.got}
                        for f in failures
                    ],
                },
                indent=2,
            )
            + "\n"
        )
        print(f"  {DIM}wrote {out}{RESET}\n")

    return 1 if failures else 0


def main() -> None:
    ap = argparse.ArgumentParser(description="Run permutation probes against live retrieval.")
    ap.add_argument("--write", action="store_true", help="record the result to probe-result.json")
    ap.add_argument("--gate", action="store_true", help="exit non-zero if any probe fails")
    args = ap.parse_args()

    code = asyncio.run(run(write=args.write))
    sys.exit(code if args.gate else 0)


if __name__ == "__main__":
    main()
