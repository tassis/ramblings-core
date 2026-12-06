#!/usr/bin/env bash
set -euo pipefail

tag=${1:?Usage: build-release.sh vVERSION [output directory]}
out=${2:-dist}
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]] || { echo "Invalid release tag: $tag" >&2; exit 1; }
version=${tag#v}
cd "$(dirname "$0")/.."
python3 - "$version" <<'PY'
import json, pathlib, re, sys
for host in ("paseo", "opencode", "omp"):
    package = json.loads(pathlib.Path(f"integrations/{host}/package.json").read_text())
    if package["version"] != sys.argv[1]:
        raise SystemExit(f"{host} package version must match release tag {sys.argv[1]}")
source = pathlib.Path("integrations/paseo/shared/release.ts").read_text()
if not re.search(r'export const releaseVersion = "' + re.escape(sys.argv[1]) + r'";', source):
    raise SystemExit("Paseo Core compatibility version must match release tag")
PY
mkdir -p "$out"
for os in linux darwin windows; do
  for arch in amd64 arm64; do
    asset="ramblings-${tag}-${os}-${arch}"
    [[ $os != windows ]] || asset+=.exe
    CGO_ENABLED=0 GOOS=$os GOARCH=$arch go build -mod=readonly -trimpath -buildvcs=false \
      -ldflags="-s -w -X main.version=$version" -o "$out/$asset" ./cmd/ramblings
  done
done
python3 - "$out/ramblings-integrations-${tag}.zip" <<'PY'
import pathlib, sys, zipfile
with zipfile.ZipFile(sys.argv[1], "w", compression=zipfile.ZIP_DEFLATED) as archive:
    for host in ("opencode", "omp"):
        for name in ("index.ts", "drafting.ts", "package.json", "package-lock.json", "presets.example.json", "README.md"):
            path = pathlib.Path("integrations") / host / name
            info = zipfile.ZipInfo(f"{host}/{name}")
            info.compress_type = zipfile.ZIP_DEFLATED
            info.external_attr = 0o100644 << 16
            archive.writestr(info, path.read_bytes())
PY
cp scripts/install.sh scripts/install.ps1 "$out/"
(
  cd "$out"
  sha256sum "ramblings-${tag}-"* "ramblings-integrations-${tag}.zip" install.sh install.ps1 > SHA256SUMS
)
