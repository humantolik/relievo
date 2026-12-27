#!/bin/zsh
# The app as people download it: built, sealed, and looked through for anything of the
# computer it was built on. Publishes nothing.
#   scripts/release.sh [--trial]     --trial: another name and id, to try it beside the app
# Sealed "ad hoc": it says the app is whole, not who made it (that takes a paid Apple
# account). So macOS asks once, at the first start: README, "Install".
set -eu
if [ ! -f "$(git rev-parse --path-format=absolute --git-common-dir)/../.private-words" ]; then
  echo "This makes the download for GitHub, and first wants a list of words that must not be in it:"
  echo "a file .private-words at the repository's root (not committed), one word a line."
  echo "To build the app for yourself: pnpm tauri build --bundles app"; exit 1
fi
cd "${0:A:h}/.."
out="$PWD/release"
rm -rf "$out"; mkdir -p "$out"

if [ "${1:-}" != --trial ] && [ -n "$(git status --porcelain)" ]; then echo "NO: what is built has to be committed"; exit 1; fi
node scripts/notices.mjs --check
config='{"bundle":{"macOS":{"signingIdentity":"-"},"resources":{"../LICENSE":"LICENSE","../THIRD-PARTY-NOTICES.txt":"THIRD-PARTY-NOTICES.txt"}}}'
[ "${1:-}" = --trial ] && config="${config%\}},\"productName\":\"Release Trial\",\"identifier\":\"local.release.trial\"}"

# Panics name the source file they come from. Without this, with its whole path: the
# name of the person's account is then in the app, hundreds of times.
sep=$'\x1f'
flags=(--remap-path-prefix="$HOME/.cargo/registry/src"=crates --remap-path-prefix="$HOME/.cargo"=cargo --remap-path-prefix="$(rustc --print sysroot)"=rust --remap-path-prefix="$PWD"=app --remap-path-prefix="$HOME"=home)
export CARGO_ENCODED_RUSTFLAGS="${(pj:\x1f:)flags}"
export CFLAGS="-ffile-prefix-map=$HOME=home" CARGO_TARGET_DIR="$PWD/src-tauri/target/release-app"
# (An app of an earlier build, left there, was once taken for the new one.)
rm -rf "$CARGO_TARGET_DIR/release/bundle"
tauri=(env -u APPLE_SIGNING_IDENTITY -u APPLE_CERTIFICATE -u APPLE_DEVELOPMENT_TEAM ./node_modules/.bin/tauri)
$tauri build --no-bundle --config "$config"
# Xcode's icon compiler works through a helper that stays; one that was started from inside
# the bundler answers "Bad file descriptor" to everyone. So a fresh one is started here.
pkill -x ibtoold || true
icon=(src-tauri/icons/*.icon(N))
if [ ${#icon} = 1 ]; then
  try=$(mktemp -d); cp -R "$icon[1]" "$try/Icon.icon"
  xcrun actool "$try/Icon.icon" --compile "$try" --app-icon Icon --platform macosx --minimum-deployment-target 26.0 --output-partial-info-plist "$try/p.plist" > "$try/log" 2>&1 || true
  [ -f "$try/Assets.car" ] || { cat "$try/log"; echo "NO: Xcode doesn't take the icon"; exit 1; }
  rm -rf "$try"
fi
$tauri bundle --bundles app --config "$config"

apps=("$CARGO_TARGET_DIR"/release/bundle/macos/*.app)
[ ${#apps} = 1 ] || { echo "NO: ${#apps} apps were built, not one"; exit 1; }
app="${apps[1]}"
ditto "$app" "$out/${app:t}"; app="$out/${app:t}"
scripts/look-through.sh "$app" dist
# It is the app of this name and version, and what is in it is what was built just now.
is() { /usr/libexec/PlistBuddy -c "Print :$1" "$app/Contents/Info.plist" }
want=$(node -p 'const c = require("./src-tauri/tauri.conf.json"); `${c.productName} ${c.version} ${c.identifier}`')
[ "${1:-}" = --trial ] || [ "$(is CFBundleName) $(is CFBundleShortVersionString) $(is CFBundleIdentifier)" = "$want" ] || { echo "NO: this isn't $want"; exit 1; }
if [ ${#icon} = 1 ]; then [ -f "$app/Contents/Resources/Assets.car" ] && [ -n "$(is CFBundleIconName)" ] || { echo "NO: the icon that turns dark isn't in it"; exit 1; }; fi
version=$(is CFBundleShortVersionString)
zip="$out/${${app:t:r}// /-}-$version-apple-silicon.zip"
ditto -c -k --keepParent "$app" "$zip"
git rev-parse HEAD > "$out/built-from.txt"
(cd "$out" && shasum -a 256 "${zip:t}" | tee "${zip:t}.sha256")
