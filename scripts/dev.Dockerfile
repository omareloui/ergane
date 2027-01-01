# syntax=docker/dockerfile:1
# Local dev toolchain for hosts where the prebuilt Blood toolchain can't build native deps
# (NixOS: Blood only trusts FHS header roots such as /usr/include). Used by scripts/blood.
FROM debian:trixie-slim

ARG BLOOD_VERSION=0.0.28
ARG BLOOD_SHA256_X86_64=6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates clang curl entr git libc6-dev lld sqlite3 tzdata \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL -o /tmp/blood.tar.gz \
        "https://github.com/anomalyco/blood/releases/download/v${BLOOD_VERSION}/blood-${BLOOD_VERSION}-linux-x86_64.tar.gz" \
    && echo "${BLOOD_SHA256_X86_64}  /tmp/blood.tar.gz" | sha256sum -c - \
    && mkdir -p /opt/blood \
    && tar -xzf /tmp/blood.tar.gz -C /opt/blood \
    && rm /tmp/blood.tar.gz \
    && mkdir -m 1777 /home/dev

# `blood-watch [run args]` (scripts/blood watch): `blood run`, restarted whenever a file under
# src/, package.blood, package.lock or .env changes. static/ is served from disk: no restart needed.
# entr -d exits 2 when a new file shows up in a watched dir, so the loop re-lists the files.
COPY --chmod=755 <<'EOF' /usr/local/bin/blood-watch
#!/bin/sh
while :; do
    status=0
    { find src -type f -name '*.blood'; ls package.blood package.lock .env 2>/dev/null; } \
        | entr -n -d -r blood run "$@" || status=$?
    [ "$status" -eq 2 ] || exit "$status"
done
EOF

ENV PATH=/opt/blood:$PATH \
    HOME=/home/dev \
    BLOOD_TOOLCHAIN=local \
    BLOOD_TOOLCHAIN_AUTO=0
