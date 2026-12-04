#!/usr/bin/env bash
# Install and provision the Pi, Claude Code, and Antigravity harnesses.

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
parse_profile "$@"
shift 2
[[ $# == 0 ]] || usage

if ! command -v pi >/dev/null; then
    echo "pi.dev is not installed; installing..."
    curl -fsSL https://pi.dev/install.sh | sh
fi

if ! command -v claude >/dev/null; then
    echo "claude code is not installed; installing..."
    curl -fsSL https://claude.ai/install.sh | sh
fi

if ! command -v agy >/dev/null; then
    echo "antigravity cli is not installed; installing..."
    curl -fsSL https://antigravity.google/cli/install.sh | bash
fi

# Redis caches pinned memory facts, which cannot be rebuilt from transcripts, so enable AOF persistence.
persist_redis_writes() {
    local attempt

    for attempt in {1..25}; do
        redis-cli ping >/dev/null 2>&1 && break
        sleep 0.2
    done
    if ! redis-cli ping >/dev/null 2>&1; then
        echo "redis is installed but not answering; start it (\`brew services start redis\`, or \`redis-server\`) and run this again" >&2
        exit 1
    fi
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

# betterleaks masks secrets before `memory` logs transcripts or facts; without it, ingestion fails closed.
if ! command -v betterleaks >/dev/null; then
    if command -v brew >/dev/null; then
        echo "betterleaks is not installed; installing..."
        brew install betterleaks
    else
        echo "betterleaks is not installed; install it, or sessions are not logged" >&2
    fi
fi

# memory search matches by meaning through chorus-llm; without it, search falls back to keyword matches.
if command -v brew >/dev/null; then
    for tool in scons cmake; do
        command -v "$tool" >/dev/null || brew install "$tool"
    done
fi
"$REPO/memory/embed/build.sh" || echo "memory/embed/build.sh failed; memory search matches keywords only" >&2

"$REPO/scripts/update.sh" --profile "$PROFILE"
