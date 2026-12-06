#!/usr/bin/env bash
set -euo pipefail
source_dir=$(cd "$(dirname "$0")" && pwd)
app_dir=${HERDR_APP_HOME:-"$HOME/.config/herdr-app"}
mod_dir="$app_dir/mods/sftp"
if [[ -d "$mod_dir" && ! -f "$mod_dir/.herdr-sftp-owned" ]]; then
  echo "Refusing to overwrite an existing sftp mod: $mod_dir" >&2
  exit 1
fi
command -v node >/dev/null 2>&1 || {
  echo 'Node.js >= 22.15.0 is required to run SFTP backend.' >&2
  exit 1
}
mkdir -p "$mod_dir"
touch "$mod_dir/.herdr-sftp-owned"
rm -rf "$mod_dir/.venv" "$mod_dir/backend.py" "$mod_dir/__pycache__"
cp "$source_dir"/mods/sftp/*.js "$source_dir"/mods/sftp/*.mjs "$source_dir"/mods/sftp/*.svg "$source_dir"/mods/sftp/mod.json "$mod_dir/"
herdr-app check "$mod_dir"
echo 'Installed. Open with: herdr-app do mod.open --name sftp'
