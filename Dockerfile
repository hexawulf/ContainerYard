# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# ContainerYard — multi-arch production image (linux/amd64, linux/arm64).
#
# Stage 1 (`build`) runs on $BUILDPLATFORM because the Vite client bundle and
# esbuild server bundle are architecture-independent.
# Stage 2 (`deps`) installs production node_modules, native bcrypt, and target-arch
# Prisma engines + CLI for runtime `prisma db push --skip-generate`.
# Stage 3 (`runtime`) is a minimal Debian Bookworm slim runtime running as uid 1000.

# The base image is written out in every FROM line, because Dependabot does not
# read it from an ARG. All three must name the same digest (a unit test checks it).

# --- Stage 1: build client + server bundles on $BUILDPLATFORM -----------------
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build

ARG SOURCE_DATE_EPOCH=
ENV SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH}

WORKDIR /app

COPY package.json package-lock.json prisma.config.ts ./
COPY server/prisma ./server/prisma

RUN npm ci --no-audit --no-fund

COPY . .

RUN npm run build

# --- Stage 2: target-arch production dependencies + Prisma CLI/engines --------
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS deps

WORKDIR /app

RUN apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json prisma.config.ts ./
COPY server/prisma ./server/prisma

# Install prod dependencies without running postinstall yet, then install the
# matching Prisma CLI from package-lock.json so runtime `prisma db push --skip-generate`
# works without fetching from npm at container boot. Only the clean-up may fail:
# its `|| true` is inside the braces, so it does not hide a failed install.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && PRISMA_VER="$(node -p "require('./node_modules/@prisma/client/package.json').version")" \
    && npm install --no-save --omit=dev --ignore-scripts --no-audit --no-fund "prisma@${PRISMA_VER}" \
    && ./node_modules/.bin/prisma generate --schema=server/prisma/schema.prisma \
    && node -e "require('bcrypt'); require('@prisma/client'); console.log('Native addons verified');" \
    && rm -rf /root/.npm /tmp/* \
    && { find node_modules/@prisma/engines -type f \( -name "*introspection-engine*" -o -name "*prisma-fmt*" -o -name "*migration-engine*" \) -delete 2>/dev/null || true; } \
    && rm -rf \
       node_modules/prisma/build/public \
       node_modules/@prisma/studio-core \
       node_modules/typescript

# --- Stage 3: minimal production runtime --------------------------------------
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS runtime

ARG VERSION=dev
ARG REVISION=unknown
ARG CREATED=unknown

LABEL org.opencontainers.image.title="ContainerYard" \
      org.opencontainers.image.description="Self-hosted Docker observability dashboard with real-time log streaming, stack management, and metrics" \
      org.opencontainers.image.source="https://github.com/hexawulf/ContainerYard" \
      org.opencontainers.image.url="https://containeryard.org" \
      org.opencontainers.image.licenses="MIT" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${REVISION}" \
      org.opencontainers.image.created="${CREATED}"

WORKDIR /app

# Debian security updates + runtime packages, then drop the package managers that
# ship with the node base image: the runtime only runs `node` and ./node_modules/.bin/prisma,
# and the bundled npm/yarn/corepack trees carry most of the image's npm CVEs.
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends tini openssl ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && rm -rf /usr/local/lib/node_modules/npm /usr/local/lib/node_modules/corepack \
              /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
              /opt/yarn-v* /usr/local/bin/yarn /usr/local/bin/yarnpkg \
    && mkdir -p /data \
    && chown -R node:node /data /app

COPY --from=deps --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
COPY --chown=node:node package.json prisma.config.ts ./
COPY --chown=node:node server/prisma/schema.prisma ./server/prisma/schema.prisma
COPY --chown=node:node server/prisma/seed.js ./server/prisma/seed.js
COPY --chown=node:node docker/entrypoint.sh ./docker/entrypoint.sh

RUN chmod 0755 /app/docker/entrypoint.sh

# CHECKPOINT_DISABLE: the Prisma CLI asks its maker for updates at every start.
ENV NODE_ENV=production \
    PORT=5008 \
    CHECKPOINT_DISABLE=1

EXPOSE 5008

USER node

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 5008) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "--", "/app/docker/entrypoint.sh"]
