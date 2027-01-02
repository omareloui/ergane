# Production image. Builds natively for the target platform (Blood compiles C shims for AWS-LC,
# so no cross-compiling): CI builds linux/arm64 on an arm64 runner for the pantheon t4g host.
# Builder and runtime share Debian trixie so the binary's glibc matches (it links libc + libm only).
FROM debian:trixie-slim AS build

ARG BLOOD_VERSION=0.0.28
ARG BLOOD_SHA256_X86_64=6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b
ARG BLOOD_SHA256_ARM64=657610f36a2c0b04148a651f2f1308f58ef304e11f2991a4b7e0ad2207db1bce
ARG TARGETARCH

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates clang curl git libc6-dev lld \
    && rm -rf /var/lib/apt/lists/*

RUN case "$TARGETARCH" in \
        amd64) arch=x86_64; sum="$BLOOD_SHA256_X86_64" ;; \
        arm64) arch=arm64; sum="$BLOOD_SHA256_ARM64" ;; \
        *) echo "unsupported TARGETARCH '$TARGETARCH'" >&2; exit 1 ;; \
    esac \
    && curl -fsSL -o /tmp/blood.tar.gz \
        "https://github.com/anomalyco/blood/releases/download/v${BLOOD_VERSION}/blood-${BLOOD_VERSION}-linux-${arch}.tar.gz" \
    && echo "${sum}  /tmp/blood.tar.gz" | sha256sum -c - \
    && mkdir -p /opt/blood \
    && tar -xzf /tmp/blood.tar.gz -C /opt/blood \
    && rm /tmp/blood.tar.gz

# BLOOD_CPU=generic: the CI runner's CPU is newer than the host's Graviton2 (Neoverse N1), so
# never tune for the build machine.
ENV PATH=/opt/blood:$PATH \
    BLOOD_TOOLCHAIN=local \
    BLOOD_TOOLCHAIN_AUTO=0 \
    BLOOD_CPU=generic

WORKDIR /src

# Dependencies first: this layer is kept until package.blood / package.lock change.
COPY package.blood package.lock ./
RUN blood pkg fetch

COPY src ./src
RUN blood build --release --frozen -o /out/ergane

# Minified app.css, app.js, offline.js, offline-core.js and flow.js for the image only: the repo
# and dev (`scripts/blood run`) serve the readable sources. Tools pinned by
# scripts/minify/package-lock.json. No CSS targets: lightningcss only minifies (light-dark() etc.
# stay as written). sw.js (the server rewrites __ERGANE_VERSION__), the sprite and vendor/ are
# copied as they are. The node tests then run against the minified offline-core.js and flow.js;
# the one test that reads offline.js's source text is skipped here (CI runs it on the sources).
FROM node:24.24.0-trixie-slim AS minify

WORKDIR /m
COPY scripts/minify/package.json scripts/minify/package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY static ./static
COPY tests ./tests
RUN npx --no-install lightningcss --minify static/app.css -o out/app.css \
    && npx --no-install esbuild --minify --log-level=warning --outdir=out \
        static/app.js static/offline.js static/offline-core.js static/flow.js \
    && cp out/* static/ \
    && node --test --test-skip-pattern="^offline\.js applies the saved theme before Alpine" tests/js/*.test.js

FROM debian:trixie-slim

RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates tzdata \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY --from=build /out/ergane /app/ergane
COPY static ./static
COPY --from=minify /m/out/ ./static/

ARG GIT_SHA=dev
ENV GIT_SHA=$GIT_SHA \
    ADDR=127.0.0.1:3300 \
    DB_PATH=/app/data/ergane.db \
    STATIC_DIR=/app/static \
    LOG_FORMAT=json

# 1001: the owner of the app data dir on the pantheon host.
USER 1001:1001
VOLUME /app/data
EXPOSE 3300
ENTRYPOINT ["/app/ergane"]
