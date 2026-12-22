#!/bin/sh
set -eu
cd "$(dirname "$0")"
swift build --product FreediveFocus -j 1
debug="$(swift build --show-bin-path)"
swiftc -swift-version 5 -j 1 -I "$debug" -D FREEDIVE_SWITCH \
  Sources/FreediveFocus/*.swift "$debug/PresenceCore.o" -o "$debug/FreediveSwitch"
