#!/bin/sh
# Installs OneCrew OS from its public repository, then offers to connect to a company server or set up a project.
#   curl -fsSL https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/main/scripts/install/install.sh | sh
# ONECREW_VERSION=X.Y.Z   that release instead of the newest one (the main branch holds only releases)
#   pinned: curl -fsSL https://raw.githubusercontent.com/RAAIN-Tech-Pvt-Ltd/one-crew-os/vX.Y.Z/install.sh | ONECREW_VERSION=X.Y.Z sh
# ONECREW_DIR=...         where the product is kept (default: ~/.local/share/onecrew/one-crew-os)
# ONECREW_REPO=...        another place to clone from (a mirror, or a local folder)
# Without Node.js 24, npm or git here, it installs the download that brings its own Node.js instead, from the same release.
# ONECREW_BUNDLE=1        that download also where Node.js is installed. ONECREW_BIN=... is where its command is linked
#   (default ~/.local/bin). Run with --uninstall to remove it.
# ONECREW_DOWNLOAD_BASE=...  another URL or folder for it, with SHA256SUMS and onecrewos-cli-<version>-<os>-<cpu>.tar.gz
# It never calls sudo and changes no system setting. Run it again to update, or with another version to move to it.
set -eu

public=RAAIN-Tech-Pvt-Ltd/one-crew-os

# What a copy of the source needs and this computer does not have; nothing when it has everything.
lacking() {
  command -v git >/dev/null 2>&1 || { echo git; return; }
  command -v node >/dev/null 2>&1 || { echo 'Node.js 24'; return; }
  major=$(node --version | sed 's/^v//; s/\..*//')
  [ "$major" -ge 24 ] || { echo "Node.js 24 (this is $(node --version))"; return; }
  command -v npm >/dev/null 2>&1 || echo npm
}

main() {
  source="${ONECREW_REPO:-https://github.com/$public.git}"
  dir="${ONECREW_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/onecrew/one-crew-os}"

  echo 'Installing OneCrew OS (for your user; no sudo)'
  echo '  1/3  checking git, Node.js and npm'
  command -v git >/dev/null 2>&1 || fail 'onecrew needs git. Install it and run this again.'
  command -v node >/dev/null 2>&1 || fail 'onecrew needs Node.js 24 or newer. Install it from https://nodejs.org and run this again.'
  major=$(node --version | sed 's/^v//; s/\..*//')
  [ "$major" -ge 24 ] || fail "onecrew needs Node.js 24 or newer; this is $(node --version)."
  command -v npm >/dev/null 2>&1 || fail 'npm was not found beside node.'

  version="${ONECREW_VERSION:-}"
  version="${version#v}"
  if [ -d "$dir/.git" ]; then
    if [ -n "$version" ]; then
      echo "  2/3  moving $dir to v$version"
      git -C "$dir" fetch -q origin "refs/tags/v$version:refs/tags/v$version" || fail "there is no release v$version at $source."
      git -C "$dir" checkout -q "v$version" || fail "git could not move $dir to v$version. Local changes there? Move them aside and run this again."
    else
      echo "  2/3  updating $dir to the newest release"
      git -C "$dir" fetch -q origin main || fail "git could not fetch from $source."
      # On a branch, only a fast-forward; on a pinned version, back to the newest release.
      if git -C "$dir" symbolic-ref -q HEAD >/dev/null; then
        git -C "$dir" merge -q --ff-only FETCH_HEAD || fail "git could not update $dir. Local changes there? Move them aside and run this again."
      else
        git -C "$dir" checkout -q -B main FETCH_HEAD || fail "git could not update $dir. Local changes there? Move them aside and run this again."
      fi
    fi
  else
    echo "  2/3  cloning $source into $dir"
    mkdir -p "$(dirname "$dir")"
    if [ -n "$version" ]; then git clone -q --depth 1 --branch "v$version" "$source" "$dir" || fail "git could not clone v$version from $source. Is there such a release?"
    else git clone -q --depth 1 "$source" "$dir" || fail "git could not clone $source."; fi
  fi
  echo "       at $(git -C "$dir" describe --tags --always 2>/dev/null)"

  echo '  3/3  installing the onecrew command'
  # Piped into sh, this script is the standard input; the questions need the keyboard.
  if (exec < /dev/tty) 2>/dev/null; then node "$dir/scripts/setup/install.mjs" "$@" < /dev/tty
  else node "$dir/scripts/setup/install.mjs" --no-open "$@"; fi
}

fetch() {
  case "$1" in
    http://*|https://*) curl -fsSL -o "$2" "$1" || fail "could not download $1." ;;
    file://*) cp "${1#file://}" "$2" || fail "could not read $1." ;;
    *) cp "$1" "$2" || fail "could not read $1." ;;
  esac
}

