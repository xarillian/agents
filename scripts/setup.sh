#!/usr/bin/env bash
# Install and provision the Pi, Claude Code, and Antigravity harnesses.

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
parse_profile "$@"
shift 2
[[ $# == 0 ]] || usage

## == pi.dev ==
if ! command -v pi >/dev/null; then
    echo "pi.dev is not installed; installing..."
    curl -fsSL https://pi.dev/install.sh | sh
fi

## == Claude Code ==
if ! command -v claude >/dev/null; then
    echo "claude code is not installed; installing..."
    curl -fsSL https://claude.ai/install.sh | sh
fi

## == Antigravity ==
if ! command -v agy >/dev/null; then
    echo "antigravity cli is not installed; installing..."
    curl -fsSL https://antigravity.google/cli/install.sh | bash
fi

## == Redis ==
# Holds the facts `memory pin` puts before each session. Nothing can rebuild them, so
# Redis is told to keep every write on disk rather than its periodic snapshot.
persist_redis_writes() {
    local attempt

    for attempt in {1..25}; do
        redis-cli ping >/dev/null 2>&1 && break
        sleep 0.2
    done
    redis-cli config set appendonly yes >/dev/null
    redis-cli config rewrite >/dev/null
}

if ! command -v redis-cli >/dev/null; then
    if command -v brew >/dev/null; then
        echo "redis is not installed; installing..."
        brew install redis
        brew services start redis
    else
        echo "redis is not installed; install Redis 7.4 or newer and start it, or sessions start without stored facts" >&2
    fi
fi
command -v redis-cli >/dev/null && persist_redis_writes

## == betterleaks ==
# Masks secrets before `memory` logs a session; without it nothing is logged.
if ! command -v betterleaks >/dev/null; then
    if command -v brew >/dev/null; then
        echo "betterleaks is not installed; installing..."
        brew install betterleaks
    else
        echo "betterleaks is not installed; install it, or sessions are not logged" >&2
    fi
fi

"$REPO/scripts/update.sh" --profile "$PROFILE"
