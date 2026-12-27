# Installs OneCrew OS from its public repository, then offers to connect to a company server or set up a project.
#   irm https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/scripts/install/install.ps1 | iex
# $env:ONECREW_VERSION = 'X.Y.Z'   that release instead of the newest one (the main branch holds only releases)
#   pinned: $env:ONECREW_VERSION = 'X.Y.Z'; irm https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/vX.Y.Z/install.ps1 | iex
# $env:ONECREW_DIR = 'D:\tools\onecrew'   where the product is kept (default: your local app data)
# $env:ONECREW_REPO = '...'   another place to clone from (a mirror, or a local folder)
# It installs for your user, changes no system setting and needs no administrator. Run it again to update, or with another version to move to it.
# Without Node.js 24, npm or git here, it installs the download that brings its own Node.js instead, from the same release.
# $env:ONECREW_BUNDLE = '1'   that download also where Node.js is installed. $env:ONECREW_BIN is where its command goes
#   (default: bin inside the install folder). $env:ONECREW_UNINSTALL = '1' removes it.
# $env:ONECREW_DOWNLOAD_BASE = '...'   another URL or folder for it, with SHA256SUMS and onecrewos-cli-<version>-win-<cpu>.tar.gz
# No `exit` anywhere: under `iex` that would close your terminal.
$ErrorActionPreference = 'Stop'

& {
    $public = 'RAAIN-Tech-Pvt-Ltd/one-crew-os'
    # What a copy of the source needs and this computer does not have; nothing when it has everything.
    $need = if (-not (Get-Command git -ErrorAction SilentlyContinue)) { 'git' }
    elseif (-not (Get-Command node -ErrorAction SilentlyContinue)) { 'Node.js 24' }
    elseif ([int](((& node --version) -replace '^v', '') -split '\.')[0] -lt 24) { "Node.js 24 (this is $(& node --version))" }
    elseif (-not (Get-Command npm -ErrorAction SilentlyContinue)) { 'npm' }
    $download = $env:ONECREW_DOWNLOAD_BASE
    $wanted = $env:ONECREW_VERSION
    if (-not $download -and -not $env:ONECREW_UNINSTALL -and ($env:ONECREW_BUNDLE -eq '1' -or ($need -and -not $env:ONECREW_REPO))) {
        if ($need) { Write-Host "This computer has no $need, so OneCrew OS is installed with its own Node.js." }
        # The main branch holds the newest release.
        if (-not $wanted) { $wanted = ((Invoke-WebRequest -UseBasicParsing -Uri "https://raw.githubusercontent.com/$public/main/package.json").Content | ConvertFrom-Json).version }
        $download = "https://github.com/$public/releases/download/v$($wanted.TrimStart('v'))"
    }

    # The self-contained artifact: verified before anything is unpacked, kept in one folder. PATH is not edited.
    if ($download -or $env:ONECREW_UNINSTALL) {
        $root = if ($env:ONECREW_DIR) { $env:ONECREW_DIR } else { Join-Path $env:LOCALAPPDATA 'OneCrew\bundle' }
        $bin = if ($env:ONECREW_BIN) { $env:ONECREW_BIN } else { Join-Path $root 'bin' }
        $shim = Join-Path $bin 'onecrew.cmd'
        if ($env:ONECREW_UNINSTALL) {
            if (Test-Path -LiteralPath $shim) { Remove-Item -LiteralPath $shim -Force }
            if (Test-Path -LiteralPath $root) { Remove-Item -LiteralPath $root -Recurse -Force }
            Write-Host "Removed OneCrew OS from $root and its command in $bin."
            return
        }
        $base = $download.TrimEnd('/', '\')
        $cpu = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
        $plat = "win-$cpu"
        $version = if ($wanted) { [regex]::Escape($wanted.TrimStart('v')) } else { '\d[^ ]*' }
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
            # The first releases named their downloads onecrew-<version>.
            $line = @(Get-Content -LiteralPath $sums | Where-Object { $_ -match "  onecrew(os-cli)?-$version-$plat\.tar\.gz$" })[-1]
            if (-not $line) { throw "No artifact for $plat $wanted is listed in $base/SHA256SUMS. With Node.js 24 and git installed, run this again." }
            $want, $name = $line -split '\s+', 2
            $file = & $fetch $name
            if ((Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash -ne $want) { throw "$name does not match its checksum. Nothing was installed." }
            $ver = $name -replace '^onecrew(os-cli)?-', '' -replace "-$plat\.tar\.gz$", ''
            & (Join-Path $env:SystemRoot 'System32\tar.exe') -xzf $file -C $tmp
            if ($LASTEXITCODE -ne 0) { throw "$name could not be unpacked. Nothing was installed." }
            New-Item -ItemType Directory -Force -Path $root, $bin | Out-Null
            $target = Join-Path $root $ver
            if (Test-Path -LiteralPath $target) { Remove-Item -LiteralPath $target -Recurse -Force }
            Move-Item -LiteralPath (Join-Path $tmp ($name -replace '\.tar\.gz$', '')) -Destination $target
            Set-Content -LiteralPath $shim -Encoding Default -Value "@echo off`r`ncall `"$target\bin\onecrew.cmd`" %*"
            Get-ChildItem -LiteralPath $root -Directory | Where-Object { $_.Name -match '^\d' -and $_.Name -ne $ver } | Remove-Item -Recurse -Force
            Write-Host "Installed $ver. The Node.js it runs on is bundled with it, as a separate file."
            & $shim --version
            if (($env:PATH -split ';') -notcontains $bin) { Write-Host "Add $bin to your PATH to run: onecrew" }
            Write-Host "Next, in your project's folder: onecrew setup"
            Write-Host 'Your company already has a OneCrew server? Connect instead, nothing to set up: onecrew host connect https://<its address>'
            Write-Host 'It offers to install a coding agent too, and does so only when you choose one.'
        } finally { Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue }
        return
    }

    $source = if ($env:ONECREW_REPO) { $env:ONECREW_REPO } else { "https://github.com/$public.git" }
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

    Write-Host '  3/3  installing the onecrew command'
    & node (Join-Path $dir 'scripts\setup\install.mjs')
    if ($LASTEXITCODE -ne 0) { throw "Setup stopped (exit $LASTEXITCODE). Run this again whenever you like; it carries on from the clone." }
}
