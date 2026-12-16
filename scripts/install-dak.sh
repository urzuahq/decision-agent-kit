#!/bin/sh
# Installs one tagged release of decision-agent-kit and links `dak` onto PATH.
# usage: install-dak.sh <version> [<commit>]
set -eu

fail() {
  echo "install-dak: $*" >&2
  exit 1
}

[ $# -ge 1 ] && [ $# -le 2 ] || {
  echo 'usage: install-dak.sh <version> [<commit>]' >&2
  exit 2
}
version=${1#v}
printf '%s\n' "$version" | grep -Eqx '[0-9]+\.[0-9]+\.[0-9]+' || fail "not a version: $1"
expected=${2:-}
[ -z "$expected" ] || printf '%s\n' "$expected" | grep -Eqx '[0-9a-f]{40}' || fail "not a commit: $expected"

command -v node >/dev/null || fail 'node is not on PATH'
major=$(node -p 'process.versions.node.split(".")[0]')
[ "$major" -ge 24 ] || fail "node 24 or later is needed, found $(node --version)"

prefix=${DAK_PREFIX:-$HOME/.local}
repo=${DAK_REPO:-https://github.com/urzuahq/decision-agent-kit}
store=$prefix/share/decision-agent-kit
dest=$store/v$version
mkdir -p "$store" "$prefix/bin"

if [ ! -d "$dest" ]; then
  tmp=$(mktemp -d "$store/.v$version.XXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  # Without the user's git config, so a url rewrite cannot swap the source.
  GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0 \
    git -c advice.detachedHead=false clone --quiet --depth 1 --branch "v$version" "$repo" "$tmp/src"
  git -C "$tmp/src" rev-parse HEAD >"$tmp/src/.commit"
  rm -rf "$tmp/src/.git"
  found=$(node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version)' "$tmp/src/package.json")
  [ "$found" = "$version" ] || fail "tag v$version holds version $found"
  mv "$tmp/src" "$dest"
fi

commit=$(cat "$dest/.commit")
[ -z "$expected" ] || [ "$commit" = "$expected" ] || fail "v$version is $commit, not $expected"
ln -sfn "$dest/bin/dak" "$prefix/bin/dak"
echo "dak $version ($commit) linked at $prefix/bin/dak"
