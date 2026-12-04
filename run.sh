#!/usr/bin/env bash
# Start the Bill Split web app. Creates ./.venv with Flask + openpyxl on first run.
set -euo pipefail
cd "$(dirname "$0")"

VENV=.venv
if [ ! -x "$VENV/bin/python" ]; then
  echo "Setting up $VENV (first run)…"
  created=""
  for py in python3 python3.12 python3.11 python3.10 "$HOME/.pyenv/shims/python3"; do
    if command -v "$py" >/dev/null 2>&1 && "$py" -m venv "$VENV" 2>/dev/null; then
      created=1; break
    fi
    rm -rf "$VENV"
  done
  if [ -z "$created" ]; then
    echo "Could not create a virtualenv. On Ubuntu/Debian run: sudo apt install python3-venv" >&2
    exit 1
  fi
  "$VENV/bin/pip" install -q -r billsplit/requirements.txt
fi

exec "$VENV/bin/python" billsplit/app.py "$@"
