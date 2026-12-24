# Installs OneCrew OS from its public repository, then sets up a project step by step.
#   irm https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/scripts/install/install.ps1 | iex
# $env:ONECREW_VERSION = 'X.Y.Z'   that release instead of the newest one (the main branch holds only releases)
#   pinned: $env:ONECREW_VERSION = 'X.Y.Z'; irm https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/vX.Y.Z/install.ps1 | iex
# $env:ONECREW_DIR = 'D:\tools\onecrew'   where the product is kept (default: your local app data)
# $env:ONECREW_REPO = '...'   another place to clone from (a mirror, or a local folder)
# It installs for your user, changes no system setting and needs no administrator. Run it again to update, or with another version to move to it.
# $env:ONECREW_DOWNLOAD_BASE = '...'   install the self-contained artifact (its own Node runtime) from this URL or folder
#   instead. The folder holds SHA256SUMS and onecrew-<version>-win-<cpu>.tar.gz. $env:ONECREW_BIN is where the command goes
#   (default: bin inside the install folder). $env:ONECREW_UNINSTALL = '1' removes it. Needs no Node.js and no git.
# No `exit` anywhere: under `iex` that would close your terminal.
$ErrorActionPreference = 'Stop'

& {
    # The self-contained artifact: verified before anything is unpacked, kept in one folder. PATH is not edited.
    if ($env:ONECREW_DOWNLOAD_BASE -or $env:ONECREW_UNINSTALL) {
        $root = if ($env:ONECREW_DIR) { $env:ONECREW_DIR } else { Join-Path $env:LOCALAPPDATA 'OneCrew\bundle' }
        $bin = if ($env:ONECREW_BIN) { $env:ONECREW_BIN } else { Join-Path $root 'bin' }
        $shim = Join-Path $bin 'onecrew.cmd'
        if ($env:ONECREW_UNINSTALL) {
            if (Test-Path -LiteralPath $shim) { Remove-Item -LiteralPath $shim -Force }
            if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
            Write-Host "Removed OneCrew OS from $root and its command in $bin."
            return
        }
        $base = $env:ONECREW_DOWNLOAD_BASE.TrimEnd('/', '\')
        $cpu = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
        $plat = "win-$cpu"
        $version = if ($env:ONECREW_VERSION) { [regex]::Escape($env:ONECREW_VERSION.TrimStart('v')) } else { '\d[^ ]*' }
        $tmp = Join-Path ([IO.Path]::GetTempPath()) "onecrew-install-$([guid]::NewGuid())"
        New-Item -ItemType Directory -Path $tmp | Out-Null
        try {
            $fetch = {
                param($name)
                $to = Join-Path $tmp $name
                if ($base -match '^https?://') { Invoke-WebRequest -UseBasicParsing -Uri "$base/$name" -OutFile $to }
                else { Copy-Item -LiteralPath (Join-Path ($base -replace '^file:///', '') $name) -Destination $to }
                $to
            }
            Write-Host "Installing OneCrew OS from $base (for your user; no administrator, no Node.js needed)"
            $sums = & $fetch 'SHA256SUMS'
            $line = @(Get-Content -LiteralPath $sums | Where-Object { $_ -match "  onecrew-$version-$plat\.tar\.gz$" })[-1]
            if (-not $line) { throw "No artifact for $plat $($env:ONECREW_VERSION) is listed in $base/SHA256SUMS." }
            $want, $name = $line -split '\s+', 2
            $file = & $fetch $name
            if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $want) { throw "$name does not match its checksum. Nothing was installed." }
            $ver = $name -replace '^onecrew-', '' -replace "-$plat\.tar\.gz$", ''
            & (Join-Path $env:SystemRoot 'System32\tar.exe') -xzf $file -C $tmp
            if ($LASTEXITCODE -ne 0) { throw "$name could not be unpacked. Nothing was installed." }
            New-Item -ItemType Directory -Force -Path $root, $bin | Out-Null
            $target = Join-Path $root $ver
            if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
            Move-Item -LiteralPath (Join-Path $tmp "onecrew-$ver-$plat") -Destination $target
            Set-Content -LiteralPath $shim -Encoding Default -Value "@echo off`r`ncall `"$target\bin\onecrew.cmd`" %*"
            Get-ChildItem -LiteralPath $root -Directory | Where-Object { $_.Name -match '^\d' -and $_.Name -ne $ver } | Remove-Item -Recurse -Force
            Write-Host "Installed $ver. The Node.js it runs on is bundled with it, as a separate file."
            & $shim --version
            if (($env:PATH -split ';') -notcontains $bin) { Write-Host "Add $bin to your PATH to run: onecrew" }
        } finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
        return
    }

    $source = if ($env:ONECREW_REPO) { $env:ONECREW_REPO } else { 'https://github.com/RAAIN-Tech-Pvt-Ltd/one-crew-os.git' }
    $dir = if ($env:ONECREW_DIR) { $env:ONECREW_DIR } else { Join-Path $env:LOCALAPPDATA 'OneCrew\one-crew-os' }

    Write-Host 'Installing OneCrew OS (for your user; no administrator needed)'
    Write-Host '  1/3  checking git, Node.js and npm'
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw 'onecrew needs git. Install it from https://git-scm.com and run this again.' }
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'onecrew needs Node.js 24 or newer. Install it from https://nodejs.org and run this again.' }
    $major = [int](((& node --version) -replace '^v', '') -split '\.')[0]
    if ($major -lt 24) { throw "onecrew needs Node.js 24 or newer; this is $(& node --version)." }
    if (-not (Get-Command npm -ErrorAction SilentlyContinue)) { throw 'npm was not found beside node.' }

    $version = if ($env:ONECREW_VERSION) { $env:ONECREW_VERSION.TrimStart('v') } else { '' }
    if (Test-Path (Join-Path $dir '.git')) {
        if ($version) {
            Write-Host "  2/3  moving $dir to v$version"
            & git -C $dir fetch -q origin "refs/tags/v${version}:refs/tags/v$version"
            if ($LASTEXITCODE -ne 0) { throw "There is no release v$version at $source." }
            & git -C $dir checkout -q "v$version"
            if ($LASTEXITCODE -ne 0) { throw "git could not move $dir to v$version. Local changes there? Move them aside and run this again." }
        } else {
            Write-Host "  2/3  updating $dir to the newest release"
            & git -C $dir fetch -q origin main
            if ($LASTEXITCODE -ne 0) { throw "git could not fetch from $source (exit $LASTEXITCODE)." }
            # On a branch, only a fast-forward; on a pinned version, back to the newest release.
            & git -C $dir symbolic-ref -q HEAD | Out-Null
            if ($LASTEXITCODE -eq 0) { & git -C $dir merge -q --ff-only FETCH_HEAD } else { & git -C $dir checkout -q -B main FETCH_HEAD }
            if ($LASTEXITCODE -ne 0) { throw "git could not update $dir (exit $LASTEXITCODE). Local changes there? Move them aside and run this again." }
        }
    } else {
        Write-Host "  2/3  cloning $source into $dir"
        $branch = if ($version) { @('--branch', "v$version") } else { @() }
        New-Item -ItemType Directory -Force -Path (Split-Path $dir) | Out-Null
        & git clone -q --depth 1 @branch $source $dir
        if ($LASTEXITCODE -ne 0) { throw "git could not clone $(if ($version) { "v$version from " })$source (exit $LASTEXITCODE)." }
    }
    Write-Host "       at $(& git -C $dir describe --tags --always)"

    Write-Host '  3/3  installing the onecrew command, then setting up your project'
    & node (Join-Path $dir 'scripts\setup\install.mjs')
    if ($LASTEXITCODE -ne 0) { throw "Setup stopped (exit $LASTEXITCODE). Run this again whenever you like; it carries on from the clone." }
}
