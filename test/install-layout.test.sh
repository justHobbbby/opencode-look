#!/usr/bin/env bash
set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/.." && pwd)"
installer="$repo_root/scripts/install.sh"

mkdir -p /tmp/opencode
tmp="$(mktemp -d /tmp/opencode/look-install-test.XXXXXX)"
cleanup() {
  rm -rf -- "$tmp"
}
trap cleanup EXIT

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

pass() {
  printf 'ok - %s\n' "$*"
}

assert_file() {
  [[ -f "$1" ]] || fail "expected file: $1"
}

assert_no_file() {
  [[ ! -e "$1" && ! -L "$1" ]] || fail "expected no file: $1"
}

assert_json() {
  node -e 'JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"))' "$1"
}

assert_package_json() {
  node -e '
    const fs = require("node:fs");
    const p = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
    if (p.name !== "opencode-look") throw new Error("bad name");
    if (p.type !== "module") throw new Error("bad type");
    if (p.main !== "./index.ts") throw new Error("bad main");
    if (p.exports !== "./index.ts") throw new Error("bad exports");
  ' "$1"
}

root="$tmp/config"
mkdir -p "$root/plugins"
printf 'legacy look plugin\n' > "$root/plugins/look.ts"

"$installer" "$root" > "$tmp/install-1.log"

assert_file "$root/look/index.ts"
assert_file "$root/look/package.json"
assert_package_json "$root/look/package.json"
cmp -s "$repo_root/look.ts" "$root/look/index.ts" || fail "index.ts does not match repo look.ts"
assert_no_file "$root/plugins/look.ts"
ls "$root/plugins"/look.ts.disabled-* >/dev/null 2>&1 || fail "legacy plugin was not archived"
pass "first install creates directory package and archives legacy plugin"

backups_before="$(find "$root/look" -maxdepth 1 -type f -name '*.bak-*' | wc -l | tr -d ' ')"
"$installer" "$root" > "$tmp/install-2.log"
backups_after="$(find "$root/look" -maxdepth 1 -type f -name '*.bak-*' | wc -l | tr -d ' ')"
[[ "$backups_before" == "0" ]] || fail "unexpected backups on first install"
[[ "$backups_after" -ge 2 ]] || fail "expected index.ts and package.json backups on re-run"

ls "$root/look"/index.ts.bak-* >/dev/null 2>&1 || fail "missing index.ts backup"
ls "$root/look"/package.json.bak-* >/dev/null 2>&1 || fail "missing package.json backup"
cmp -s "$repo_root/look.ts" "$root/look/index.ts" || fail "index.ts changed after re-run"
assert_package_json "$root/look/package.json"
pass "re-run is idempotent and creates backups"

assert_json "$repo_root/examples/v1-plugin.json"
assert_json "$repo_root/examples/v2-plugins.json"
pass "example JSON files parse"

spaced_root="$tmp/root with spaces/opencode"
mkdir -p "$spaced_root/plugins"
printf 'legacy look plugin\n' > "$spaced_root/plugins/look.ts"
"$installer" "$spaced_root" > "$tmp/install-spaces.log"

assert_file "$spaced_root/look/index.ts"
assert_file "$spaced_root/look/package.json"
assert_package_json "$spaced_root/look/package.json"
assert_no_file "$spaced_root/plugins/look.ts"
ls "$spaced_root/plugins"/look.ts.disabled-* >/dev/null 2>&1 || fail "legacy plugin in spaced path was not archived"
cmp -s "$repo_root/look.ts" "$spaced_root/look/index.ts" || fail "spaced path index.ts mismatch"
pass "installer handles a config root containing spaces"

printf 'PASS: install layout tests\n'
