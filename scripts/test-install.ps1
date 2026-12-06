param([Parameter(Mandatory=$true)][string]$Assets, [Parameter(Mandatory=$true)][string]$Tag)
$ErrorActionPreference = 'Stop'
$Assets = (Resolve-Path -LiteralPath $Assets).Path
$root = Join-Path ([IO.Path]::GetTempPath()) ("ramblings-test-" + [Guid]::NewGuid())
New-Item -ItemType Directory -Path $root | Out-Null
$env:XDG_CONFIG_HOME = Join-Path $root 'config'
$env:XDG_STATE_HOME = Join-Path $root 'state'
$env:XDG_CACHE_HOME = Join-Path $root 'cache'
$env:FIXTURE_ASSETS = $Assets
$env:FIXTURE_TAG = $Tag
$env:FIXTURE_MODE = 'valid'
function Invoke-WebRequest {
    param([switch]$UseBasicParsing, [string]$Uri, [string]$OutFile)
    $prefix = "https://github.com/tassis/ramblings-core/releases/download/$env:FIXTURE_TAG/"
    if (-not $Uri.StartsWith($prefix)) { throw "Unexpected fixture URL: $Uri" }
    $name = $Uri.Substring($prefix.Length)
    if ($env:FIXTURE_MODE -eq 'failed' -and $name.StartsWith('ramblings-')) { throw 'Fixture download failed' }
    Copy-Item -LiteralPath (Join-Path $env:FIXTURE_ASSETS $name) -Destination $OutFile
    if ($env:FIXTURE_MODE -eq 'corrupt' -and $name.StartsWith('ramblings-')) { Add-Content -LiteralPath $OutFile -Value 'corrupt' }
    if ($env:FIXTURE_MODE -eq 'duplicate' -and $name -eq 'SHA256SUMS') { Get-Content (Join-Path $env:FIXTURE_ASSETS $name) | Add-Content -LiteralPath $OutFile }
    if ($env:FIXTURE_MODE -eq 'missing' -and $name -eq 'SHA256SUMS') { Set-Content -LiteralPath $OutFile -Value 'no checksums' }
}
function Invoke-RestMethod { param([string]$Uri) @{ tag_name = $env:FIXTURE_TAG } }
try {
    $bin = Join-Path $root 'bin'
    $installer = Join-Path $Assets 'install.ps1'
    & $installer -Version $Tag -BinDir $bin
    $exe = Join-Path $bin 'ramblings.exe'
    if ((& $exe version) -ne $Tag.Substring(1)) { throw 'Wrong version' }
    $hash = (Get-FileHash -LiteralPath $exe).Hash
    & $exe work create 'Installer fixture' --project $root
    if ($LASTEXITCODE -ne 0) { throw 'Core failed' }
    foreach ($mode in @('corrupt', 'failed', 'duplicate', 'missing')) {
        $env:FIXTURE_MODE = $mode
        $failed = $false
        try { & $installer -Version $Tag -BinDir $bin } catch { $failed = $true }
        if (-not $failed -or (Get-FileHash -LiteralPath $exe).Hash -ne $hash) { throw "Failed to preserve binary on $mode" }
    }
    $env:FIXTURE_MODE = 'valid'
    $machine = $env:PROCESSOR_ARCHITECTURE
    $nativeMachine = $env:PROCESSOR_ARCHITEW6432
    try {
        $env:PROCESSOR_ARCHITECTURE = 'unsupported'
        $env:PROCESSOR_ARCHITEW6432 = ''
        $failed = $false
        try { & $installer -Version $Tag -BinDir $bin } catch { $failed = $true }
        if (-not $failed -or (Get-FileHash -LiteralPath $exe).Hash -ne $hash) { throw 'Unsupported architecture was accepted' }
    } finally {
        $env:PROCESSOR_ARCHITECTURE = $machine
        $env:PROCESSOR_ARCHITEW6432 = $nativeMachine
    }
    & $installer -Version latest -BinDir $bin
    if ((& $exe --json work list --project $root | Out-String) -notmatch 'Installer fixture') { throw 'Work state lost' }
    Write-Host "Native installer smoke passed ($Tag)"
} finally {
    Remove-Item -LiteralPath $root -Recurse -Force
}
