#!/bin/bash
# stop.sh — 停止本專案啟動的 Oracle 與兩條測試鏈
PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$PROJECT_ROOT/scripts/lib/env.sh"
for NAME in oracle chainA chainB; do stop_service "$PROJECT_ROOT/logs/$NAME.pid"; done
echo "Stopped."
