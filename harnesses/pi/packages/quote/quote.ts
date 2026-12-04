export function appendQuote(draft: string, selection: string): string {
	let lead = "";
	if (draft.trim()) {
		if (draft.endsWith("\n\n")) lead = "";
		else if (draft.endsWith("\n")) lead = "\n";
		else lead = "\n\n";
	}

	return `${lead}${quoteBlock(selection)}\n\n`;
}

export function firstLine(selection: string): string {
	const lines = selection.trim().split("\n");
	return lines.length > 1 ? `${lines[0]} …` : (lines[0] ?? "");
}

/** Keep every line prefixed with `>`, including blank lines, so multi-paragraph quotes stay one block. */
const quoteBlock = (selection: string) =>
	selection
		.trim()
		.split("\n")
		.map((line) => (line.trim() ? `> ${line.trimEnd()}` : ">"))
		.join("\n");
