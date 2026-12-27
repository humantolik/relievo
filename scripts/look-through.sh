#!/bin/zsh
# look-through.sh <app> [dist]: fails if the app isn't whole, is sealed with a person's
# certificate, or has anything of this computer in it, or a word of `.private-words`
# (scripts/export.mjs). The page is packed inside the program, where no word can be
# found: so what was packed, `dist`, is looked through too.
set -u
app="$1"; bad=0
no() { echo "NO: $1"; bad=1 }
codesign --verify --deep --strict "$app" || no "the seal is broken"
seal=$(codesign -dv --verbose=4 "$app" 2>&1)
echo "$seal" | grep -q "^Signature=adhoc" || no "not sealed ad hoc"
echo "$seal" | grep -q "^Authority" && no "a certificate, with its owner's name"
page="${2:-}"; [ -d "$page" ] || no "no page to look through (dist)"
own="$(git rev-parse --path-format=absolute --git-common-dir)/../.private-words"
[ -f "$own" ] || no "no list of private words at $own"
words=("$(id -un)" "$HOME" "$(scutil --get LocalHostName 2>/dev/null)" "$(git config user.email)" ${(f)"$(security find-identity -v -p codesigning | sed -nE 's/.*: ([^ ]+@[^ ]+) .*/\1/p')"} ${(f)"$(cat "$own" 2>/dev/null)"})
python3 -I - "$app" "$page" $words <<'PY' || bad=1
import os, sys, unicodedata
places, words = sys.argv[1:3], {unicodedata.normalize("NFC", w.strip()).lower() for w in sys.argv[3:] if len(w.strip()) > 2}
bad = 0
for place in filter(None, places):
    for folder, _, names in os.walk(place):
        for name in names:
            path = os.path.join(folder, name)
            data = open(path, "rb").read()
            # As UTF-8 and as UTF-16 (from an even and an odd byte), whatever else is in the file.
            # What isn't text keeps its place: with it left out, letters that aren't neighbours
            # made a word in the packed page (0.2.0).
            told = "\n".join([path[len(place):], data.decode("utf-8", "replace"), data.decode("utf-16-le", "replace"), data[1:].decode("utf-16-le", "replace")])
            told = unicodedata.normalize("NFC", told).lower()
            for word in words:
                if word in told: bad = 1; print(f"NO: “{word}” in {path}, {told.count(word)} times")
sys.exit(bad)
PY
[ -f "$app/Contents/Resources/LICENSE" ] && [ -f "$app/Contents/Resources/THIRD-PARTY-NOTICES.txt" ] || no "no licences in it"
[ $bad = 0 ] && echo "looked through: whole, sealed ad hoc, nothing of this computer in it, $(du -sh "$app" | cut -f1 | tr -d ' ')"
exit $bad
