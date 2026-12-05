# Agent Harnesses
Personal dotfiles and machine profiles for `pi`, Claude Code, and Antigravity.

Shared skills and slash commands live in `egregore` (`~/dev/projects/egregore`, configurable via `EGREGORE_DIR`). This repository stores machine-specific profiles, harness settings, hooks, session memory, and the `scripts/` that install and link `egregore` alongside local overrides.

## Quick start

```sh
git clone https://github.com/xarillian/agents ~/.agents
cd ~/.agents
./scripts/setup.sh --profile <technicolor|treetops|kaleidoscope>
```

- `scripts/refresh.sh --profile <technicolor|treetops|kaleidoscope>` generates content, refreshes symlinks, adds Claude Code marketplaces, and installs missing pi packages and Claude Code plugins
- `scripts/update.sh --profile <technicolor|treetops|kaleidoscope>` manages updates for all bodies

## Source of truth

`~/.agents` is king. `~/.pi`, `~/.claude`, `~/.gemini` and `~/.config/herdr-app` hold links and generated output; when they disagree with this repo, they are wrong.

## Repo map

```text
bin/          Tools to run by hand
hooks/        Scripts that harness hooks run
memory/       The log of past sessions and the facts drawn from it; `bin/memory` runs it
harnesses/    What belongs to one harness:
  antigravity/  config/ (mirrors ~/.gemini/config) and footer/ (CLI statusline)
  claude/       settings.json (linked to ~/.claude) and plugins/
  pi/           config/ (mirrors ~/.pi) and packages/
  herdr/        config/ (mirrors ~/.config/herdr-app) and mods/, for the Herdr app
scripts/      setup.sh, update.sh, refresh.sh and their shared lib.sh
profiles/     What differs per machine: host context, skills, skill usage log
```

## Memory

`memory/` records Claude Code, `pi`, and Antigravity session transcripts into a local SQLite FTS5 database at `insights/memory.db` via harness hooks and extensions, with secrets masked by `betterleaks` before storage. Durable findings live in `facts` and `fact_sources` and are cached in Redis, which injects up to five pinned facts and the most-read facts per scope at session start.

Run `~/.agents/bin/memory` to inspect or manage the log (`search`, `read`, `list`, `candidates`, `record`, `describe`, `query`, `pin`, `forget`, and `pinned`). It requires Node.js with `node:sqlite`, `betterleaks` for masking, and Redis 7.4 or newer for per-field pin expiration.
