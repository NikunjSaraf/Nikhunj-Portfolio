"""What was asked, what came back, and which tier served it.

WHY THIS IS WORTH STORING AT ALL. The single most valuable thing a portfolio
chatbot produces is not its answers — it is the record of what people wanted
to know. The questions visitors actually type are the gap between what the
resume says and what readers want, and there is no other way to see it.

The second reason is operational: `tier` on every turn is the only honest
measure of how often the LLM was really available. A degradation cascade that
is never exercised looks identical to one that is silently always falling
back, until you count.

WHAT IS DELIBERATELY NOT STORED.

The collection's schema allows `ipHash`, `country`, `userAgentFamily` and
`referrer`. All four are written as null here, for two separate reasons:

  - The AI service cannot see them. It is behind the gateway, which
    terminates the visitor's connection; every request it receives originates
    from the gateway itself. The client IP is not something it has to hash.
  - It should not start seeing them. Routing them through would mean adding
    a header carrying visitor-identifying data across a service boundary that
    currently has none — real privacy surface, in exchange for an abuse
    signal that rate limiting already handles at the edge.

Aggregate visitor data has an owner already: the gateway's `visitors`
collection (ADR-0007), which stores a browser family and no IP. This
collection answers "what do people ask", not "who asked it".

RETENTION. Every append pushes `expiresAt` out to now + CONVERSATION_TTL_DAYS,
so a conversation disappears 90 days after its LAST message rather than its
first. The TTL index fires on that field; the application owns the window.
"""

from __future__ import annotations

import logging
from datetime import UTC, datetime, timedelta
from typing import Any

from pymongo import AsyncMongoClient
from pymongo.asynchronous.database import AsyncDatabase

from portfolio_ai.config import Settings

logger = logging.getLogger(__name__)

# Mirrors `maxItems: 50` on the turns array in the Mongo validator. Enforced
# here too so a long session trims cleanly instead of the driver raising on
# the 51st message — the validator is the backstop, not the mechanism.
MAX_TURNS = 50

# A turn's text is capped before it is stored. The gateway already rejects
# questions over 500 characters, so this only ever bites on an answer, and an
# answer longer than this is a bug worth not persisting in full.
MAX_TEXT = 4000


# A history write gets a few seconds and no more.
#
# pymongo's default server-selection timeout is 30 seconds, which is sensible
# for a query someone is waiting on and wrong for this. Writes here are
# fire-and-forget tasks: with Mongo unreachable, every chat would leave one
# hanging for half a minute, and they accumulate for as long as the outage
# lasts. Measured against a dead Mongo, a write held on for the full default.
#
# Failing fast is strictly better. The data is nice to have, the answer has
# already been delivered, and a dropped history row costs nothing.
WRITE_TIMEOUT_MS = 3000


class ConversationStore:
    def __init__(self, settings: Settings) -> None:
        self._settings = settings
        self._client: AsyncMongoClient[dict[str, Any]] = AsyncMongoClient(
            settings.MONGODB_URI,
            serverSelectionTimeoutMS=WRITE_TIMEOUT_MS,
            connectTimeoutMS=WRITE_TIMEOUT_MS,
            socketTimeoutMS=WRITE_TIMEOUT_MS,
        )
        self._db: AsyncDatabase[dict[str, Any]] = self._client[settings.MONGO_DB]

    async def close(self) -> None:
        await self._client.close()

    async def record(
        self,
        session_id: str,
        question: str,
        answer: str,
        tier: str,
        citations: list[dict[str, Any]],
        latency_ms: int,
        model: str | None = None,
        injection_suspected: bool = False,
    ) -> None:
        """Append one question/answer pair to a session's conversation.

        Both turns go in together. A question with no answer beside it is not
        worth a document, and recording the question first would mean a client
        that disconnects mid-stream leaves a dangling half-turn behind.
        """
        now = datetime.now(UTC)
        expires = now + timedelta(days=self._settings.CONVERSATION_TTL_DAYS)

        chunk_ids = [c["chunkId"] for c in citations if c.get("chunkId")]
        scores = [float(c["score"]) for c in citations if c.get("score") is not None]

        user_turn: dict[str, Any] = {
            "role": "user",
            "text": question[:MAX_TEXT],
            "at": now,
        }
        assistant_turn: dict[str, Any] = {
            "role": "assistant",
            "text": answer[:MAX_TEXT],
            "at": now,
            "tier": tier,
            "citations": chunk_ids,
            "retrievalScores": scores,
            "latencyMs": int(latency_ms),
            "model": model,
        }

        # An aggregation pipeline, not a plain $push, because turnCount has to
        # agree with the array AFTER the cap has been applied. $push + $inc
        # would drift apart the moment a session passed 50 turns: the counter
        # would keep climbing while $slice quietly dropped the oldest turns.
        # Two stages, because the second needs to see what the first wrote.
        pipeline: list[dict[str, Any]] = [
            {
                "$set": {
                    "sessionId": session_id,
                    "startedAt": {"$ifNull": ["$startedAt", now]},
                    # Client-derived fields: see the module docstring. Set
                    # explicitly rather than omitted, so a reader of the data
                    # can tell "never collected" from "missing".
                    "ipHash": None,
                    "country": None,
                    "userAgentFamily": None,
                    "referrer": None,
                    "turns": {
                        "$slice": [
                            {
                                "$concatArrays": [
                                    {"$ifNull": ["$turns", []]},
                                    [user_turn, assistant_turn],
                                ]
                            },
                            -MAX_TURNS,
                        ]
                    },
                    "flags": {
                        "injectionSuspected": {
                            "$or": [
                                injection_suspected,
                                {"$ifNull": ["$flags.injectionSuspected", False]},
                            ]
                        },
                        "rateLimited": {"$ifNull": ["$flags.rateLimited", False]},
                        "offTopic": {"$ifNull": ["$flags.offTopic", False]},
                    },
                }
            },
            {
                "$set": {
                    "turnCount": {"$size": "$turns"},
                    "lastMessageAt": now,
                    "expiresAt": expires,
                }
            },
        ]

        await self._db.conversations.update_one({"sessionId": session_id}, pipeline, upsert=True)
