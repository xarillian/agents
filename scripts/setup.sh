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

# oneironautics logs session transcripts and facts into SQLite (installed via cargo from egregore).
if ! command -v oneironautics >/dev/null && [ ! -x "$HOME/.cargo/bin/oneironautics" ]; then
    if command -v cargo >/dev/null; then
        echo "oneironautics is not installed; building from $EGREGORE/oneironautics..."
        cargo install --path "$EGREGORE/oneironautics"
    else
        echo "cargo is not installed; install Rust and run \`cargo install --path $EGREGORE/oneironautics\`" >&2
    fi
fi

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
"$EGREGORE/oneironautics/embed/build.sh" || echo "oneironautics/embed/build.sh failed; memory search matches keywords only" >&2

"$REPO/scripts/update.sh" --profile "$PROFILE"
