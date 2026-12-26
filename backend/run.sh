#!/usr/bin/env bash
# Start the Soba server for local development.
#
#   cd backend
#   ./run.sh            # then open http://127.0.0.1:8000/demo
#   ./run.sh 8001       # use another port if 8000 is busy
#
# What it does, so you don't have to remember each step:
#   1. Uses the project's virtual environment (backend/.venv).
#   2. Keeps one master secret in backend/.soba-secret, so simulated prices stay
#      the same across restarts. That file is in .gitignore: never commit it.
#   3. Starts uvicorn with --app-dir src, so Python finds the `soba` package even
#      when the editable-install link is skipped (a macOS quirk with newer
#      Python, especially for projects inside iCloud-synced folders like Documents).
#   4. Reads extra settings from backend/.env when that file exists, one NAME=value per
#      line (for example SOBA_AI_PROVIDER=anthropic). It is in .gitignore too: keep keys
#      there, never in the code.
set -euo pipefail

cd "$(dirname "$0")"          # always run from the backend folder, wherever you call it from
PORT="${1:-8000}"

if [[ ! -x .venv/bin/python ]]; then
  echo "No virtual environment found in backend/.venv."
  echo "Create it first (README step 3):"
  echo "  python3.15 -m venv .venv && source .venv/bin/activate && pip install -e '.[dev]'"
  exit 1
fi

if [[ -f .env ]]; then
  set -a; source ./.env; set +a
fi

if [[ -z "${SOBA_MASTER_SECRET:-}" ]]; then
  if [[ ! -s .soba-secret ]]; then
    (umask 077; .venv/bin/python -c "import secrets; print(secrets.token_hex(32))" > .soba-secret)  # only you can read it
    echo "Created a new master secret in backend/.soba-secret"
  fi
  SOBA_MASTER_SECRET="$(cat .soba-secret)"
  export SOBA_MASTER_SECRET
fi

# Check the port BEFORE starting: otherwise uvicorn spends ~5 s generating price history
# and only then fails with "address already in use".
if ! .venv/bin/python -c "import socket,sys; s=socket.socket(); s.bind(('127.0.0.1', int(sys.argv[1])))" "$PORT" 2>/dev/null; then
  echo "Port ${PORT} is already in use, probably by a Soba server you started earlier."
  echo "Find it:   lsof -nP -iTCP:${PORT} -sTCP:LISTEN"
  echo "Stop it:   kill <the PID number from that list>"
  echo "Or pick another port:   ./run.sh $((PORT + 1))"
  exit 1
fi

echo "Starting Soba. When you see 'Application startup complete', open:"
echo "  http://127.0.0.1:${PORT}/demo"
echo "Keep this terminal open while you use the page. Press Ctrl+C to stop."
exec .venv/bin/python -m uvicorn --factory soba.main:app_factory \
  --app-dir src --host 127.0.0.1 --port "$PORT"
