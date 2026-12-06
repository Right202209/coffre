#!/usr/bin/env bash
set -euo pipefail
source_dir=$(cd "$(dirname "$0")" && pwd)
command -v node >/dev/null 2>&1 || {
  echo 'Node.js >= 22.15.0 is required to install and run SFTP.' >&2
  exit 1
}
exec node "$source_dir/install.mjs"
