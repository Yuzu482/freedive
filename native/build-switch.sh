#!/bin/sh
set -eu
cd "$(dirname "$0")"
swift build --product FreediveFocus -j 1
debug="$(swift build --show-bin-path)"

# Keep the switch flag out of the observer and let SwiftPM resolve PresenceCore.
scratch=".build/switch"
swift build --scratch-path "$scratch" --product FreediveFocus -Xswiftc -DFREEDIVE_SWITCH -j 1
switch_debug="$(swift build --scratch-path "$scratch" --show-bin-path)"
cp "$switch_debug/FreediveFocus" "$debug/FreediveSwitch"
