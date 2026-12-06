#!/usr/bin/env bash
set -euo pipefail

assets=$(cd "${1:?Usage: test-install.sh RELEASE_ASSET_DIRECTORY vVERSION}" && pwd)
tag=${2:?Release tag required}
root=$(mktemp -d)
trap 'rm -rf -- "$root"' EXIT
mkdir -p "$root/tools" "$root/home" "$root/bin"
export FIXTURE_ASSETS="$assets" FIXTURE_TAG="$tag" FIXTURE_MODE=valid
export HOME="$root/home"
export XDG_CONFIG_HOME="$root/config" XDG_STATE_HOME="$root/state" XDG_CACHE_HOME="$root/cache"
export PATH="$root/tools:$PATH"

# Only the transport is substituted; the executable and installer are real
# release assets. Every unexpected URL or download fails the test.
cat > "$root/tools/curl" <<'SH'
#!/usr/bin/env bash
set -euo pipefail
url= output= latest=false
while [[ $# -gt 0 ]]; do
  case "$1" in
    --output|-o) output=$2; shift 2;;
    --write-out) latest=true; shift 2;;
    --proto|--tlsv1.2) if [[ $1 == --proto ]]; then shift 2; else shift; fi;;
    https://*) url=$1; shift;;
    *) shift;;
  esac
done
if $latest; then
  [[ $url == https://github.com/tassis/ramblings-core/releases/latest ]]
  printf 'https://github.com/tassis/ramblings-core/releases/tag/%s' "$FIXTURE_TAG"
  exit
fi
[[ $url == "https://github.com/tassis/ramblings-core/releases/download/$FIXTURE_TAG/"* ]]
name=${url##*/}
if [[ $FIXTURE_MODE == failed && $name == ramblings-* ]]; then exit 22; fi
cp "$FIXTURE_ASSETS/$name" "$output"
if [[ $FIXTURE_MODE == duplicate && $name == SHA256SUMS ]]; then cat "$FIXTURE_ASSETS/$name" >> "$output"; fi
if [[ $FIXTURE_MODE == missing && $name == SHA256SUMS ]]; then printf 'no checksums\n' > "$output"; fi
if [[ $FIXTURE_MODE == corrupt && $name == ramblings-* ]]; then printf 'corrupt' >> "$output"; fi
SH
chmod +x "$root/tools/curl"
installer="$assets/install.sh"
bash "$installer" --version "$tag" --bin-dir "$root/bin"
[[ $("$root/bin/ramblings" version) == "${tag#v}" ]]
item=$("$root/bin/ramblings" --json work create "Installer fixture" --project "$root/home")
mkdir -p "$XDG_CONFIG_HOME/ramblings"
printf 'preserve' > "$XDG_CONFIG_HOME/ramblings/fixture"
cp "$root/bin/ramblings" "$root/original"
for mode in corrupt failed duplicate missing; do
  if FIXTURE_MODE=$mode bash "$installer" --version "$tag" --bin-dir "$root/bin"; then
    echo "Expected $mode to fail" >&2
    exit 1
  fi
  cmp "$root/bin/ramblings" "$root/original"
done
cat > "$root/tools/uname" <<'SH'
#!/usr/bin/env bash
if [[ $1 == -m ]]; then echo unsupported; else echo Linux; fi
SH
chmod +x "$root/tools/uname"
if bash "$installer" --version "$tag" --bin-dir "$root/bin"; then
  echo "Unsupported architecture was accepted" >&2
  exit 1
fi
rm "$root/tools/uname"
bash "$installer" --version latest --bin-dir "$root/bin"
[[ $("$root/bin/ramblings" version) == "${tag#v}" ]]
[[ $(cat "$XDG_CONFIG_HOME/ramblings/fixture") == preserve ]]
[[ $("$root/bin/ramblings" --json work list --project "$root/home") == *"Installer fixture"* ]]
[[ $item == *"Installer fixture"* ]]
mkdir -p "$root/disabled-daemon"
printf '{"pluginsEnabled":false}' > "$root/disabled-daemon/config.json"
export FIXTURE_DAEMON="$root/disabled-daemon"
cat > "$root/tools/paseo" <<'SH'
#!/usr/bin/env bash
[[ "$*" == "daemon status --json" ]] || exit 33
printf '{"home":"%s","localDaemon":"running","connectedDaemon":"reachable"}\n' "$FIXTURE_DAEMON"
SH
chmod +x "$root/tools/paseo"
if command -v jq >/dev/null; then
  if bash "$installer" --version "$tag" --bin-dir "$root/bin" --integration paseo; then
    echo "Disabled Paseo plugins were accepted" >&2
    exit 1
  fi
  cmp "$root/bin/ramblings" "$root/original"
  [[ $(cat "$root/disabled-daemon/config.json") == '{"pluginsEnabled":false}' ]]
fi
cat > "$root/tools/omp" <<'SH'
#!/usr/bin/env bash
exit 33
SH
chmod +x "$root/tools/omp"
bash "$installer" --version "$tag" --bin-dir "$root/bin" --integration omp --integration-dir "$root/integrations"
cmp "$root/integrations/$tag/omp/index.ts" <(unzip -p "$assets/ramblings-integrations-$tag.zip" omp/index.ts)
printf 'user change' > "$root/integrations/$tag/omp/index.ts"
if bash "$installer" --version "$tag" --bin-dir "$root/bin" --integration omp --integration-dir "$root/integrations"; then
  echo "Changed integration was accepted" >&2
  exit 1
fi
[[ $(cat "$root/integrations/$tag/omp/index.ts") == 'user change' ]]
echo "Native installer smoke passed ($tag)"
