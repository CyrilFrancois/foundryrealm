#!/usr/bin/env bash
# Build module.zip from the shipped files only and publish the GitHub release v<version> with module.json + module.zip.
# Run from the repo root in Git Bash (or any bash): bash tools/release.sh [--build-only]
# Needs: python (3.8+), git, gh signed in with write access to the repo.
set -euo pipefail
cd "$(dirname "$0")/.."

PY=$(command -v python3 || command -v python)
VERSION=$("$PY" -c "import json;print(json.load(open('module.json',encoding='utf-8'))['version'])")
TAG="v$VERSION"
OUT=dist
rm -rf "$OUT"; mkdir -p "$OUT"

# The manifest's download URL must name this very release, or Foundry installs another version.
"$PY" - "$VERSION" <<'EOF'
import json, sys
v = sys.argv[1]
d = json.load(open("module.json", encoding="utf-8"))
want = f"https://github.com/CyrilFrancois/foundryrealm/releases/download/v{v}/module.zip"
if d.get("download") != want:
    sys.exit(f"module.json download is {d.get('download')!r}, expected {want!r}")
if d.get("manifest") != "https://github.com/CyrilFrancois/foundryrealm/releases/latest/download/module.json":
    sys.exit("module.json manifest is not the stable latest URL")
EOF

# Shipped files: exactly what Foundry loads, nothing from tools/, dist/ or git.
"$PY" - "$OUT/module.zip" <<'EOF'
import sys, zipfile, pathlib
files = ["module.json", "README.md", "LICENSE"] + sorted(str(p).replace("\\", "/") for p in pathlib.Path("scripts").glob("*.js")) + sorted(str(p).replace("\\", "/") for p in pathlib.Path("lang").glob("*.json"))
with zipfile.ZipFile(sys.argv[1], "w", zipfile.ZIP_DEFLATED) as z:
    for f in files:
        z.write(f, f)
print("zip:", ", ".join(files))
EOF
cp module.json "$OUT/module.json"

[ "${1:-}" = "--build-only" ] && { echo "built $OUT/ for $TAG"; exit 0; }

if [ -n "$(git status --porcelain)" ]; then echo "working tree not clean: commit first" >&2; exit 1; fi
# An existing tag must already name this commit: a zip built from newer files under an old tag would lie.
if git rev-parse -q --verify "refs/tags/$TAG" >/dev/null; then
  [ "$(git rev-parse "$TAG^{commit}")" = "$(git rev-parse HEAD)" ] || { echo "$TAG already tags another commit: bump the version" >&2; exit 1; }
else
  git tag -a "$TAG" -m "FoundryRealm $VERSION"
fi
if gh release view "$TAG" >/dev/null 2>&1; then echo "release $TAG already exists: bump the version" >&2; exit 1; fi
git push origin "$TAG"
gh release create "$TAG" "$OUT/module.json" "$OUT/module.zip" --title "FoundryRealm $VERSION" --notes-file "tools/notes-$VERSION.md"
echo "released $TAG"
