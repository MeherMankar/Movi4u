# ── Stage 1: Build ────────────────────────────────────────────────────────────
FROM node:20-slim AS builder

RUN corepack enable && corepack prepare pnpm@10.34.10 --activate
RUN apt-get update && apt-get install -y --no-install-recommends \
    git python3 python3-pip python3-venv \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY requirements.txt ./
RUN python3 -m venv /opt/imdbkit-venv \
  && /opt/imdbkit-venv/bin/pip install --no-cache-dir -r requirements.txt

# Copy workspace manifests first — one layer per package.json for better caching.
# Any change to source code will NOT invalidate these layers, so pnpm install
# only reruns when a package.json / lockfile actually changes.
COPY package.json pnpm-workspace.yaml pnpm-lock.yaml ./
COPY artifacts/api-server/package.json   ./artifacts/api-server/
COPY artifacts/movi4u-app/package.json   ./artifacts/movi4u-app/
COPY artifacts/tg-bot/package.json       ./artifacts/tg-bot/
COPY lib/api-client-react/package.json   ./lib/api-client-react/
COPY lib/api-spec/package.json           ./lib/api-spec/
COPY lib/api-zod/package.json            ./lib/api-zod/
COPY lib/db/package.json                 ./lib/db/
COPY lib/imdb-kit-client/package.json   ./lib/imdb-kit-client/

# Install all workspace dependencies
RUN pnpm install --frozen-lockfile --ignore-scripts

# Copy full source (after install so the layer above is cached)
COPY . .

# Build React frontend (BASE_PATH=/ so all assets load from root)
RUN PORT=3000 BASE_PATH=/ pnpm --filter @workspace/movi4u-app build

# Build API server bundle (esbuild → dist/index.mjs + pino workers)
RUN pnpm --filter @workspace/api-server build

# Place frontend static files inside api-server's dist so it can serve them
RUN cp -r artifacts/movi4u-app/dist/public artifacts/api-server/dist/public


# ── Stage 2: Production ───────────────────────────────────────────────────────
FROM node:20-slim AS production

RUN corepack enable && corepack prepare pnpm@10.34.10 --activate
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 libxml2 libxslt1.1 libffi8 libssl3 \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy only the manifests we need for production install
COPY --from=builder /app/package.json              ./
COPY --from=builder /app/pnpm-workspace.yaml       ./
COPY --from=builder /app/pnpm-lock.yaml            ./
COPY --from=builder /app/artifacts/api-server/package.json  ./artifacts/api-server/
COPY --from=builder /app/artifacts/tg-bot/package.json      ./artifacts/tg-bot/
COPY --from=builder /app/lib/api-client-react/package.json  ./lib/api-client-react/
COPY --from=builder /app/lib/api-spec/package.json          ./lib/api-spec/
COPY --from=builder /app/lib/api-zod/package.json           ./lib/api-zod/
COPY --from=builder /app/lib/db/package.json                ./lib/db/
COPY --from=builder /app/lib/imdb-kit-client/package.json   ./lib/imdb-kit-client/
COPY --from=builder /app/lib/db/src                         ./lib/db/src
COPY --from=builder /app/lib/imdb-kit-client/src            ./lib/imdb-kit-client/src

# Production deps only — skips devDependencies and movi4u-app (already compiled)
RUN pnpm install --frozen-lockfile --ignore-scripts --prod \
    --filter @workspace/api-server \
    --filter @workspace/tg-bot \
    --filter @workspace/db \
    --filter @workspace/imdb-kit-client

COPY --from=builder /opt/imdbkit-venv /opt/imdbkit-venv

# Compiled API server bundle (includes frontend static files at dist/public)
COPY --from=builder /app/artifacts/api-server/dist ./artifacts/api-server/dist

# Bot and indexer source (pure ESM, no compile step needed)
COPY --from=builder /app/artifacts/tg-bot/src      ./artifacts/tg-bot/src
COPY --from=builder /app/scripts/startServices.mjs ./scripts/startServices.mjs
COPY --from=builder /app/scripts/imdbkit_search.py ./scripts/imdbkit_search.py

# Startup supervisor
COPY start.sh ./start.sh
RUN mkdir -p /app/data/movies && chown -R node:node /app/data && chmod +x ./start.sh

ENV NODE_ENV=production
ENV PORT=8080
ENV PATH="/opt/imdbkit-venv/bin:${PATH}"
ENV IMDBKIT_PYTHON_COMMAND=python3

EXPOSE 8080

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8080)+'/api/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# The node user is non-root and owns no application secrets.
USER node

# The supervisor runs the API, bot, and indexer together.
CMD ["./start.sh"]
