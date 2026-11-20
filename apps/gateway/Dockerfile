# syntax=docker/dockerfile:1.7
# =============================================================================
# NestJS gateway (BFF). Build context is the REPO ROOT — it needs the workspace
# root manifests plus packages/contracts.
#   targets: development (hot reload) | runtime (lean, non-root)
# =============================================================================

ARG NODE_VERSION=24

FROM node:${NODE_VERSION}-alpine AS base
ENV NPM_CONFIG_UPDATE_NOTIFIER=false \
    NPM_CONFIG_FUND=false
WORKDIR /app

# ---- deps: install the whole workspace from the lockfile ---------------------
FROM base AS deps
COPY package.json package-lock.json ./
COPY packages/contracts/package.json ./packages/contracts/
COPY apps/gateway/package.json ./apps/gateway/
COPY apps/web/package.json ./apps/web/
RUN --mount=type=cache,target=/root/.npm \
    npm ci --workspaces --include-workspace-root

# ---- development -------------------------------------------------------------
FROM deps AS development
COPY tsconfig.base.json ./
COPY packages/contracts ./packages/contracts
COPY apps/gateway ./apps/gateway
RUN npm run build -w @portfolio/contracts
EXPOSE 3000
CMD ["npm", "run", "start:dev", "-w", "@portfolio/gateway"]

# ---- build: compile to dist, then drop dev dependencies ---------------------
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/contracts ./packages/contracts
COPY apps/gateway ./apps/gateway
RUN npm run build -w @portfolio/contracts \
 && npm run build -w @portfolio/gateway \
 && npm prune --omit=dev --workspaces --include-workspace-root

# ---- runtime -----------------------------------------------------------------
FROM base AS runtime
ENV NODE_ENV=production

COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/packages/contracts/dist ./packages/contracts/dist
COPY --from=build /app/packages/contracts/package.json ./packages/contracts/
COPY --from=build /app/apps/gateway/dist ./apps/gateway/dist
COPY --from=build /app/apps/gateway/package.json ./apps/gateway/
COPY --from=build /app/package.json ./

USER node
EXPOSE 3000
CMD ["node", "apps/gateway/dist/main.js"]
