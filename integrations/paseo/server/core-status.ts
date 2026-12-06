import { execFileSync } from "node:child_process";
import { releaseVersion } from "../shared/release";
import type { CoreStatus } from "../shared/contract";

export const binary = () => process.env.RAMBLINGS_BIN || "ramblings";

export function coreStatus(): CoreStatus {
  const required = releaseVersion;
  const tag = `v${required}`;
  const platform = process.platform;
  const machine = platform === "win32"
    ? (process.env.PROCESSOR_ARCHITEW6432 || process.env.PROCESSOR_ARCHITECTURE || process.arch).toLowerCase()
    : process.arch;
  const arch = machine === "x64" || machine === "x86_64" ? "amd64" : machine === "aarch64" ? "arm64" : machine;
  const executable = binary();
  const base = `https://github.com/tassis/ramblings-core/releases/download/${tag}`;
  const supportedArchitecture = arch === "amd64" || arch === "arm64";
  const command = !supportedArchitecture ? null : platform === "win32" ? [
    "& {",
    "  $ErrorActionPreference = 'Stop'",
    "  $dir = Join-Path ([IO.Path]::GetTempPath()) ('ramblings-setup-' + [Guid]::NewGuid())",
    "  New-Item -ItemType Directory -Path $dir | Out-Null",
    "  try {",
    `    Invoke-WebRequest -UseBasicParsing '${base}/SHA256SUMS' -OutFile (Join-Path $dir 'SHA256SUMS')`,
    `    Invoke-WebRequest -UseBasicParsing '${base}/install.ps1' -OutFile (Join-Path $dir 'install.ps1')`,
    "    $line = @(Get-Content (Join-Path $dir 'SHA256SUMS') | Where-Object { $_ -cmatch '^[a-fA-F0-9]{64}  install\\.ps1$' })",
    "    if ($line.Count -ne 1 -or (Get-FileHash (Join-Path $dir 'install.ps1')).Hash -ne $line[0].Substring(0,64)) { throw 'Installer checksum mismatch' }",
    `    & (Join-Path $dir 'install.ps1') -Version '${tag}'`,
    "  } finally { Remove-Item -LiteralPath $dir -Recurse -Force }",
    "}",
  ].join("\n") : platform === "linux" || platform === "darwin" ? [
    "(", "  set -e",
    "  dir=$(mktemp -d)", "  trap 'rm -rf -- \"$dir\"' EXIT",
    `  curl --proto '=https' --fail --location '${base}/SHA256SUMS' -o \"$dir/SHA256SUMS\"`,
    `  curl --proto '=https' --fail --location '${base}/install.sh' -o \"$dir/install.sh\"`,
    "  cd \"$dir\"",
    "  grep -E '^[a-fA-F0-9]{64}  install\\.sh$' SHA256SUMS > installer.sha256",
    "  test \"$(wc -l < installer.sha256)\" -eq 1",
    "  if command -v sha256sum >/dev/null; then sha256sum -c installer.sha256; else shasum -a 256 -c installer.sha256; fi",
    `  bash install.sh --version '${tag}'`,
    ")",
  ].join("\n") : null;
  const common = { required, platform, arch, executable, command };
  try {
    const version = execFileSync(executable, ["version"], { encoding: "utf8", timeout: 4000, maxBuffer: 4096, windowsHide: true }).trim();
    // Matching development builds remain usable in local/source workflows.
    if (version !== required && version !== `${required}-dev`)
      return { ...common, status: "incompatible", version, detail: `Core reports ${version || "no version"}; this plugin requires ${required}.` };
    return { ...common, status: "ready", version, detail: "Core version is compatible." };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    return { ...common, status: code === "ENOENT" ? "missing" : "unavailable", version: null,
      detail: code === "ENOENT" ? "Core executable was not found on the daemon host." : `Core could not execute successfully (${code || "execution failed"}).` };
  }
}

export function assertCoreAvailable() {
  const status = coreStatus();
  if (status.status !== "ready") throw new Error(`Ramblings Setup required: ${status.detail} Open Ramblings on this host for setup instructions.`);
}
