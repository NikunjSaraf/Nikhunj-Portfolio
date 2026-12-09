"""The FastAPI application.

GET  /health   liveness — touches nothing
POST /chat     the answer stream (SSE)
"""

from __future__ import annotations

import asyncio
import json
import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

from fastapi import Depends, FastAPI, Header, HTTPException, status
from fastapi.responses import StreamingResponse

from portfolio_ai import guards
from portfolio_ai.config import get_settings
from portfolio_ai.embedding import warm_up
from portfolio_ai.generation import Generator
from portfolio_ai.models import ChatRequest
from portfolio_ai.retrieval import Retriever
from portfolio_ai.stores.conversations import ConversationStore
from portfolio_ai.stores.qdrant import QdrantStore

settings = get_settings()

logging.basicConfig(
    level={"debug": logging.DEBUG, "info": logging.INFO, "warn": logging.WARNING}.get(
        settings.LOG_LEVEL, logging.INFO
    ),
    format="%(asctime)s %(levelname)-7s %(name)s: %(message)s",
)
logger = logging.getLogger("portfolio_ai")

_state: dict[str, object] = {}

# Strong references to in-flight history writes. asyncio keeps only a weak
# reference to a running task, so without this a write can be collected
# before it completes.
_pending: set[asyncio.Task[None]] = set()


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    logger.info("portfolio-ai starting")
    logger.info("  embedding : %s (%dd)", settings.EMBEDDING_MODEL, settings.EMBEDDING_DIMENSIONS)
    logger.info("  qdrant    : %s/%s", settings.QDRANT_URL, settings.QDRANT_COLLECTION)
    logger.info(
        "  llm tier  : %s",
        f"enabled ({settings.OPENAI_MODEL})"
        if settings.llm_enabled
        else "DISABLED — retrieval + curated only",
    )

    # Load both models now, not on the first visitor. A cold load inside a
    # request adds seconds to exactly one unlucky person's answer, and that
    # latency looks like a bug rather than a warm-up.
    warm_up()

    qdrant = QdrantStore(settings)
    conversations = ConversationStore(settings)
    _state["qdrant"] = qdrant
    _state["conversations"] = conversations
    _state["generator"] = Generator(Retriever(qdrant, settings), settings)
    logger.info("  history   : conversations, %d-day TTL", settings.CONVERSATION_TTL_DAYS)
    logger.info("  ready")

    yield

    # Let any in-flight history writes finish before the client closes under
    # them. They are fire-and-forget during a request precisely so they never
    # delay an answer; shutdown is the one place it is correct to wait.
    if _pending:
        await asyncio.wait(_pending, timeout=5)
    await conversations.close()
    await qdrant.close()


app = FastAPI(
    title="Portfolio AI",
    version="0.1.0",
    lifespan=lifespan,
    # The gateway is the only caller and never reads OpenAPI. Serving docs on
    # the internal network is surface with no reader.
    docs_url=None,
    redoc_url=None,
    openapi_url=None,
)


async def require_internal_key(x_internal_key: str = Header(default="")) -> None:
    """The shared secret.

    The service sits on a Docker network with no route from the internet, so
    this is the second layer rather than the only one. It matters because
    anything else that ends up on that network — a future container, a
    misconfigured port mapping — still cannot call it.
    """
    if x_internal_key != settings.INTERNAL_API_KEY:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "bad or missing x-internal-key")


@app.get("/health")
async def health() -> dict[str, str]:
    """Liveness only — no Mongo, no Qdrant, no awaits on anything external.

    Compose waits on this before starting the gateway. A probe that fails
    because a dependency is slow gets a working service killed, causing the
    outage it was meant to detect.
    """
    return {"status": "ok"}


def _sse(event: str, data: object) -> str:
    """One SSE frame. The blank line is the delimiter — without it, nothing
    is ever dispatched to the client."""
    return f"event: {event}\ndata: {json.dumps(data, default=str)}\n\n"


def _remember(request: ChatRequest, done: dict[str, Any]) -> None:
    """Persist one completed exchange, off the response path.

    Fire-and-forget on purpose. A visitor's answer must not wait on a history
    write, and must not fail because of one: if Mongo is down the chat still
    works, it just forgets. The task reference is held in `_pending` because
    asyncio only keeps a weak reference to running tasks and will happily
    garbage-collect one mid-flight.

    The guard is re-run rather than threaded through the event payload. It is
    pure regex over a string the caller already has, so it costs nothing, and
    the alternative is widening the SSE contract with a field that exists
    solely for the database.
    """
    store: ConversationStore = _state["conversations"]  # type: ignore[assignment]
    refusal = guards.check(request.message)

    task = asyncio.create_task(
        store.record(
            session_id=request.session_id,
            question=request.message,
            answer=str(done.get("answer", "")),
            tier=str(done.get("tier", "")),
            citations=list(done.get("citations") or []),
            latency_ms=int(done.get("latencyMs") or 0),
            model=done.get("model"),
            injection_suspected=refusal is not None
            and refusal.reason == guards.RefusalReason.INJECTION,
        )
    )
    _pending.add(task)
    task.add_done_callback(_pending.discard)
    task.add_done_callback(_log_history_failure)


def _log_history_failure(task: asyncio.Task[None]) -> None:
    if not task.cancelled() and task.exception() is not None:
        # Logged, never raised. Losing history is not worth a visible error.
        logger.warning("conversation not recorded: %s", task.exception())


@app.post("/chat", dependencies=[Depends(require_internal_key)])
async def chat(request: ChatRequest) -> StreamingResponse:
    generator: Generator = _state["generator"]  # type: ignore[assignment]

    async def stream() -> AsyncIterator[str]:
        try:
            async for event, payload in generator.answer(request.message):
                yield _sse(event, payload)
                # Recorded at `done` because that is the only point where the
                # full answer, its tier and its citations all exist. A client
                # that disconnects mid-stream never reaches it and is not
                # recorded, which is the right outcome: nothing was delivered.
                if event == "done" and isinstance(payload, dict):
                    _remember(request, payload)
        except Exception:
            # The stream must ALWAYS terminate with an event. Without this a
            # browser keeps its spinner forever, and a visitor cannot tell
            # whether to wait or give up — worse than an error.
            logger.exception("generation failed for session %s", request.session_id)
            yield _sse(
                "error",
                {"message": "The assistant is unavailable right now.", "code": "unavailable"},
            )

    return StreamingResponse(
        stream(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            # Tells intermediaries not to buffer. The gateway and Caddy are
            # both configured for this already; the header costs nothing and
            # protects against a proxy appearing later.
            "X-Accel-Buffering": "no",
        },
    )
