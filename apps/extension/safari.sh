#!/bin/sh
# Build the Safari web extension and convert it into an Xcode project under apps/extension/safari/.
# Requires macOS with Xcode (safari-web-extension-converter).
set -eu
cd "$(dirname "$0")"
node build.mjs safari
rm -rf safari
mkdir -p safari
# The converter appends ".Extension" to the identifier and derives the parent app id from its prefix;
# this value keeps the app and extension bundle identifiers aligned.
xcrun safari-web-extension-converter dist-safari \
  --project-location safari \
  --app-name StreamSync \
  --bundle-identifier dev.streamsync.StreamSync \
  --macos-only --copy-resources --no-open --no-prompt
echo "Open safari/StreamSync/StreamSync.xcodeproj in Xcode, choose a signing team, and run the StreamSync app."
