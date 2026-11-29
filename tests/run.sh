#!/usr/bin/env bash
set -euo pipefail
cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.."
mode="${1:---devkit}"
case "$mode" in --devkit|--headless) ;; *) echo "Usage: $0 [--devkit|--headless]" >&2; exit 2 ;; esac
for tool in gnome-shell-test-tool dbus-run-session timeout zip glib-compile-schemas grep; do
    command -v "$tool" >/dev/null || { echo "Missing required command: $tool" >&2; exit 2; }
done
./pack.sh
export BLIP_TEST_ARTIFACT_DIR="${BLIP_TEST_ARTIFACT_DIR:-$PWD/artifacts/tests}"
mkdir -p "$BLIP_TEST_ARTIFACT_DIR"
log="$BLIP_TEST_ARTIFACT_DIR/${mode#--}.log"
wrapper=()
if [[ -n "${BLIP_TEST_SHELL_WRAPPER:-}" ]]; then
    wrapper=(--wrap "$BLIP_TEST_SHELL_WRAPPER")
fi
# Shell's crash marker and Wayland sockets must be private too. The upstream
# test tool isolates data/config but otherwise shares the host's runtime directory.
host_runtime="${XDG_RUNTIME_DIR:?A graphical user runtime is required}"
if [[ -n "${WAYLAND_DISPLAY:-}" && "$WAYLAND_DISPLAY" != /* ]]; then
    export WAYLAND_DISPLAY="$host_runtime/$WAYLAND_DISPLAY"
fi
export PIPEWIRE_RUNTIME_DIR="${PIPEWIRE_RUNTIME_DIR:-$host_runtime}"
test_runtime="$(mktemp -d "${TMPDIR:-/tmp}/blip-tests.XXXXXX")"
trap 'rm -rf -- "$test_runtime"' EXIT
export XDG_RUNTIME_DIR="$test_runtime"
if ! timeout 120 dbus-run-session -- env GTK_A11Y=none NO_AT_BRIDGE=1 \
    gnome-shell-test-tool "$mode" --disable-animations "${wrapper[@]}" \
    --extension "$PWD/dist/blip@dixonSolutions.shell-extension.zip" \
    "$PWD/tests/integration.js" >"$log" 2>&1; then
    cat "$log" >&2
    exit 1
fi
if ! grep -E 'BLIP TESTS PASSED' "$log" || grep -E 'JS ERROR|Script failed|Gjs-CRITICAL|Extension .*blip.*Error' "$log"; then
    echo "GNOME test failed; see $log" >&2
    exit 1
fi
printf 'GNOME test log: %s\n' "$log"
