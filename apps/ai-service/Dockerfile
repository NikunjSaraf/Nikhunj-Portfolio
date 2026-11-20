# syntax=docker/dockerfile:1.7
# =============================================================================
# Python AI service (FastAPI). Build context is the REPO ROOT.
#   targets: development (hot reload) | runtime (lean, non-root)
# =============================================================================

ARG PYTHON_VERSION=3.12

# ---- base: python + uv -------------------------------------------------------
FROM python:${PYTHON_VERSION}-slim-bookworm AS base

COPY --from=ghcr.io/astral-sh/uv:0.5.29 /uv /uvx /bin/

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1 \
    UV_LINK_MODE=copy \
    UV_COMPILE_BYTECODE=1 \
    UV_PROJECT_ENVIRONMENT=/app/.venv \
    PATH="/app/.venv/bin:$PATH" \
    HF_HOME=/models

# curl is only needed for the healthcheck; libgomp1 is needed by onnxruntime/torch.
RUN apt-get update \
 && apt-get install --no-install-recommends -y curl libgomp1 \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# ---- deps: cached dependency layer ------------------------------------------
FROM base AS deps

# Only the manifests, so a source edit never invalidates the dependency layer.
COPY apps/ai-service/pyproject.toml apps/ai-service/uv.lock ./
RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-install-project --no-dev

# ---- development -------------------------------------------------------------
FROM deps AS development

RUN --mount=type=cache,target=/root/.cache/uv \
    uv sync --frozen --no-install-project

COPY apps/ai-service/ ./
EXPOSE 8000
CMD ["uv", "run", "uvicorn", "portfolio_ai.main:app", \
     "--host", "0.0.0.0", "--port", "8000", "--reload", "--reload-dir", "/app/src"]

# ---- runtime -----------------------------------------------------------------
FROM base AS runtime

COPY --from=deps /app/.venv /app/.venv
COPY apps/ai-service/pyproject.toml apps/ai-service/uv.lock ./
COPY apps/ai-service/src ./src

# Non-root. /models must be writable so the embedding model can be cached.
RUN useradd --create-home --uid 10001 appuser \
 && mkdir -p /models \
 && chown -R appuser:appuser /app /models
USER appuser

EXPOSE 8000
CMD ["uvicorn", "portfolio_ai.main:app", "--host", "0.0.0.0", "--port", "8000", \
     "--workers", "1", "--proxy-headers", "--forwarded-allow-ips", "*"]
