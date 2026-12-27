#!/bin/zsh
# Real-window check: drags a block by its handle in the running Relievo app
# (pnpm tauri dev) with real mouse events and checks the saved file.
# Needs Accessibility permission for the terminal (System Settings → Privacy
# & Security → Accessibility). It warns out loud and waits 10 seconds first, and
# says when it's over. If the mouse moves by hand it stops, says so, and starts
# again after a new warning: such a run is no app failure.
#
#   pnpm e2e:drag                 # current settings
#   pnpm e2e:drag --config '{…}'  # extra `tauri dev` arguments
cd "$(dirname "$0")/../.."
WORK=$(mktemp -d -t relievo-e2e)
trap 'rm -rf "$WORK"' EXIT
swiftc -O test/e2e/drag-block.swift -o "$WORK/drag-block" || exit 1

if pgrep -f '^([^ ]*/)?target/debug/relievo$' >/dev/null; then
  echo "Relievo (dev) is already running; quit it first." >&2
  exit 1
fi

for attempt in 1 2 3; do
  node test/e2e/hands-off.mjs warn
  rm -rf "$WORK/ws" "$WORK/report.json"
  mkdir -p "$WORK/ws/.notebook-app"
  printf 'First block.\n\nSecond block.\n\nThird block.\n' > "$WORK/ws/Three.md"
  # Marked with the app's format, so no format question shows above the page.
  printf '{"format": "0.9"}\n' > "$WORK/ws/.notebook-app/format.json"
  RELIEVO_E2E_WORKSPACE="$WORK/ws" RELIEVO_E2E_OPEN=Three.md RELIEVO_E2E_REPORT="$WORK/report.json" \
    pnpm tauri dev "$@" > "$WORK/app.log" 2>&1 &
  for _ in $(seq 1 240); do
    pgrep -f '^([^ ]*/)?target/debug/relievo$' >/dev/null && [ -f "$WORK/report.json" ] && break
    sleep 0.5
  done
  PID=$(pgrep -f '^([^ ]*/)?target/debug/relievo$' | head -1)

  "$WORK/drag-block" "$WORK/report.json" "$PID"
  DRIVER=$?
  sleep 2
  SAVED=$(cat "$WORK/ws/Three.md")

  osascript -e "tell application \"System Events\" to tell (first process whose unix id is $PID) to click menu item \"Quit Relievo\" of menu 1 of menu bar item 2 of menu bar 1" >/dev/null 2>&1 || kill "$PID"
  wait 2>/dev/null || true

  if [ "$DRIVER" = 5 ]; then
    node test/e2e/hands-off.mjs interrupted
    sleep 2
    continue
  fi
  node test/e2e/hands-off.mjs done
  EXPECTED=$'Second block.\n\nFirst block.\n\nThird block.'
  if [ "$SAVED" = "$EXPECTED" ]; then
    echo "PASS: the block moved and the new order was saved."
    exit 0
  fi
  echo "FAIL: saved file is:"; echo "$SAVED"
  exit 1
done
node test/e2e/hands-off.mjs done
echo "Stopped: the mouse moved by hand in 3 runs. This isn't an app failure."
exit 4
