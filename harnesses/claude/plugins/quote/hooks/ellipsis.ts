const ELLIPSIS = '…'
const ENDS_SENTENCE = /[.!?:;]["')\]]*$/
const OPENS_LINE = /^\s*(?:[-*+]|\d{1,2}[.)]|#{1,6}|>)?\s*$/

/**
 * Add ellipses where a highlight starts or ends mid-sentence. Because a selection alone
 * can be ambiguous (for example, a sentence starting with a lowercase identifier),
 * match it against recent assistant replies and inspect the surrounding text.
 * Selections not found in replies (such as tool output or code) stay verbatim.
 */
export function withEllipses(selection: string, replies: string[]): string {
  const quote = selection.trim()
  const cut = replies.map(reply => findQuoteBounds(reply, collapseWhitespace(quote))).find(context => context !== undefined)
  if (!cut) return quote

  return `${cut.isCutBefore ? ELLIPSIS : ''}${quote}${cut.isCutAfter ? ELLIPSIS : ''}`
}

function findQuoteBounds(reply: string, quote: string) {
  const lines = stripMarkdown(reply)
  const at = lines.replace(/\n/g, ' ').indexOf(quote)
  if (at === -1) return undefined

  const before = lines.slice(lines.lastIndexOf('\n', at - 1) + 1, at)
  const after = lines.slice(at + quote.length)

  return {
    isCutBefore: !OPENS_LINE.test(before) && !/[.!?:;]["')\]]*\s+$/.test(before),
    isCutAfter: !ENDS_SENTENCE.test(quote) && after !== '' && !/^\s*(\n|$)|^[.!?:;]/.test(after),
  }
}

/** Terminal selection collapses wrapped rows onto spaces, so match whitespace loosely. */
const collapseWhitespace = (text: string) => text.replace(/\s+/g, ' ').trim()

/** Strip inline Markdown while keeping line breaks intact to detect line-start boundaries. */
const stripMarkdown = (reply: string) =>
  reply
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*|__|[*`]/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
