#!/bin/sh
# Installs one tagged release of decision-agent-kit, pinned to its commit, and links `dak` onto PATH.
# usage: install-dak.sh <version> <commit>
set -eu

fail() {
  echo "install-dak: $*" >&2
  exit 1
}

[ $# -eq 2 ] || {
  echo 'usage: install-dak.sh <version> <commit>' >&2
  exit 2
}
version=${1#v}
expected=$2
case $version in
  '' | *[!0-9.]* | .* | *. | *..*) fail "not a version: $1" ;;
esac
[ "$(printf '%s' "$version" | tr -cd . | wc -c)" -eq 2 ] || fail "not a version: $1"
case $expected in
  *[!0-9a-f]*) fail "not a commit: $expected" ;;
esac
[ ${#expected} -eq 40 ] || fail "not a commit: $expected"

command -v node >/dev/null || fail 'node is not on PATH'
major=$(node -p 'process.versions.node.split(".")[0]')
[ "$major" -ge 24 ] || fail "node 24 or later is needed, found $(node --version)"

# Without inherited git config or GIT_* variables, so a url rewrite cannot swap the source.
for name in $(env | sed -n 's/^\(GIT_[A-Za-z0-9_]*\)=.*/\1/p'); do unset "$name"; done
export GIT_CONFIG_NOSYSTEM=1 GIT_CONFIG_GLOBAL=/dev/null GIT_TERMINAL_PROMPT=0

prefix=${DAK_PREFIX:-$HOME/.local}
repo=${DAK_REPO:-https://github.com/urzuahq/decision-agent-kit}
store=$prefix/share/decision-agent-kit
dest=$store/v$version-$expected
mkdir -p "$store" "$prefix/bin"

# An existing install is never trusted: every run clones and checks a fresh copy.
tmp=$(mktemp -d "$store/.v$version.XXXXXX")
trap 'rm -rf "$tmp"' EXIT
git -c advice.detachedHead=false clone --quiet --depth 1 --branch "v$version" "$repo" "$tmp/src"
commit=$(git -C "$tmp/src" rev-parse HEAD)
[ "$commit" = "$expected" ] || fail "tag v$version is $commit, not $expected"
rm -rf "$tmp/src/.git"
found=$(node -e 'console.log(JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8")).version)' "$tmp/src/package.json")
[ "$found" = "$version" ] || fail "tag v$version holds version $found"

rm -rf "$dest"
mv "$tmp/src" "$dest"
ln -sfn "$dest/bin/dak" "$prefix/bin/dak"
echo "dak $version ($commit) linked at $prefix/bin/dak"
