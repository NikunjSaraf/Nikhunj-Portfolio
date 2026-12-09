"""A circuit breaker around the language model.

Without one, an OpenAI outage means every visitor waits for a timeout before
getting the fallback. With one, the first few failures trip it and everyone
after that goes straight to retrieval-only — which is the whole point of
having tiers.

Deliberately tiny: a counter, a timestamp and three states. A library would be
more capable and would also be a dependency, a configuration surface and
something else to understand.
"""

from __future__ import annotations

import logging
import time
from enum import StrEnum

logger = logging.getLogger(__name__)


class State(StrEnum):
    CLOSED = "closed"  # calls flow
    OPEN = "open"  # calls are skipped
    HALF_OPEN = "half_open"  # one trial call allowed


class CircuitBreaker:
    def __init__(self, failure_threshold: int, reset_seconds: int) -> None:
        self._threshold = failure_threshold
        self._reset = reset_seconds
        self._failures = 0
        self._opened_at = 0.0

    @property
    def state(self) -> State:
        if self._failures < self._threshold:
            return State.CLOSED
        if time.monotonic() - self._opened_at >= self._reset:
            # Let exactly one call through to see whether the service is back.
            # Resetting the counter outright would let a full wave of traffic
            # hit a still-broken dependency.
            return State.HALF_OPEN
        return State.OPEN

    def allows(self) -> bool:
        return self.state is not State.OPEN

    def record_success(self) -> None:
        if self._failures:
            logger.info("llm recovered — breaker closed")
        self._failures = 0

    def record_failure(self) -> None:
        self._failures += 1
        if self._failures == self._threshold:
            self._opened_at = time.monotonic()
            logger.warning(
                "llm breaker OPEN after %d failures — falling back to retrieval for %ds",
                self._failures,
                self._reset,
            )
