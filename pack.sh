#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")"
glib-compile-schemas --strict schemas
mkdir -p dist
zip -q -r -FS dist/blip@dixonSolutions.shell-extension.zip metadata.json extension.js prefs.js sound-player.js schemas icons sounds COPYING
