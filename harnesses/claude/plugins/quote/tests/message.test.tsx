import { describe, expect, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, RenderSurface } from 'claude-code'

const SURFACES = ['terminal', 'desktop'] as const

const SENT = "> source has three producers and zero consumers.\n\new, drop it"

function standInForEngine(on: On) {
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })
}

const mountMessage = ($: Engine, surface: RenderSurface, text: string, from?: { name: string }) =>
  $.ui.mount({
    plugin: 'quote',
    surface,
    component: 'UserMessage',
    props: { text, origin: { kind: 'composer' }, isExpanded: true, ...(from ? { from } : {}) },
  })

for (const surface of SURFACES) {
  describe(`quoted user message on ${surface}`, () => {
    test('renders quotes as a Claude-labelled card with the reply indented beneath', async ($, on) => {
      standInForEngine(on)
      const message = await mountMessage($, surface, SENT)
      const texts = await message.findAll({ type: 'Text' })

      expect(texts.find(found => found.text === 'source has three producers and zero consumers.')?.props).toMatchObject({
        italic: true,
      })
      expect(texts.some(found => found.text === ' Claude ')).toBe(true)
      expect(texts.map(found => found.text)).toEqual(expect.arrayContaining(['↳ ', 'ew, drop it']))
    })

    test('indents every reply line by two columns without shifting the quote card', async ($, on) => {
      standInForEngine(on)
      const message = await mountMessage($, surface, '> hello\n\nfirst line\nsecond line')
      const boxes = await message.findAll({ type: 'Box' })
      const insetRows = boxes.filter(found => found.props.marginLeft === 2)

      expect(insetRows).toHaveLength(2)
      expect(insetRows.map(found => found.text)).toEqual(['↳ first line', '  second line'])
      expect(boxes.find(found => found.props.borderStyle === 'round')?.props.marginLeft).toBeUndefined()
    })

    test('delegates plain messages without quotes to the engine', async ($, on) => {
      standInForEngine(on)

      expect(await (await mountMessage($, surface, 'just a thought')).drawn()).toMatchObject({ children: ['engine'] })
    })

    test('delegates messages from other agents to the engine', async ($, on) => {
      standInForEngine(on)

      expect(await (await mountMessage($, surface, SENT, { name: 'scout' })).drawn()).toMatchObject({
        children: ['engine'],
      })
    })
  })
}
