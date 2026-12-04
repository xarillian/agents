import type { PromptDecoration } from 'claude-code'

/** Keep every line prefixed with `>`, including blank lines, so multi-paragraph quotes stay one block. */
export const quoteBlock = (selection: string) =>
  selection
    .trim()
    .split('\n')
    .map(line => (line.trim() ? `> ${line.trimEnd()}` : '>'))
    .join('\n')

export function quoteAt(textBeforeCursor: string, selection: string): string {
  let lead = ''
  if (textBeforeCursor.trim()) {
    if (textBeforeCursor.endsWith('\n\n')) lead = ''
    else if (textBeforeCursor.endsWith('\n')) lead = '\n'
    else lead = '\n\n'
  }

  return `${lead}${quoteBlock(selection)}\n\n`
}

export const firstLine = (selection: string) => {
  const lines = selection.trim().split('\n')
  return lines.length > 1 ? `${lines[0]} …` : (lines[0] ?? '')
}

const QUOTE_MARK = /^\s*>\s?/

const isQuoteLine = (line: string) => QUOTE_MARK.test(line)

export const hasQuote = (text: string) => text.split('\n').some(isQuoteLine)

const TINT = 'userMessageBackgroundHover'

export function quoteDecorations(text: string): PromptDecoration[] {
  const runs: PromptDecoration[] = []
  let offset = 0

  for (const line of text.split('\n')) {
    const marker = QUOTE_MARK.exec(line)?.[0]
    if (marker) {
      runs.push({ start: offset, end: offset + marker.length, color: 'warning', backgroundColor: TINT })
      if (line.length > marker.length) {
        runs.push({ start: offset + marker.length, end: offset + line.length, italic: true, backgroundColor: TINT })
      }
    }
    offset += line.length + 1
  }

  return runs
}

export type Part = { kind: 'text' | 'quote' | 'comment'; lines: string[] }

/**
 * Group a message into quotes, each quote's immediate reply paragraph, and standalone text.
 * Only the first paragraph following a quote is treated as its reply so later paragraphs stay plain.
 */
export function readThread(text: string): Part[] {
  const parts: Part[] = []

  for (const line of text.split('\n')) {
    const current = parts.at(-1)
    if (isQuoteLine(line)) {
      if (current?.kind === 'quote') current.lines.push(line.replace(QUOTE_MARK, ''))
      else parts.push({ kind: 'quote', lines: [line.replace(QUOTE_MARK, '')] })
      continue
    }
    if (!line.trim()) {
      if (current && current.kind !== 'quote') current.lines.push(line)
      continue
    }
    if (current?.kind === 'quote') {
      parts.push({ kind: 'comment', lines: [line] })
    } else if (current?.kind === 'comment' && current.lines.at(-1)?.trim()) {
      current.lines.push(line)
    } else if (current?.kind === 'text') {
      current.lines.push(line)
    } else {
      parts.push({ kind: 'text', lines: [line] })
    }
  }

  return parts.map(part => ({ ...part, lines: trimBlankEnds(part.lines) })).filter(part => part.lines.length > 0)
}

function trimBlankEnds(lines: string[]) {
  const first = lines.findIndex(line => line.trim())
  const last = lines.findLastIndex(line => line.trim())

  return first === -1 ? [] : lines.slice(first, last + 1)
}
