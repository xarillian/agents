#!/usr/bin/env bash
# Update installed agent harnesses and their managed packages and plugins.

set -euo pipefail

source "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
parse_profile "$@"
shift 2
[[ $# == 0 ]] || usage

require_command pi
require_command claude
require_command agy

pi update --all
claude update
agy update
claude plugin marketplace update

# Built-in and org-synced plugins come with Claude Code or the org, not from a marketplace, and `plugin update` fails on them.
claude plugin list --json |
jq -r '.[] | select(.id | test("@(builtin|synced)$") | not) | [.id, .scope] | @tsv' |
while IFS=$'\t' read -r plugin scope; do
    claude plugin update "$plugin" --scope "$scope" --yes
done


# updates can clobber symlinked config (e.g. ~/.claude/settings.json)
# with plain files; re-link everything so local overrides always win.
"$REPO/scripts/refresh.sh" --profile "$PROFILE"
