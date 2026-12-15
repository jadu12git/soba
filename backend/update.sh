#!/usr/bin/env bash
# Get the latest Soba from GitHub and restart the server, in one go.
#
#   cd backend
#   ./update.sh          # then open (or refresh) http://127.0.0.1:8000/demo
#   ./update.sh 8001     # if you run Soba on another port
#
# Use it after a pull request is merged. Step by step, it:
#   1. stops if you have uncommitted changes (so nothing of yours gets lost);
#   2. switches to the main branch and downloads the newest commits (git pull);
#   3. installs any new or updated Python packages into backend/.venv;
#   4. stops the Soba server that's already running on the port, if there is one;
#   5. starts the server again with ./run.sh, so it runs the new code.
set -euo pipefail

cd "$(dirname "$0")"          # the backend folder
PORT="${1:-8000}"

if [[ -n "$(git status --porcelain)" ]]; then
  echo "You have changes that aren't committed yet:"
  git status --short
  echo "Commit them (or run 'git stash' to put them aside), then run ./update.sh again."
  exit 1
fi

echo "1/4  Switching to main and pulling the latest code…"
git switch --quiet main
git pull --ff-only
echo "     Now at: $(git log --oneline -1)"

echo "2/4  Installing Python packages (quick if nothing changed)…"
.venv/bin/python -m pip install --quiet -e '.[dev]'

echo "3/4  Stopping the old Soba server on port ${PORT}, if it's running…"
for pid in $(lsof -tiTCP:"${PORT}" -sTCP:LISTEN 2>/dev/null || true); do
  if ps -o command= -p "$pid" | grep -q "soba.main"; then
    kill "$pid"
    # Wait up to 5 s for it to let go of the port.
    for _ in 1 2 3 4 5 6 7 8 9 10; do kill -0 "$pid" 2>/dev/null || break; sleep 0.5; done
    echo "     Stopped the old server (PID $pid)."
  else
    echo "     Port ${PORT} is used by something that isn't Soba; leaving it alone."
    echo "     Try:  ./update.sh $((PORT + 1))"
    exit 1
  fi
done

echo "4/4  Starting the new server. When the page is open, refresh it once."
exec ./run.sh "$PORT"
