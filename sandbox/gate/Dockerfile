# The tools that prove and build the gate, each pinned by its checksum: GNATprove, the GNAT compiler and GPRbuild
# as the Alire project publishes them. `npm run gate` builds this image; it is not part of MDE.
FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979 AS download
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends curl ca-certificates >/dev/null
WORKDIR /opt
COPY tools.sha256 .
RUN set -e; base=https://github.com/alire-project/GNAT-FSF-builds/releases/download; \
  for tool in gnatprove-16.2.0-1/gnatprove-x86_64-linux-16.2.0-1 gnat-16.1.0-1/gnat-x86_64-linux-16.1.0-1 \
    gprbuild-26.0.0-1/gprbuild-x86_64-linux-26.0.0-1; do \
    curl -fsSL --retry 3 -O "$base/$tool.tar.gz" & done; wait; \
  sha256sum -c tools.sha256; \
  for tool in gnatprove gnat gprbuild; do mkdir $tool; tar -xzf $tool-*.tar.gz -C $tool --strip-components=1; done; \
  rm ./*.tar.gz

FROM debian:trixie-slim@sha256:faa19aad47c2bab02ff384beff2e98af8a452d6a089015a639b502e123d48979
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends libc6-dev >/dev/null && rm -rf /var/lib/apt/lists/*
COPY --from=download /opt /opt
ENV PATH=/opt/gnatprove/bin:/opt/gnat/bin:/opt/gprbuild/bin:/usr/local/bin:/usr/bin:/bin HOME=/tmp
