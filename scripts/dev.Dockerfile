# Local dev toolchain for hosts where the prebuilt Blood toolchain can't build native deps
# (NixOS: Blood only trusts FHS header roots such as /usr/include). Used by scripts/blood.
FROM debian:trixie-slim

ARG BLOOD_VERSION=0.0.28
ARG BLOOD_SHA256_X86_64=6722f48ec0407017595c0539682077132385607710f1657e3766884a6483365b

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        ca-certificates clang curl git libc6-dev lld sqlite3 tzdata \
    && rm -rf /var/lib/apt/lists/*

RUN curl -fsSL -o /tmp/blood.tar.gz \
        "https://github.com/anomalyco/blood/releases/download/v${BLOOD_VERSION}/blood-${BLOOD_VERSION}-linux-x86_64.tar.gz" \
    && echo "${BLOOD_SHA256_X86_64}  /tmp/blood.tar.gz" | sha256sum -c - \
    && mkdir -p /opt/blood \
    && tar -xzf /tmp/blood.tar.gz -C /opt/blood \
    && rm /tmp/blood.tar.gz \
    && mkdir -m 1777 /home/dev

ENV PATH=/opt/blood:$PATH \
    HOME=/home/dev \
    BLOOD_TOOLCHAIN=local \
    BLOOD_TOOLCHAIN_AUTO=0