sha256_of() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | cut -d ' ' -f 1
  else shasum -a 256 "$1" | cut -d ' ' -f 1; fi
}

# The download of a release: the version asked for, else the newest, which is what the main branch holds.
release_base() {
  if [ -z "${ONECREW_VERSION:-}" ]; then
    ONECREW_VERSION=$(curl -fsSL "https://raw.githubusercontent.com/$public/main/package.json" | sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' | head -1) || true
    [ -n "$ONECREW_VERSION" ] || fail 'the newest version could not be read from GitHub. Check the connection and run this again.'
  fi
  ONECREW_DOWNLOAD_BASE="https://github.com/$public/releases/download/v${ONECREW_VERSION#v}"
}

# The self-contained artifact: verified before anything is unpacked, kept in one folder plus one link.
bundle_install() {
  root="${ONECREW_DIR:-${XDG_DATA_HOME:-$HOME/.local/share}/onecrew/bundle}"
  bin="${ONECREW_BIN:-$HOME/.local/bin}"
  if [ "${1:-}" = "--uninstall" ]; then
    rm -rf "$root"
    if [ -L "$bin/onecrew" ]; then rm "$bin/onecrew"; fi
    echo "Removed OneCrew OS from $root and its link in $bin."
    return 0
  fi
  base="${ONECREW_DOWNLOAD_BASE%/}"
  os=$(uname -s | tr 'A-Z' 'a-z')
  case "$os" in linux|darwin) ;; *) fail "there is no self-contained artifact for $os here." ;; esac
  cpu=$(uname -m)
  case "$cpu" in x86_64|amd64) cpu=x64 ;; aarch64|arm64) cpu=arm64 ;; *) fail "there is no self-contained artifact for $cpu." ;; esac
  plat="$os-$cpu"
  version="${ONECREW_VERSION:-}"
  version="${version#v}"
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  echo "Installing OneCrew OS from $base (for your user; no sudo, no Node.js needed)"
  fetch "$base/SHA256SUMS" "$tmp/SHA256SUMS"
  # The first releases named their downloads onecrew-<version>.
  pattern="  onecrew(os-cli)?-${version:-[0-9][^ ]*}-$plat\.tar\.gz\$"
  line=$(grep -E "$pattern" "$tmp/SHA256SUMS" | tail -1 || true)
  [ -n "$line" ] || fail "no artifact for $plat${version:+ version $version} is listed in $base/SHA256SUMS. With Node.js 24 and git installed, run this again."
  want="${line%% *}"
  name="${line##* }"
  fetch "$base/$name" "$tmp/$name"
  [ "$(sha256_of "$tmp/$name")" = "$want" ] || fail "$name does not match its checksum. Nothing was installed."
  ver="${name#onecrewos-cli-}"
  ver="${ver#onecrew-}"
  ver="${ver%-$plat.tar.gz}"
  tar -xzf "$tmp/$name" -C "$tmp" || fail "$name could not be unpacked. Nothing was installed."
  mkdir -p "$root" "$bin"
  rm -rf "$root/$ver"
  mv "$tmp/${name%.tar.gz}" "$root/$ver"
  ln -sfn "$root/$ver" "$root/current"
  ln -sf "$root/current/bin/onecrew" "$bin/onecrew"
  for old in "$root"/*; do
    [ "$(basename "$old")" = current ] || [ "$(basename "$old")" = "$ver" ] || rm -rf "$old"
  done
  echo "Installed $ver. The Node.js it runs on is bundled with it, as a separate file."
  "$bin/onecrew" --version
  case ":$PATH:" in *":$bin:"*) ;; *) echo "Add $bin to your PATH to run: onecrew" ;; esac
  echo "Next, in your project's folder: onecrew setup"
  echo "Your company already has a OneCrew server? Connect instead, nothing to set up: onecrew host connect https://<its address>"
  echo "It offers to install a coding agent too, and does so only when you choose one."
}

fail() {
  echo "$1" >&2
  exit 1
}

# Wrapped in a function so a half-downloaded script runs nothing.
if [ -n "${ONECREW_DOWNLOAD_BASE:-}" ] || [ "${1:-}" = "--uninstall" ]; then
  bundle_install "$@"
else
  need=$(lacking)
  if [ "${ONECREW_BUNDLE:-}" = 1 ] || { [ -n "$need" ] && [ -z "${ONECREW_REPO:-}" ]; }; then
    [ -z "$need" ] || echo "This computer has no $need, so OneCrew OS is installed with its own Node.js."
    release_base
    bundle_install "$@"
  else main "$@"; fi
fi
