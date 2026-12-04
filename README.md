# Agent Harnesses
Personal setup for `pi`, Claude Code, and Antigravity depending on the machine.

This repo contains setup and update scripts for those harnesses, links 'em to their appropriate dirs, and generated instructions. Bespoke packages for `pi` and plugins for the chassis are stored here, as well.

## Quick Start

```sh
git clone https://github.com/xarillian/agents ~/.agents
cd ~/.agents
./scripts/setup.sh --profile <technicolor|treetops|kaleidoscope>
```

- `scripts/refresh.sh --profile <technicolor|treetops|kaleidoscope>` generates content, refreshes symlinks, adds Claude Code marketplaces, and installs missing pi packages and Claude Code plugins
- `scripts/update.sh --profile <technicolor|treetops|kaleidoscope>` manages updates for all bodies

## Source of Truth

`~/.agents` is king. `~/.pi`, `~/.claude`, `~/.gemini` and `~/.config/herdr-app` hold links and generated output; when they disagree with this repo, they are wrong.

## Memory

Every session's events are appended to a SQLite log at `insights/memory.db`, which Git ignores. `bin/memory` searches it (`search`, `read`, `list`, `describe`) and runs SQL on it (`query`), which may write the facts sessions learn (`facts`, citing their events in `fact_sources`) but nothing else. `betterleaks` masks secrets before an event is logged or a fact written, and nothing is logged without it. Each machine keeps its own log. The local Redis caches the facts each session is shown as it starts: those pinned with `memory pin`, and those sessions looked up most in the last 30 days. Edits to a fact reach the cache, and a superseded or deleted fact leaves it. Without Redis, sessions start with the log alone.

## Repo Map

```text
bin/          Tools to run by hand
commands/     Slash commands shared by every harness
hooks/        Scripts that harness hooks run
memory/       The log of past sessions and the facts drawn from it; `bin/memory` runs it
skills/       Skills shared by every harness
harnesses/    What belongs to one harness:
  antigravity/  config/ (mirrors ~/.gemini/config) and footer/ (CLI statusline)
  claude/       settings.json (linked to ~/.claude) and plugins/
  pi/           config/ (mirrors ~/.pi) and packages/
  herdr/        config/ (mirrors ~/.config/herdr-app) and mods/, for the Herdr app
scripts/      setup.sh, update.sh, refresh.sh and their shared lib.sh
profiles/     What differs per machine: host context, skills, skill usage log
```
