import { stripTerminalSequences } from "@earendil-works/pi-tui";

export function isOnScreen(text: string, screenLines: readonly string[]): boolean {
	const screen = collapseWhitespace(screenLines.map(stripTerminalSequences).join(" "));
	return screen.includes(collapseWhitespace(text));
}

const collapseWhitespace = (text: string) => text.replace(/\s+/g, " ").trim();
