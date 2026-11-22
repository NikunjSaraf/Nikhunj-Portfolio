# syntax=docker/dockerfile:1.7
# =============================================================================
# React web app. Build context is the REPO ROOT.
#
#   development — Vite dev server, used by compose.dev.yaml
#   export      — produces /app/apps/web/dist, the static bundle that CI copies
#                 out and publishes to GitHub Pages
#
# There is intentionally no nginx/runtime stage: in production the web app is a
# static artifact on GitHub Pages, not a container in the stack.
# =============================================================================

ARG NODE_VERSION=26

FROM node:${NODE_VERSION}-alpine AS base
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false
WORKDIR /app

FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/contracts/package.json ./packages/contracts/
COPY apps/web/package.json ./apps/web/
COPY apps/gateway/package.json ./apps/gateway/
RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspaces --include-workspace-root

FROM deps AS development
COPY tsconfig.base.json ./
COPY packages/contracts ./packages/contracts
COPY apps/web ./apps/web
RUN npm run build -w @portfolio/contracts
EXPOSE 5173
CMD ["npm", "run", "dev", "-w", "@portfolio/web", "--", "--host", "0.0.0.0"]

FROM deps AS export
ARG VITE_API_BASE_URL
ARG VITE_SITE_URL
ENV VITE_API_BASE_URL=$VITE_API_BASE_URL \
    VITE_SITE_URL=$VITE_SITE_URL
COPY tsconfig.base.json ./
COPY packages/contracts ./packages/contracts
COPY apps/web ./apps/web
COPY data ./data
RUN npm run build -w @portfolio/contracts \
 && npm run build -w @portfolio/web
