import { describe, expect, test } from 'claude-code/testing'

import { withEllipses } from '../hooks/ellipsis.js'

const REPLY = [
  'The detector reads the final reply. source has three producers and zero consumers. Nothing in **Chorus** logs below `Warn`.',
  '',
  '- Keep the cache warm between runs',
  '1. Drop the cache: it costs 2 GiB',
].join('\n')

const quote = (selection: string) => withEllipses(selection, ['An older reply.', REPLY])

describe('withEllipses', () => {
  test('omits ellipses for a complete sentence', () => {
    expect(quote('source has three producers and zero consumers.')).toBe('source has three producers and zero consumers.')
  })

  test('omits ellipses for a complete sentence without its trailing period', () => {
    expect(quote('Nothing in Chorus logs below Warn')).toBe('Nothing in Chorus logs below Warn')
  })

  test('adds a trailing ellipsis for a sentence prefix', () => {
    expect(quote('source has three producers')).toBe('source has three producers…')
  })

  test('adds a leading ellipsis for a sentence suffix', () => {
    expect(quote('zero consumers.')).toBe('…zero consumers.')
  })

  test('adds ellipses at both ends for a mid-sentence fragment', () => {
    expect(quote('three producers and')).toBe('…three producers and…')
  })

  test('treats a list item as starting at its text rather than its marker', () => {
    expect(quote('Keep the cache warm')).toBe('Keep the cache warm…')
  })

  test('treats text after a colon as a clause boundary', () => {
    expect(quote('it costs 2 GiB')).toBe('it costs 2 GiB')
  })

  test('matches reply text across stripped Markdown formatting', () => {
    expect(quote('in Chorus logs below Warn.')).toBe('…in Chorus logs below Warn.')
  })

  test('places ellipses only at the outer ends of multi-line selections', () => {
    expect(quote('Keep the cache warm between runs\n1. Drop the')).toBe(
      'Keep the cache warm between runs\n1. Drop the…',
    )
  })

  test('leaves selections not found in any reply unchanged', () => {
    expect(withEllipses('cargo build failed', [REPLY])).toBe('cargo build failed')
  })
})
