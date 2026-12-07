#!/usr/bin/env bash
set -euo pipefail

usage() {
  cat <<'EOF'
Usage: ./scripts/install.sh [config-root]

Install the look directory package into an opencode config root.

Arguments:
  config-root   opencode config directory
                (default: ${XDG_CONFIG_HOME:-$HOME/.config}/opencode)

The installer only writes below <config-root>/look/ and archives a legacy
<config-root>/plugins/look.ts. It never edits opencode.json/opencode.jsonc.
EOF
}

case "${1:-}" in
  -h|--help)
    usage
    exit 0
    ;;
esac

if [[ $# -gt 1 ]]; then
  usage >&2
  exit 2
fi

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/.." && pwd)"
source_file="$repo_root/look.ts"

if [[ ! -f "$source_file" ]]; then
  printf 'error: source plugin not found: %s\n' "$source_file" >&2
  exit 1
fi

config_root="${1:-${XDG_CONFIG_HOME:-$HOME/.config}/opencode}"
mkdir -p -- "$config_root"
config_root="$(cd "$config_root" && pwd)"

version="$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$repo_root/package.json" | sed -n '1p')"
if [[ -z "$version" ]]; then
  version="0.2.1"
fi

timestamp="$(date +%Y%m%d-%H%M%S)"

unique_path() {
  local base="$1"
  local candidate="$base"
  local index=1
  while [[ -e "$candidate" ]]; do
    candidate="${base}-${index}"
    index=$((index + 1))
  done
  printf '%s' "$candidate"
}

backup_file() {
  local file="$1"
  if [[ -e "$file" || -L "$file" ]]; then
    local backup
    backup="$(unique_path "${file}.bak-${timestamp}")"
    mv -- "$file" "$backup"
    printf 'Backed up: %s -> %s\n' "$file" "$backup"
  fi
}

look_dir="$config_root/look"
legacy_plugin="$config_root/plugins/look.ts"
legacy_archive=""

mkdir -p -- "$look_dir"

if [[ -e "$legacy_plugin" || -L "$legacy_plugin" ]]; then
  legacy_archive="$(unique_path "${legacy_plugin}.disabled-${timestamp}")"
  mv -- "$legacy_plugin" "$legacy_archive"
  printf 'Archived legacy plugin: %s -> %s\n' "$legacy_plugin" "$legacy_archive"
fi

backup_file "$look_dir/index.ts"
backup_file "$look_dir/package.json"

cp -- "$source_file" "$look_dir/index.ts"

cat > "$look_dir/package.json" <<EOF
{
  "name": "opencode-look",
  "version": "$version",
  "type": "module",
  "main": "./index.ts",
  "exports": "./index.ts"
}
EOF

printf '\nInstalled files:\n'
while IFS= read -r entry; do
  printf '  %s\n' "${entry#"$config_root"/}"
done < <(find "$look_dir" -maxdepth 1 -mindepth 1 | sort)

if [[ -n "$legacy_archive" ]]; then
  printf '  %s\n' "${legacy_archive#"$config_root"/}"
fi

cat <<EOF

Add ONE of the following to your opencode configuration.

v1 (opencode.json / opencode.jsonc):
  "plugin": [
    ["file://${config_root}/look/index.ts", {
      "model": "deepseek/deepseek-flash",
      "reasoningEffort": "low"
    }]
  ]

v2 (opencode.json / opencode.jsonc):
  "plugins": [
    {
      "package": "./look",
      "options": {
        "model": "ollamav/qwen2.5vl:7b",
        "reasoningEffort": "low"
      }
    }
  ]

WARNING: do not keep an auto-discovered plugins/look.ts alongside this
directory package. It would load twice and the auto-discovered copy receives
no plugin options. The installer archives an existing plugins/look.ts when it
finds one; if you keep a copy elsewhere, remove or archive it yourself.

Next step: fully quit and restart opencode. Plugins load at startup.
EOF
