#!/bin/sh
# Exercise the standalone Swift encoder with synthetic frames only.
set -eu
cd "$(dirname "$0")/../.."
out=$(mktemp -d "${TMPDIR:-/tmp}/freedive-swift.XXXXXXXX")
trap 'rm -f "$out/fixture" "$out/packets.ndjson" "$out/gaps.ndjson" && rmdir "$out"' EXIT
sender=experiments/visual-p1/FrameSender.swift
swiftc -j 1 -swift-version 5 -module-cache-path .build/visual-p1/swift-cache "$sender" \
  tests/visual-p1/FrameSenderFixture.swift -o "$out/fixture"
export P1_PACKETS="$out/packets.ndjson" P1_GAPS="$out/gaps.ndjson"
"$out/fixture" > "$P1_PACKETS"
"$out/fixture" gaps > "$P1_GAPS"

node --test --test-concurrency=1 "tests/visual-p1/*.test.mjs"
