# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# ContainerYard — multi-arch production image (linux/amd64, linux/arm64).
#
# Stage 1 (`build`) runs on $BUILDPLATFORM because the Vite client bundle and
# esbuild server bundle are architecture-independent.
# Stage 2 (`deps`) installs production node_modules, native bcrypt, and target-arch
# Prisma engines + CLI for runtime `prisma db push --skip-generate`.
# Stage 3 (`runtime`) is a distroless Debian 13 image: Node, its libraries and CA
# certificates, without a shell or a package manager. It runs as uid 1000.

# The base images are written out in every FROM line, because Dependabot does not
# read them from an ARG. The Node image of stages 1 and 2 must have the same digest
# (a unit test checks it).

# --- Stage 1: build client + server bundles on $BUILDPLATFORM -----------------
FROM --platform=$BUILDPLATFORM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS build

ARG SOURCE_DATE_EPOCH=
ENV SOURCE_DATE_EPOCH=${SOURCE_DATE_EPOCH}

WORKDIR /app

COPY package.json package-lock.json prisma.config.ts ./
COPY server/prisma ./server/prisma

COPY scripts/check-engines.mjs ./scripts/

# No install script of a package runs here. The one of @prisma/engines only downloads the native
# engines, and the checksums in this repository decide before one of them runs. Prisma needs
# openssl to find out which engines fit.
RUN apt-get update && apt-get install -y --no-install-recommends openssl && rm -rf /var/lib/apt/lists/* \
    && npm ci --ignore-scripts --no-audit --no-fund \
    && node node_modules/@prisma/engines/scripts/postinstall.js \
    && node scripts/check-engines.mjs --strict \
    && ./node_modules/.bin/prisma generate --schema=server/prisma/schema.prisma \
    && node scripts/check-engines.mjs --strict

COPY . .

RUN npm run build

# --- Stage 2: target-arch production dependencies + Prisma CLI/engines --------
FROM node:22-bookworm-slim@sha256:c88745c2d38bc82ba20d2bdfdb18423b1d2b8968dbcfc6dbae140044ed14b31e AS deps

WORKDIR /app

# A new value rebuilds the layers below, so that a cached layer never hides Debian
# updates. CI and the release pass the id of the run.
ARG APT_REFRESH=

# tini goes into the runtime image as a static binary, with the folder of the
# volume and the account that compose files and volumes know (uid 1000, "node").
RUN echo "apt refresh: ${APT_REFRESH:-none}" \
    && apt-get update \
    && apt-get install -y --no-install-recommends openssl ca-certificates tini \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /runtime/etc /runtime/data \
    && cp /usr/bin/tini-static /runtime/tini \
    && printf '%s\n' 'root:x:0:0:root:/root:/sbin/nologin' 'node:x:1000:1000:node:/app:/sbin/nologin' 'nobody:x:65534:65534:nobody:/nonexistent:/sbin/nologin' > /runtime/etc/passwd \
    && printf '%s\n' 'root:x:0:' 'node:x:1000:' 'nogroup:x:65534:' > /runtime/etc/group

COPY package.json package-lock.json prisma.config.ts ./
COPY server/prisma ./server/prisma
COPY scripts/check-engines.mjs ./scripts/

# Install prod dependencies without running postinstall yet, then install the
# matching Prisma CLI from package-lock.json so runtime `prisma db push --skip-generate`
# works without fetching from npm at container boot. The script of @prisma/engines only
# downloads the native engines; they are checked before anything runs them. Only the clean-up may fail:
# its `|| true` is inside the braces, so it does not hide a failed install.
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund \
    && PRISMA_VER="$(node -p "require('./node_modules/@prisma/client/package.json').version")" \
    && npm install --no-save --omit=dev --ignore-scripts --no-audit --no-fund "prisma@${PRISMA_VER}" \
    && node node_modules/@prisma/engines/scripts/postinstall.js \
    && node scripts/check-engines.mjs --strict \
    && ./node_modules/.bin/prisma generate --schema=server/prisma/schema.prisma \
    && node scripts/check-engines.mjs --strict \
    && node -e "require('bcrypt'); require('@prisma/client'); console.log('Native addons verified');" \
    && rm -rf /root/.npm /tmp/* \
    && { find node_modules/@prisma/engines -type f \( -name "*introspection-engine*" -o -name "*prisma-fmt*" -o -name "*migration-engine*" \) -delete 2>/dev/null || true; } \
    && rm -rf \
       node_modules/prisma/build/public \
       node_modules/@prisma/studio-core \
       node_modules/typescript

# --- Stage 3: minimal production runtime --------------------------------------
FROM gcr.io/distroless/nodejs22-debian13:nonroot@sha256:985b7a195968208e02e7af9713e0941b395b71a0cc861f218991076a73a28533 AS runtime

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

COPY --from=deps /runtime/etc/passwd /runtime/etc/group /etc/
COPY --from=deps /runtime/tini /usr/bin/tini
COPY --from=deps --chown=1000:1000 /runtime/data /data
COPY --from=deps --chown=1000:1000 /app/node_modules ./node_modules
COPY --from=build --chown=1000:1000 /app/dist ./dist
COPY --chown=1000:1000 package.json prisma.config.ts ./
COPY --chown=1000:1000 server/prisma/schema.prisma ./server/prisma/schema.prisma
COPY --chown=1000:1000 server/prisma/seed.js ./server/prisma/seed.js
COPY --chown=1000:1000 docker/entrypoint.mjs ./docker/entrypoint.mjs

# CHECKPOINT_DISABLE: the Prisma CLI asks its maker for updates at every start.
# PATH: `--entrypoint node` and `docker exec ... node` must find it (docker-deploy.sh).
ENV NODE_ENV=production \
    PATH=/nodejs/bin:/usr/local/bin:/usr/bin:/bin \
    PORT=5008 \
    CHECKPOINT_DISABLE=1

EXPOSE 5008

USER 1000:1000

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 5008) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["/usr/bin/tini", "--", "/nodejs/bin/node", "/app/docker/entrypoint.mjs"]
