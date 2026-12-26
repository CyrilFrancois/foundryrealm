#!/usr/bin/env bash
# Build module.zip from the committed files Foundry needs and publish the GitHub release v<version> with module.json + module.zip.
# The same script serves each module's repo: the module's id is the repo's name. Run from anywhere:
#   bash tools/release.sh [--build-only]
# Needs: python (3.8+), git, gh signed in with write access to the repo.
set -euo pipefail
cd "$(dirname "$0")/.."
PY=$(command -v python3 || command -v python)
OUT=dist
rm -rf "$OUT"; mkdir -p "$OUT"

# The manifest must name this very release, and every file it points to must be in the zip.
"$PY" - "$OUT/module.zip" <<'PYEOF'
import json, subprocess, sys, zipfile
m = json.load(open("module.json", encoding="utf-8"))
base = f"https://github.com/CyrilFrancois/{m['id']}/releases"
for key, want in (("manifest", f"{base}/latest/download/module.json"), ("download", f"{base}/download/v{m['version']}/module.zip")):
    if m.get(key) != want:
        sys.exit(f"module.json {key} is {m.get(key)!r}, expected {want!r}")
tracked = subprocess.run(["git", "ls-files"], capture_output=True, text=True, check=True).stdout.split("\n")
keep = [f for f in tracked if f and not f.startswith((".git", "tools/", "docs/")) and f != "ROADMAP.md"]
need = [m["readme"], m["license"], *m.get("esmodules", []), *m.get("styles", []), *(x["path"] for x in m["languages"])]
missing = [f for f in need if f not in keep]
if missing:
    sys.exit(f"named in module.json but not committed: {missing}")
with zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED) as z:
    for f in keep:
        z.write(f, f)
print(f"zip: {len(keep)} files")
PYEOF
cp module.json "$OUT/module.json"
VERSION=$("$PY" -c "import json;print(json.load(open('module.json',encoding='utf-8'))['version'])" | tr -d '\r')
TITLE=$("$PY" -X utf8 -c "import json;print(json.load(open('module.json',encoding='utf-8'))['title'])" | tr -d '\r')
TAG="v$VERSION"

[ "${1:-}" = "--build-only" ] && { echo "built $OUT/ for $TAG"; exit 0; }

if [ -n "$(git status --porcelain)" ]; then echo "working tree not clean: commit first" >&2; exit 1; fi
# An existing tag must already name this commit: a zip built from newer files under an old tag would lie.
if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  [ "$(git rev-parse "$TAG^{commit}")" = "$(git rev-parse HEAD)" ] || { echo "$TAG already tags another commit: bump the version" >&2; exit 1; }
else
  git tag -a "$TAG" -m "$TITLE $VERSION"
fi
if gh release view "$TAG" >/dev/null 2>&1; then echo "release $TAG already exists: bump the version" >&2; exit 1; fi
git push origin "$TAG"
gh release create "$TAG" "$OUT/module.json" "$OUT/module.zip" --title "$TITLE $VERSION" --notes-file "tools/notes-$VERSION.md"
echo "released $TAG"
