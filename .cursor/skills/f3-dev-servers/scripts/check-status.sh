#!/usr/bin/env bash
# Check status of f3-nation dev servers
# Uses netcat for fast port checking (lsof is too slow on macOS)

# Probe this checkout's ports, which `pnpm local:setup --slot N` shifts by N*100.
# shellcheck source=../../../../scripts/lib/local-ports.sh
source "$(dirname "${BASH_SOURCE[0]}")/../../../../scripts/lib/local-ports.sh"
load_local_ports

echo "=== F3 Nation Dev Server Status ==="
echo ""

# name | port | start command
services=(
    "Map|${F3_MAP_PORT:-3000}|pnpm -F f3-map dev"
    "API|${F3_API_PORT:-3001}|pnpm -F f3-api dev"
    "Admin|${F3_ADMIN_PORT:-3002}|pnpm -F f3-admin dev"
    "Me|${F3_ME_PORT:-3003}|pnpm -F f3-me dev"
    "Auth2 (Docker)|${F3_AUTH_PORT:-3004}|pnpm docker:up"
    "Homepage|${F3_HOMEPAGE_PORT:-3005}|pnpm -F f3-homepage dev"
    "Region pages|${F3_REGION_PAGES_PORT:-3006}|pnpm -F f3-region-pages dev"
    "Slackbot|${F3_SLACKBOT_PORT:-3007}|pnpm -F f3-slackbot dev"
    "Auth provider|${F3_PROVIDER_PORT:-3008}|pnpm -F f3-identity dev"
)

for entry in "${services[@]}"; do
    IFS='|' read -r name port start <<< "$entry"
    if nc -z localhost "$port" 2>/dev/null; then
        echo "✅ $name (port $port): RUNNING"
    else
        echo "❌ $name (port $port): NOT RUNNING"
        if [[ "$start" == "pnpm docker:up" ]]; then
            echo "   Start with: $start"
        else
            echo "   Start with: $start  (or 'pnpm dev --include-py' to start all)"
        fi
    fi
done

echo ""
