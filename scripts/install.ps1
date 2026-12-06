[CmdletBinding()]
param(
    [string]$Version = 'latest',
    [ValidateSet('paseo', 'opencode', 'omp')][string[]]$Integration = @(),
    [string]$BinDir = (Join-Path $env:LOCALAPPDATA 'Ramblings\bin'),
    [string]$IntegrationDir = (Join-Path $env:LOCALAPPDATA 'Ramblings\integrations')
)
$ErrorActionPreference = 'Stop'
$repo = 'https://github.com/tassis/ramblings-core'
if ($env:OS -ne 'Windows_NT') { throw 'Use install.sh on macOS or Linux.' }
if ($Version -eq 'latest') {
    $Version = (Invoke-RestMethod -Uri 'https://api.github.com/repos/tassis/ramblings-core/releases/latest').tag_name
}
if ($Version -cnotmatch '^v[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$') { throw "Invalid release tag: $Version" }
$expectedVersion = $Version.Substring(1)
$machine = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
switch ($machine) {
    'AMD64' { $arch = 'amd64' }
    'ARM64' { $arch = 'arm64' }
    default { throw "Unsupported Windows architecture: $machine" }
}
$asset = "ramblings-$Version-windows-$arch.exe"
$archive = "ramblings-integrations-$Version.zip"
$base = "$repo/releases/download/$Version"

function Require-Command([string]$Name) {
    if (-not (Get-Command $Name -ErrorAction SilentlyContinue)) { throw "Required command not found: $Name" }
}
function Invoke-Checked([string]$Command, [string[]]$Arguments) {
    & $Command @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Command failed (exit $LASTEXITCODE)." }
}
foreach ($hostName in $Integration | Select-Object -Unique) {
    switch ($hostName) {
        'paseo' {
            Require-Command paseo
            Require-Command git
            $daemon = (Invoke-Checked paseo @('daemon', 'status', '--json') | Out-String | ConvertFrom-Json)
            if (-not $daemon.home -or $daemon.localDaemon -ne 'running' -or $daemon.connectedDaemon -ne 'reachable') { throw 'Start the local Paseo daemon first.' }
            $config = Get-Content -LiteralPath (Join-Path $daemon.home 'config.json') -Raw | ConvertFrom-Json
            if ($config.pluginsEnabled -ne $true) { throw 'Paseo plugins are disabled. Review trusted-code permissions in Paseo Settings before enabling them yourself.' }
            $refs = @(Invoke-Checked git @('ls-remote', "$repo.git", "refs/tags/$Version", "refs/tags/$Version^{}"))
            $ref = "refs/tags/$Version"
            $peeled = @($refs | Where-Object { ($_ -split '\s+')[1] -ceq "$ref^{}" })
            $direct = @($refs | Where-Object { ($_ -split '\s+')[1] -ceq $ref })
            $selectedRef = if ($peeled.Count -eq 1) { $peeled[0] } elseif ($direct.Count -eq 1) { $direct[0] } else { throw "Paseo release tag $Version does not exist" }
            $expectedCommit = ($selectedRef -split '\s+')[0]
            if ($expectedCommit -cnotmatch '^[0-9a-f]{40}$') { throw "Cannot resolve Paseo release tag $Version" }
        }
        'opencode' { Require-Command opencode; Require-Command npm }
        'omp' { Require-Command omp }
    }
}

