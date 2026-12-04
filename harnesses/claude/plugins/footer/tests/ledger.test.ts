import { describe, expect, test } from 'claude-code/testing'

import { EMPTY_LEDGER, record } from '../hooks/ledger.js'

const request = (uncached: number, read: number, written: number, output = 10) => ({
  model: 'claude-opus-5-5',
  input_tokens: uncached,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: written,
  output_tokens: output,
})

describe('ledger accumulation', () => {
  test('sums token counts across requests', () => {
    const ledger = record(record(EMPTY_LEDGER, request(100, 0, 900), true), request(50, 900, 50), true)

    expect(ledger).toMatchObject({ input: 150, output: 20, cacheRead: 900, cacheWrite: 950 })
  })

  test('computes cache reuse as percentage of total prompt tokens', () => {
    expect(record(EMPTY_LEDGER, request(10, 900, 90), true).reuse).toEqual([90])
  })

  test('counts subagent tokens in totals without appending to reuse chart', () => {
    const ledger = record(EMPTY_LEDGER, request(10, 900, 90), false)

    expect(ledger.input).toBe(10)
    expect(ledger.reuse).toEqual([])
  })

  test('skips reuse sample when prompt token count is zero', () => {
    expect(record(EMPTY_LEDGER, request(0, 0, 0), true).reuse).toEqual([])
  })

  test('retains at most the 64 most recent reuse samples', () => {
    let ledger = EMPTY_LEDGER
    for (let read = 0; read < 70; read++) ledger = record(ledger, request(100 - read, read, 0), true)

    expect(ledger.reuse).toHaveLength(64)
    expect(ledger.reuse[0]).toBe(6)
  })
})
