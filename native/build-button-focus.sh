#!/bin/sh
# Only this separate helper contains the opt-in button -> checkbox writer.
set -eu
cd "$(dirname "$0")"
swift build --product FreediveFocus -j 1
debug="$(swift build --show-bin-path)"
swiftc -swift-version 5 -j 1 -I "$debug" -D FREEDIVE_BUTTON_STEP \
  Sources/FreediveFocus/*.swift "$debug/PresenceCore.o" -o "$debug/FreediveButtonFocus"
"$debug/FreediveButtonFocus" --button-version
