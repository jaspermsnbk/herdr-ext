#!/usr/bin/env bash
# Installs the Git history, highlighted Changes and Markdown-preview Files panels into herdr-app.
set -euo pipefail

MODS=(git-history history-tabs history-changes markdown-files)
LAYOUT=main-history

usage() {
  cat <<EOF
Usage: ./install.sh [--no-switch]

Copies the mods and the "$LAYOUT" layout into herdr-app's folder
(\$HERDR_APP_HOME, else ~/.config/herdr-app) and switches to the layout.
Anything it would change is backed up first. Safe to run again to update.

  --no-switch   install only; leave the shown layout as it is
EOF
}

switch=1
for arg in "$@"; do
  case $arg in
    --no-switch) switch=0 ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $arg" >&2; usage >&2; exit 2 ;;
  esac
done

source_dir=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
app_home=${HERDR_APP_HOME:-$HOME/.config/herdr-app}
backup="$app_home/backups/history-ext-$(date +%Y%m%d-%H%M%S)-$$"

for program in herdr-app git; do
  command -v "$program" >/dev/null || { echo "$program is not on your PATH. Install it first." >&2; exit 1; }
done

# The files that make up a mod. Herdr also writes editor support files
# (jsconfig.json, *.d.ts) into mod folders: those are left alone.
mod_files() {
  find "$1" -maxdepth 1 -type f \( -name '*.js' -o -name '*.svg' -o -name '*.json' \) ! -name jsconfig.json | sort
}

# Check the whole source before changing anything.
[[ -f $source_dir/layouts/$LAYOUT.json ]] || { echo "Missing layouts/$LAYOUT.json" >&2; exit 1; }
for mod in "${MODS[@]}"; do
  [[ -f $source_dir/mods/$mod/main.js ]] || { echo "Missing mods/$mod/main.js" >&2; exit 1; }
  if ! output=$(herdr-app check "$source_dir/mods/$mod" 2>&1); then
    echo "mods/$mod does not load in this version of herdr-app; nothing was installed:" >&2
    echo "$output" >&2
    exit 1
  fi
done

# Copies one file, keeping a copy of whatever different file was there.
saved=0
install_file() {
  local from=$1 relative=$2 to="$app_home/$2"
  if [[ -f $to ]]; then
    cmp -s "$from" "$to" && return
    mkdir -p "$backup/$(dirname "$relative")"
    cp -p "$to" "$backup/$relative"
    saved=1
  fi
  mkdir -p "$(dirname "$to")"
  cp "$from" "$to"
}

# Mods first: the layout refers to them, and herdr-app applies files as they land.
for mod in "${MODS[@]}"; do
  while IFS= read -r file; do
    install_file "$file" "mods/$mod/$(basename "$file")"
  done < <(mod_files "$source_dir/mods/$mod")
  echo "Installed mods/$mod"
done
install_file "$source_dir/layouts/$LAYOUT.json" "layouts/$LAYOUT.json"
echo "Installed layouts/$LAYOUT.json"

(( saved )) && echo "Files that were replaced are saved in $backup"

if (( switch )); then
  if herdr-app do layout.switch --name "$LAYOUT" >/dev/null 2>&1; then
    echo "Switched to the $LAYOUT layout. Open the panel with History in the top bar."
  else
    echo "Could not switch layouts (is herdr-app running?). Once it is, run:"
    echo "  herdr-app do layout.switch --name $LAYOUT"
  fi
fi
echo "To go back to the shipped window: herdr-app do layout.switch --name main"
