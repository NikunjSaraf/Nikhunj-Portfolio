"""Settings, validated once at import and never read from the environment again.

Mirrors the gateway's zod schema in intent: a service that starts with a
missing or placeholder secret will run, behave wrongly, and tell nobody.
Refusing to boot converts that into a crash with a readable reason.

One deliberate difference from the gateway. INTERNAL_API_KEY is REQUIRED and
the placeholder is rejected, because without it the service is unauthenticated.
OPENAI_API_KEY is OPTIONAL, because the three-tier design means an absent key
is a supported operating mode, not a misconfiguration — the site falls back to
retrieval-only and curated answers. Treating it as fatal would turn a graceful
degradation into an outage.
"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import Field, field_validator, model_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

PLACEHOLDER_INTERNAL_KEY = "change-me-openssl-rand-hex-32"
PLACEHOLDER_MARKERS = ("change-me", "your-key", "sk-...", "xxx")

# The repository root, four levels up from this file:
#   src/portfolio_ai/config.py -> portfolio_ai -> src -> ai-service -> apps -> root
REPO_ROOT = Path(__file__).resolve().parents[4]


class Settings(BaseSettings):
    model_config = SettingsConfigDict(
        # .env lives at the repository root, not beside this app. In Docker it
        # does not exist at all and compose injects the environment directly;
        # a missing file is simply ignored.
        #
        # .env.local comes LAST, so it wins. It exists because .env holds
        # values written for inside the container — HF_HOME=/models,
        # QDRANT_URL=http://qdrant:6333, mongo at the hostname `mongo`. None
        # of those resolve on a laptop. Rather than teach every path to guess
        # where it is running, local overrides live in one gitignored file.
        env_file=(REPO_ROOT / ".env", ".env", REPO_ROOT / ".env.local"),
        env_file_encoding="utf-8",
        extra="ignore",
        case_sensitive=True,
    )

    # --- runtime -----------------------------------------------------------
    APP_ENV: Literal["development", "production", "test"] = "development"
    LOG_LEVEL: Literal["debug", "info", "warn", "error"] = "info"
    AI_SERVICE_HOST: str = "0.0.0.0"
    AI_SERVICE_PORT: int = 8000

    # --- the shared secret -------------------------------------------------
    INTERNAL_API_KEY: str = Field(min_length=32)

    # --- stores ------------------------------------------------------------
    MONGODB_URI: str
    MONGO_DB: str = "portfolio"
    QDRANT_URL: str
    QDRANT_COLLECTION: str = "portfolio_chunks"
    QDRANT_API_KEY: str = ""

    # --- embeddings --------------------------------------------------------
    EMBEDDING_MODEL: str = "BAAI/bge-small-en-v1.5"
    EMBEDDING_DIMENSIONS: int = 384
    EMBEDDING_DEVICE: str = "cpu"
    HF_HOME: str = "/app/.cache/huggingface"

    # --- generation --------------------------------------------------------
    # Empty is valid and means "no LLM tier". See the module docstring.
    OPENAI_API_KEY: str = ""
    OPENAI_MODEL: str = "gpt-4o-mini"
    OPENAI_TIMEOUT_SECONDS: int = 60

    # --- retrieval ---------------------------------------------------------
    RETRIEVAL_TOP_K: int = 5
    RETRIEVAL_CANDIDATES: int = 40
    RETRIEVAL_MIN_SCORE: float = 0.0
    # At most this many chunks from one sourceId in a result set. An FAQ
    # and its phrasing variants are separate chunks of one source, so
    # without a cap a single FAQ can fill the whole context. 2 keeps a
    # genuinely-relevant source well represented without letting it crowd
    # out the passage that actually answers the question.
    RETRIEVAL_MAX_PER_SOURCE: int = 2

    # --- circuit breaker ---------------------------------------------------
    BREAKER_FAILURE_THRESHOLD: int = 3
    BREAKER_RESET_SECONDS: int = 120

    # --- retention ---------------------------------------------------------
    CONVERSATION_TTL_DAYS: int = 90

    @field_validator("INTERNAL_API_KEY")
    @classmethod
    def _reject_placeholder_key(cls, value: str) -> str:
        if value == PLACEHOLDER_INTERNAL_KEY:
            raise ValueError(
                "INTERNAL_API_KEY is still the placeholder from .env.example, which is "
                "committed to the repository. Generate one: openssl rand -hex 32"
            )
        return value

    @model_validator(mode="after")
    def _check_openai(self) -> Settings:
        """A placeholder OpenAI key is worse than none at all.

        Empty means "no LLM tier", which the site handles. A placeholder means
        every request will attempt a call, fail, trip the breaker and degrade —
        the same end state, reached noisily and more slowly. Blank it so the
        service skips the attempt entirely.
        """
        key = self.OPENAI_API_KEY.strip()
        if key and any(marker in key.lower() for marker in PLACEHOLDER_MARKERS):
            object.__setattr__(self, "OPENAI_API_KEY", "")
        return self

    @property
    def llm_enabled(self) -> bool:
        return bool(self.OPENAI_API_KEY)


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    """Cached so the environment is read once per process.

    Anything that needs settings calls this. Tests override it with FastAPI's
    dependency_overrides rather than mutating the environment.
    """
    return Settings()  # type: ignore[call-arg]
