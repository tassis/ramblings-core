#!/usr/bin/env bash
set -euo pipefail

repo=https://github.com/tassis/ramblings-core
tag=latest
bin_dir="$HOME/.local/bin"
integration_dir="${XDG_DATA_HOME:-$HOME/.local/share}/ramblings/integrations"
integrations=()
die() { echo "Ramblings: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null || die "Required command not found: $1"; }
download() { curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location "$1" --output "$2"; }

while [[ $# -gt 0 ]]; do
  case "$1" in
    --version) [[ $# -ge 2 ]] || die "Missing version"; tag=$2; shift 2 ;;
    --bin-dir) [[ $# -ge 2 ]] || die "Missing bin directory"; bin_dir=$2; shift 2 ;;
    --integration-dir) [[ $# -ge 2 ]] || die "Missing integration directory"; integration_dir=$2; shift 2 ;;
    --integration)
      [[ $# -ge 2 ]] || die "Missing integration name"
      case "$2" in paseo|opencode|omp) integrations+=("$2");; *) die "Unknown integration: $2";; esac
      shift 2 ;;
    --help) echo "Usage: bash install.sh [--version latest|vVERSION] [--integration paseo|opencode|omp]... [--bin-dir DIR] [--integration-dir DIR]"; exit 0 ;;
    *) die "Unknown option: $1" ;;
  esac
done
need curl
case "$(uname -s)" in Linux) os=linux;; Darwin) os=darwin;; *) die "Unsupported OS; use PowerShell on Windows";; esac
case "$(uname -m)" in x86_64|amd64) arch=amd64;; aarch64|arm64) arch=arm64;; *) die "Unsupported architecture: $(uname -m)";; esac
if [[ $os == darwin ]] && [[ $(sysctl -in sysctl.proc_translated 2>/dev/null || true) == 1 ]]; then arch=arm64; fi
if [[ $tag == latest ]]; then
  url=$(curl --proto '=https' --tlsv1.2 --fail --silent --show-error --location --head --output /dev/null --write-out '%{url_effective}' "$repo/releases/latest")
  [[ $url == "$repo/releases/tag/"* ]] || die "No stable release found"
  tag=${url##*/}
fi
[[ $tag =~ ^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$ ]] || die "Invalid release tag: $tag"
version=${tag#v}
asset="ramblings-${tag}-${os}-${arch}"
archive="ramblings-integrations-${tag}.zip"
base="$repo/releases/download/$tag"
if command -v sha256sum >/dev/null; then hash() { sha256sum "$1" | awk '{print $1}'; }
elif command -v shasum >/dev/null; then hash() { shasum -a 256 "$1" | awk '{print $1}'; }
else die "Install sha256sum or shasum to verify downloads"; fi

# Check selected host prerequisites before modifying any installation.
for integration in "${integrations[@]+"${integrations[@]}"}"; do
  case "$integration" in
    paseo)
      need paseo; need jq; need git
      daemon=$(paseo daemon status --json) || die "Start the local Paseo daemon first"
      jq -e '.localDaemon == "running" and .connectedDaemon == "reachable"' <<< "$daemon" >/dev/null || die "Start the local Paseo daemon first"
      home=$(jq -er '.home' <<< "$daemon") || die "Cannot resolve local Paseo home"
      jq -e '.pluginsEnabled == true' "$home/config.json" >/dev/null ||
        die "Paseo plugins are disabled. Review trusted-code permissions in Paseo Settings before enabling them yourself."
      refs=$(git ls-remote "$repo.git" "refs/tags/$tag" "refs/tags/$tag^{}") || die "Cannot resolve Paseo release tag $tag"
      expected_commit=$(awk -v ref="refs/tags/$tag" '$2 == ref {direct=$1} $2 == ref "^{}" {peeled=$1} END {print (peeled ? peeled : direct)}' <<< "$refs")
      [[ $expected_commit =~ ^[0-9a-f]{40}$ ]] || die "Paseo release tag $tag does not exist"
      ;;
    opencode) need opencode; need npm; need unzip ;;
    omp) need omp; need unzip ;;
  esac
done

tmp=$(mktemp -d)
pending_binary=
integration_lock=
trap 'rm -rf -- "$tmp"; [[ -z $pending_binary ]] || rm -f -- "$pending_binary"; [[ -z $integration_lock ]] || rm -rf -- "$integration_lock"' EXIT
download "$base/SHA256SUMS" "$tmp/SHA256SUMS" || die "Checksum download failed for $tag"
verify_download() {
  local name=$1 expected actual
  expected=$(awk -v name="$name" '$2 == name || $2 == "*" name {print $1}' "$tmp/SHA256SUMS")
  [[ $expected =~ ^[a-fA-F0-9]{64}$ ]] || die "No unique valid checksum for $name"
  download "$base/$name" "$tmp/$name" || die "Download failed: $name"
  actual=$(hash "$tmp/$name")
  [[ $(echo "$expected" | tr 'A-F' 'a-f') == "$actual" ]] || die "SHA256 mismatch: $name"
}
verify_download "$asset"
chmod 755 "$tmp/$asset"
[[ $("$tmp/$asset" version) == "$version" ]] || die "Downloaded executable version does not match $tag"
for integration in "${integrations[@]+"${integrations[@]}"}"; do
  if [[ $integration == opencode || $integration == omp ]]; then
    if [[ ! -f "$tmp/$archive" ]]; then
      verify_download "$archive"
      unzip -q "$tmp/$archive" -d "$tmp/integrations"
    fi
  fi
