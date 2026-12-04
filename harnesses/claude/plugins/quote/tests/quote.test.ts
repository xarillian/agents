import { describe, expect, test } from 'claude-code/testing'

import { firstLine, quoteAt, quoteBlock, quoteDecorations, readThread } from '../hooks/quote.js'

describe('quoteAt and quoteBlock', () => {
  test('inserts quote first with trailing blank line into an empty prompt', () => {
    expect(quoteAt('', 'source has three producers.')).toBe('> source has three producers.\n\n')
  })

  test('separates quote from preceding text as a new paragraph', () => {
    expect(quoteAt('two things first:', 'one')).toBe('\n\n> one\n\n')
  })

  test('avoids extra blank lines when the prompt already ends with two newlines', () => {
    expect(quoteAt('before\n\n', 'one')).toBe('> one\n\n')
  })

  test('quotes multi-line selections as one block including blank lines', () => {
    expect(quoteBlock('The flow:\n\n1. parse\n2. draw')).toBe('> The flow:\n>\n> 1. parse\n> 2. draw')
  })

  test('truncates multi-line preview labels to the first line', () => {
    expect(firstLine('one line\nand another')).toBe('one line …')
    expect(firstLine('  just one  ')).toBe('just one')
  })
})

describe('quoteDecorations', () => {
  test('styles quote marker with warning color and text in italics', () => {
    expect(quoteDecorations('> drop it')).toEqual([
      { start: 0, end: 2, color: 'warning', backgroundColor: 'userMessageBackgroundHover' },
      { start: 2, end: 9, italic: true, backgroundColor: 'userMessageBackgroundHover' },
    ])
  })

  test('tracks character offsets across unquoted lines between quotes', () => {
    expect(quoteDecorations('> one\n\nok\n> two').map(({ start, end }) => [start, end])).toEqual([
      [0, 2],
      [2, 5],
      [10, 12],
      [12, 15],
    ])
  })

  test('returns no decorations for plain prompts', () => {
    expect(quoteDecorations('just a thought')).toEqual([])
  })
})

describe('readThread', () => {
  test('pairs each quote block with the comment paragraph directly beneath it', () => {
    expect(readThread("> source has three producers.\n\new, drop it\n\n> Nothing logs below Warn.\n\nfine for now")).toEqual([
      { kind: 'quote', lines: ['source has three producers.'] },
      { kind: 'comment', lines: ['ew, drop it'] },
      { kind: 'quote', lines: ['Nothing logs below Warn.'] },
      { kind: 'comment', lines: ['fine for now'] },
    ])
  })

  test('keeps text preceding the first quote as plain text', () => {
    expect(readThread('two notes:\n> one\nok')).toEqual([
      { kind: 'text', lines: ['two notes:'] },
      { kind: 'quote', lines: ['one'] },
      { kind: 'comment', lines: ['ok'] },
    ])
  })

  test('merges consecutive quote lines including blank quote lines into one quote', () => {
    expect(readThread('> first line\n>\n> second line\n\nthought')).toEqual([
      { kind: 'quote', lines: ['first line', '', 'second line'] },
      { kind: 'comment', lines: ['thought'] },
    ])
  })

  test('treats only the first paragraph under a quote as its reply', () => {
    expect(readThread("> one\n\new, drop it\n\nAnother Q before anything else: logs?")).toEqual([
      { kind: 'quote', lines: ['one'] },
      { kind: 'comment', lines: ['ew, drop it'] },
      { kind: 'text', lines: ['Another Q before anything else: logs?'] },
    ])
  })
})
