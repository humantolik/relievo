#!/bin/zsh
# Real-window check: a page's images are shown in the running Relievo app,
# through its relievo:// protocol: one in the page's _assets folder (where
# uploads go), one stored in the page's folder itself (before FORMAT v0.2),
# and one in a folder named with ':' (Finder's spelling of a typed '/'),
# linked with './' as the app writes it and without, as older versions did.
set -e
cd "$(dirname "$0")/../.."
WORK=$(mktemp -d -t relievo-e2e)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/ws/My Page/_assets" "$WORK/ws/Q1:Q2/_assets" "$WORK/ws/.notebook-app"
# Marked with the app's format, so no format question shows above the page.
printf '{"format": "0.9"}\n' > "$WORK/ws/.notebook-app/format.json"
printf 'Text.\n\n![](My%%20Page/_assets/dot%%20one.png)\n\n![](My%%20Page/old%%20one.png)\n\n![](./Q1:Q2/_assets/colon.png)\n\n![](Q1:Q2/_assets/colon.png)\n' > "$WORK/ws/My Page.md"
# A 1x1 PNG.
echo 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==' | base64 -d > "$WORK/ws/My Page/_assets/dot one.png"
cp "$WORK/ws/My Page/_assets/dot one.png" "$WORK/ws/My Page/old one.png"
cp "$WORK/ws/My Page/_assets/dot one.png" "$WORK/ws/Q1:Q2/_assets/colon.png"

if pgrep -f '^([^ ]*/)?target/debug/relievo$' >/dev/null; then
  echo "Relievo (dev) is already running; quit it first." >&2
  exit 1
fi
RELIEVO_E2E_WORKSPACE="$WORK/ws" RELIEVO_E2E_OPEN="My Page.md" RELIEVO_E2E_REPORT="$WORK/report.json" \
  pnpm tauri dev "$@" > "$WORK/app.log" 2>&1 &
RESULT=""
for _ in $(seq 1 240); do
  # All four images, not just some of them.
  if [ -f "$WORK/report.json" ] && [ "$(grep -o '"loaded":true' "$WORK/report.json" | wc -l | tr -d ' ')" = 4 ]; then RESULT=ok; break; fi
  sleep 0.5
done
PID=$(pgrep -f '^([^ ]*/)?target/debug/relievo$' | head -1)
grep -o '"images":\[[^]]*\]' "$WORK/report.json" || true
osascript -e "tell application \"System Events\" to tell (first process whose unix id is $PID) to click menu item \"Quit Relievo\" of menu 1 of menu bar item 2 of menu bar 1" >/dev/null 2>&1 || kill "$PID"
wait 2>/dev/null || true
[ "$RESULT" = ok ] && echo "PASS: all four images are shown." || { echo "FAIL: the images did not all load."; exit 1; }