$temp = Join-Path ([IO.Path]::GetTempPath()) ("ramblings-install-" + [Guid]::NewGuid())
$pending = $null
$staging = $null
New-Item -ItemType Directory -Path $temp | Out-Null
try {
    Invoke-WebRequest -UseBasicParsing -Uri "$base/SHA256SUMS" -OutFile (Join-Path $temp 'SHA256SUMS')
    $checksums = Get-Content -LiteralPath (Join-Path $temp 'SHA256SUMS')
    function Get-VerifiedAsset([string]$Name) {
        $pattern = '^([a-fA-F0-9]{64})\s+\*?' + [regex]::Escape($Name) + '$'
        $lines = @($checksums | Where-Object { $_ -cmatch $pattern })
        if ($lines.Count -ne 1) { throw "No unique valid checksum for $Name" }
        $expected = [regex]::Match($lines[0], $pattern).Groups[1].Value
        $file = Join-Path $temp $Name
        Invoke-WebRequest -UseBasicParsing -Uri "$base/$Name" -OutFile $file
        if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $expected) { throw "SHA256 mismatch: $Name" }
        return $file
    }
    $binary = Get-VerifiedAsset $asset
    if ((Invoke-Checked $binary @('version') | Out-String).Trim() -cne $expectedVersion) { throw "Downloaded executable version does not match $Version" }
    if ($Integration -contains 'opencode' -or $Integration -contains 'omp') {
        $zip = Get-VerifiedAsset $archive
        Expand-Archive -LiteralPath $zip -DestinationPath (Join-Path $temp 'integrations')
    }
    New-Item -ItemType Directory -Force -Path $BinDir | Out-Null
    $targetBinary = Join-Path $BinDir 'ramblings.exe'
    $pending = Join-Path $BinDir ('.ramblings-install-' + [Guid]::NewGuid() + '.exe')
    Copy-Item -LiteralPath $binary -Destination $pending
    if (Test-Path -LiteralPath $targetBinary) {
        # Replace on the same volume. A locked executable fails without deleting the old one.
        [IO.File]::Replace($pending, $targetBinary, $null)
    } else {
        [IO.File]::Move($pending, $targetBinary)
    }
    $pending = $null
    Write-Host "Installed Ramblings ${expectedVersion}: $targetBinary"
    if (($env:Path -split ';') -notcontains $BinDir) { Write-Host "Add $BinDir to PATH manually, or set RAMBLINGS_BIN to $targetBinary on the host." }
    foreach ($hostName in $Integration | Select-Object -Unique) {
        if ($hostName -eq 'paseo') {
            $plugins = @(Invoke-Checked paseo @('plugin', 'ls', '--json') | Out-String | ConvertFrom-Json)
            $matches = @($plugins | Where-Object {
                $_.installation.identity.kind -eq 'git' -and
                $_.installation.identity.remote -eq 'https://github.com/tassis/ramblings-core.git' -and
                $_.installation.identity.pluginPath -eq 'integrations/paseo'
            })
            if ($matches.Count -eq 1) {
                $id = $matches[0].id
                if (-not $matches[0].enabled) { throw "Core installed; Paseo plugin $id is disabled. Enable it explicitly in Paseo." }
                Invoke-Checked paseo @('plugin', 'update', $id, '--ref', $expectedCommit)
            } elseif ($matches.Count -eq 0) {
                $id = 'ramblings-paseo'
                if ($plugins | Where-Object { $_.id -eq $id }) { throw "Core installed; Paseo ID $id belongs to a different source. Review it manually." }
                Invoke-Checked paseo @('plugin', 'install', 'git:https://github.com/tassis/ramblings-core.git:integrations/paseo', '--ref', $expectedCommit, '--id', $id)
            } else { throw 'Core installed; multiple Ramblings Paseo installations found. Choose one manually.' }
            $installed = @(Invoke-Checked paseo @('plugin', 'ls', $id, '--json') | Out-String | ConvertFrom-Json)
            if (-not ($installed | Where-Object { $_.id -eq $id -and $_.enabled -and $_.status -eq 'running' -and $_.installation.currentRevision -ceq $expectedCommit })) { throw "Core installed; Paseo plugin $id is not running at the requested release commit. Check its logs." }
            Write-Host "Paseo plugin $id running. Open Ramblings on this daemon and choose Check again to verify the daemon's executable and version."
        } else {
            $parent = Join-Path $IntegrationDir $Version
            $target = Join-Path $parent $hostName
            if (Test-Path -LiteralPath $target) {
                $source = Join-Path (Join-Path $temp 'integrations') $hostName
                foreach ($file in Get-ChildItem -LiteralPath $source -File) {
                    $existing = Join-Path $target $file.Name
                    if (-not (Test-Path -LiteralPath $existing -PathType Leaf) -or (Get-FileHash -LiteralPath $existing).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) {
                        throw "Core installed; existing $hostName directory differs from the verified release: $target. Review or choose another integration directory."
                    }
                }
                if ($hostName -eq 'opencode') {
                    Push-Location -LiteralPath $target
                    try { Invoke-Checked npm @('ls', '--omit=dev', '--all') | Out-Null } finally { Pop-Location }
                }
                Write-Host "Existing $hostName $Version directory preserved: $target"
            }
            else {
                New-Item -ItemType Directory -Force -Path $parent | Out-Null
                $staging = Join-Path $parent ('.install-' + [Guid]::NewGuid())
                Copy-Item -LiteralPath (Join-Path (Join-Path $temp 'integrations') $hostName) -Destination $staging -Recurse
                if ($hostName -eq 'opencode') {
                    Push-Location -LiteralPath $staging
                    try { Invoke-Checked npm @('ci', '--omit=dev', '--ignore-scripts') } finally { Pop-Location }
                }
                [IO.Directory]::Move($staging, $target)
                $staging = $null
            }
            if ($hostName -eq 'opencode') { Write-Host "OpenCode: explicitly configure the file URI for $target (preserve other entries)." }
            else { Write-Host "OMP: explicitly launch with -e `"$target\index.ts`"; see its README for role flags." }
        }
    }
} finally {
    if ($pending -and (Test-Path -LiteralPath $pending)) { Remove-Item -LiteralPath $pending -Force }
    if ($staging -and (Test-Path -LiteralPath $staging)) { Remove-Item -LiteralPath $staging -Recurse -Force }
    Remove-Item -LiteralPath $temp -Recurse -Force
}