done

mkdir -p "$bin_dir"
pending_binary=$(mktemp "$bin_dir/.ramblings-install.XXXXXX")
cp "$tmp/$asset" "$pending_binary"
chmod 755 "$pending_binary"
mv -f -- "$pending_binary" "$bin_dir/ramblings"
pending_binary=
echo "Installed Ramblings $version: $bin_dir/ramblings"
case ":$PATH:" in *":$bin_dir:"*) ;; *) echo "Add $bin_dir to your PATH manually, or set RAMBLINGS_BIN to $bin_dir/ramblings on the host.";; esac

for integration in "${integrations[@]+"${integrations[@]}"}"; do
  case "$integration" in
    paseo)
      plugins=$(paseo plugin ls --json) || die "Core installed; cannot inspect Paseo plugins"
      matches=$(jq -c '[.[] | select(.installation.identity.kind == "git" and .installation.identity.remote == "https://github.com/tassis/ramblings-core.git" and .installation.identity.pluginPath == "integrations/paseo")]' <<< "$plugins")
      count=$(jq 'length' <<< "$matches")
      if [[ $count == 1 ]]; then
        id=$(jq -r '.[0].id' <<< "$matches")
        jq -e '.[0].enabled == true' <<< "$matches" >/dev/null || die "Core installed; Paseo plugin $id is disabled. Enable it explicitly in Paseo."
        paseo plugin update "$id" --ref "$expected_commit" || die "Core installed; Paseo update failed"
      elif [[ $count == 0 ]]; then
        id=ramblings-paseo
        jq -e --arg id "$id" 'all(.[]; .id != $id)' <<< "$plugins" >/dev/null || die "Core installed; Paseo ID $id belongs to a different source. Review it manually."
        paseo plugin install "git:https://github.com/tassis/ramblings-core.git:integrations/paseo" --ref "$expected_commit" --id "$id" || die "Core installed; Paseo installation failed"
      else die "Core installed; multiple Ramblings Paseo installations found. Choose one manually."; fi
      paseo plugin ls "$id" --json | jq -e --arg id "$id" --arg commit "$expected_commit" \
        'any(.[]; .id == $id and .enabled and .status == "running" and .installation.currentRevision == $commit)' >/dev/null ||
        die "Core installed; Paseo plugin $id is not running at the requested release commit. Check plugin logs."
      echo "Paseo plugin $id running. Open Ramblings on this daemon and choose Check again to verify its executable and version; daemon PATH may differ from this shell."
      ;;
    opencode|omp)
      target="$integration_dir/$tag/$integration"
      if [[ -e $target ]]; then
        for file in "$tmp/integrations/$integration/"*; do
          cmp -s "$file" "$target/$(basename "$file")" ||
            die "Core installed; existing $integration directory differs from the verified release: $target. Review or choose another integration directory."
        done
        if [[ $integration == opencode ]]; then
          (cd "$target" && npm ls --omit=dev --all >/dev/null) || die "Core installed; existing OpenCode dependencies are incomplete. Review $target."
        fi
        echo "Existing $integration $tag directory preserved: $target"
      else
        mkdir -p "$(dirname "$target")"
        lock="$target.install.lock"
        mkdir "$lock" || die "Core installed; another installer is preparing $target"
        integration_lock=$lock
        staging="$lock/package"
        mkdir "$staging"
        cp -R "$tmp/integrations/$integration/." "$staging/"
        if [[ $integration == opencode ]]; then
          (cd "$staging" && npm ci --omit=dev --ignore-scripts) || die "Core installed; OpenCode dependencies failed"
        fi
        # A concurrent installer must not move staging into an existing target.
        if [[ -e $target ]]; then die "Core installed; integration destination appeared concurrently: $target"; fi
        mv -- "$staging" "$target"
        rmdir "$integration_lock"
        integration_lock=
      fi
      if [[ $integration == opencode ]]; then echo "OpenCode: explicitly configure plugins: [\"file://$target\"] (preserve your other entries)."
      else echo "OMP: explicitly launch with -e \"$target/index.ts\"; see its README for role flags."; fi
      ;;
  esac
done
