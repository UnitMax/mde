#!/bin/sh
# Compiles a program of the gate inside the image of compiler.Dockerfile: compile.sh <amd64|arm64> <main> <output file>
# The source is in /src. The result needs nothing but the Linux kernel.
set -eu
case $1 in
  amd64) tool=x86_64-linux-gnu ;;
  arm64) tool=aarch64-linux-gnu ;;
  *) echo "unknown processor $1" >&2; exit 2 ;;
esac
work=$(mktemp -d)
cd "$work"
"$tool-gcc-14" -c -O2 -std=c17 -D_GNU_SOURCE -Wall -Wextra -Werror -fstack-protector-strong /src/src/gate_net.c
"$tool-gnatmake-14" -q -aI/src/src -aI/src/main -aI/src/check "$2" \
  -cargs -gnat2022 -gnatwa -gnatwe -gnatyx -O2 -fstack-check \
  -bargs -static \
  -largs gate_net.o -static -s -Wl,--build-id=none -Wl,-z,noexecstack
mkdir -p "$(dirname "$3")"
cp "$2" "$3"
