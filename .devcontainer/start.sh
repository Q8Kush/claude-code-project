#!/usr/bin/env bash
# Starts the demo in the background and waits until it answers. Log: /tmp/jockey.log
cd "$(dirname "$0")/.."; ok() { curl -sf http://localhost:8080/api/health >/dev/null; }
ok || setsid nohup node server/index.js > /tmp/jockey.log 2>&1 < /dev/null &
for _ in $(seq 60); do ok && echo "Zol Jockey is ready: open port 8080 in the Ports tab" && exit 0; sleep 1; done; tail -20 /tmp/jockey.log; exit 1
