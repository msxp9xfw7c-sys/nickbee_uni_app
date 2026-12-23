#!/bin/bash
# Starts the app from any folder name and opens it in the browser.
set -u

cd "$(dirname "$0")" || exit 1
PORT="${PORT:-3000}"

if ! command -v npm >/dev/null 2>&1; then
	echo "Node.js and npm are not installed. Install them from https://nodejs.org"
	exit 1
fi

if [ ! -d node_modules ]; then
	echo "Installing packages. This takes a few minutes."
	npm install || { echo "Install failed."; exit 1; }
fi

if [ ! -f .env ]; then
	echo "Warning: .env is missing. Copy .env.example to .env and add your keys."
fi

npm run dev &
server_pid=$!
trap 'kill "$server_pid" 2>/dev/null' EXIT INT TERM

for _ in {1..60}; do
	if curl --silent --fail "http://127.0.0.1:$PORT/" >/dev/null; then
		open "http://localhost:$PORT"
		break
	fi
	sleep 1
done

wait "$server_pid"
