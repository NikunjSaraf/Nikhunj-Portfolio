# ============================================================================
# Nikhunj Portfolio — developer entrypoints
# ============================================================================
SHELL := /bin/bash
.DEFAULT_GOAL := help

COMPOSE_DEV  := docker compose -f compose.yaml -f compose.dev.yaml
COMPOSE_PROD := docker compose -f compose.yaml -f compose.prod.yaml
AI           := apps/ai-service

.PHONY: help
help: ## Show this help
	@grep -hE '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) \
	  | awk 'BEGIN {FS = ":.*?## "}; {printf "\033[36m%-20s\033[0m %s\n", $$1, $$2}'

# ---- setup -----------------------------------------------------------------
.PHONY: install
install: ## Install all JS and Python dependencies
	npm install
	cd $(AI) && uv sync --all-extras

.PHONY: env
env: ## Create .env from .env.example if missing
	@test -f .env || (cp .env.example .env && echo "created .env — fill in the secrets")

# ---- docker ----------------------------------------------------------------
.PHONY: up
up: env ## Start the full stack (dev, hot reload)
	$(COMPOSE_DEV) up --build -d
	@$(MAKE) --no-print-directory ps

.PHONY: down
down: ## Stop the stack
	$(COMPOSE_DEV) down

.PHONY: clean
clean: ## Stop the stack and delete volumes (DESTROYS local data)
	$(COMPOSE_DEV) down -v --remove-orphans

.PHONY: logs
logs: ## Tail logs for all services (or SERVICE=gateway)
	$(COMPOSE_DEV) logs -f --tail=100 $(SERVICE)

.PHONY: ps
ps: ## Show service status
	$(COMPOSE_DEV) ps

.PHONY: restart
restart: ## Restart one service (SERVICE=gateway)
	$(COMPOSE_DEV) restart $(SERVICE)

.PHONY: sh
sh: ## Open a shell in a service (SERVICE=ai-service)
	$(COMPOSE_DEV) exec $(SERVICE) sh

# ---- data ------------------------------------------------------------------
.PHONY: schema
schema: ## Provision both stores: Mongo collections/validators + the Qdrant collection
	scripts/apply-schema.sh
	python3 scripts/apply-qdrant.py

.PHONY: indexes
indexes: schema ## Alias for `make schema`

.PHONY: ingest
ingest: ## Re-ingest data/resume.json into the vector store
	$(COMPOSE_DEV) run --rm --no-deps ingest

.PHONY: validate
validate: ## Validate all content: resume.json and the eval question set
	npm run validate:content
	npm run validate:eval

# ---- evaluation ------------------------------------------------------------
# Two layers, because they fail differently. Retrieval eval is deterministic,
# needs no LLM, costs nothing and gates every PR. Answer eval needs an LLM
# judge, costs money per run and is non-deterministic, so it is manual.
.PHONY: eval
eval: ## Run the retrieval eval and gate on regression (docs/05-evaluation.md)
	@npm run --silent validate:eval
	@test -f $(AI)/pyproject.toml || { \
	  printf '\n! the harness lives in %s and is not written yet.\n' '$(AI)'; \
	  printf '  the question set above is valid and ready for it.\n'; \
	  printf '  see docs/05-evaluation.md for the contract it must satisfy.\n\n'; \
	  exit 1; }
	cd $(AI) && uv run python -m portfolio_ai.eval \
	  --questions ../../data/eval/questions.json \
	  --gate

.PHONY: eval-baseline
eval-baseline: ## Record the current scores as the baseline the gate ratchets from
	@test -f $(AI)/pyproject.toml || { echo "harness not written yet"; exit 1; }
	cd $(AI) && uv run python -m portfolio_ai.eval \
	  --questions ../../data/eval/questions.json \
	  --write-baseline

.PHONY: smoke
smoke: ## Prove the Mongo validators and Qdrant retrieval actually work
	scripts/smoke-schema.sh
	python3 scripts/smoke-qdrant.py

.PHONY: rebuild-index
rebuild-index: ## Drop and recreate the Qdrant collection (cheap: no re-embedding)
	python3 scripts/apply-qdrant.py --recreate
	$(COMPOSE_DEV) run --rm --no-deps ingest --from-mongo

# ---- quality ---------------------------------------------------------------
.PHONY: lint
lint: validate ## Lint everything and validate content
	npm run lint
	cd $(AI) && uv run ruff check . && uv run ruff format --check .

.PHONY: format
format: ## Format everything
	npm run format
	cd $(AI) && uv run ruff format . && uv run ruff check --fix .

.PHONY: typecheck
typecheck: ## Type-check everything
	npm run typecheck
	cd $(AI) && uv run mypy .

.PHONY: test
test: ## Run all tests
	npm run test
	cd $(AI) && uv run pytest

.PHONY: check
check: lint typecheck test ## Everything CI runs

# ---- build -----------------------------------------------------------------
.PHONY: build
build: ## Build production images
	$(COMPOSE_PROD) build
