# The compiler for the gate MDE ships: Debian's GNAT, for x86-64 and ARM64. scripts/build-sandbox-proxy.mjs builds this
# image. The prover has an image of its own (Dockerfile).
FROM --platform=linux/amd64 debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
RUN apt-get update -qq \
  && apt-get install -y -qq --no-install-recommends gnat-14=14.2.0-19 gnat-14-aarch64-linux-gnu=14.2.0-19cross1 >/dev/null \
  && rm -rf /var/lib/apt/lists/*
