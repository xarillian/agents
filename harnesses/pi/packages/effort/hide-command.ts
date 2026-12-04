import type { AutocompleteProvider, AutocompleteSuggestions } from "@earendil-works/pi-tui";

/** Match a bare `/name` prefix (no trailing space/slash), which is when command completions appear. */
const COMMAND_NAME_PREFIX = /^\/[^\s/]*$/;

/** Filter built-in commands out of slash completion when an extension supersedes them. */
export function hideCommand(current: AutocompleteProvider, name: string): AutocompleteProvider {
	return {
		triggerCharacters: current.triggerCharacters,
		getSuggestions: async (lines, line, column, options) =>
			withoutCommand(await current.getSuggestions(lines, line, column, options), name),
		applyCompletion: (lines, line, column, item, prefix) => current.applyCompletion(lines, line, column, item, prefix),
		shouldTriggerFileCompletion: (lines, line, column) => current.shouldTriggerFileCompletion?.(lines, line, column) ?? true,
	};
}

export function withoutCommand(suggestions: AutocompleteSuggestions | null, name: string): AutocompleteSuggestions | null {
	if (!suggestions || !COMMAND_NAME_PREFIX.test(suggestions.prefix)) return suggestions;

	const items = suggestions.items.filter((item) => item.value !== name);
	return items.length > 0 ? { ...suggestions, items } : null;
}
