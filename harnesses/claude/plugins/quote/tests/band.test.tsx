import { describe, expect, mock, test } from 'claude-code/testing'
import type { Engine } from 'claude-code/testing'
import type { On, RenderSurface } from 'claude-code'

const SURFACES = ['terminal', 'desktop'] as const

const BAND = {
  hasSurvey: false,
  isCollapsed: false,
  isWorking: false,
  maxRows: 30,
  bodyColumns: 80,
  scroll: { offset: 0, bodyRows: 30 },
  view: {},
}

type Screen = { highlight?: string; draft: string; cursor: number; sent: string[]; replies: string[] }

function standInForEngine(on: On) {
  const screen: Screen = { draft: '', cursor: 0, sent: [], replies: [] }

  on('session.start', ($, e) => ({ cwd: e.cwd }))
  on('session.messages', () => ({
    value: screen.replies.map(text => ({ role: 'assistant' as const, text, toolUses: [] })),
  }))
  on('prompt.submit', ($, e) => {
    screen.sent.push(e.text)
    return { text: e.text }
  })
  on('ui.selection', () => ({ value: screen.highlight === undefined ? undefined : { text: screen.highlight } }))
  on('prompt.read', () => ({ value: { text: screen.draft, cursor: screen.cursor } }))
  on('prompt.fill', ($, e) => {
    screen.draft = screen.draft.slice(0, screen.cursor) + e.text + screen.draft.slice(screen.cursor)
    screen.cursor += e.text.length
    return { isFilled: true }
  })
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)
    return <Text>engine</Text>
  })

  return screen
}

type Session = { $: Engine; clock: ReturnType<typeof mock.clock>; screen: Screen; surface: RenderSurface }

async function startSession($: Engine, on: On, surface: RenderSurface): Promise<Session> {
  const clock = mock.clock(on)
  const screen = standInForEngine(on)
  await $.session.start({ cwd: '/work', surface: 'terminal', isInteractive: true })
  return { $, clock, screen, surface }
}

const mountBand = ({ $, surface }: Session) =>
  $.ui.mount({ plugin: 'quote', surface, component: 'AbovePrompt', props: BAND })

async function highlight(session: Session, text: string | undefined) {
  session.screen.highlight = text
  await session.clock.advance(400)
}

async function quote(session: Session, text: string) {
  await highlight(session, text)
  const band = await mountBand(session)
  await band.press({ key: 'quote' })
  await band.unmount()
}

function type(session: Session, text: string) {
  session.screen.draft = text
  session.screen.cursor = text.length
}

const send = ({ $ }: Session, text: string) => $.prompt.submit({ text, wait: false, origin: { kind: 'composer' } })

const shown = async (session: Session) => {
  const band = await mountBand(session)
  const texts = (await band.findAll({ type: 'Text' })).map(found => found.text)
  await band.unmount()
  return texts
}

for (const surface of SURFACES) {
  describe(`quote offer band on ${surface}`, () => {
    test('offers to quote selected text', async ($, on) => {
      const session = await startSession($, on, surface)
      await highlight(session, 'source has three producers and zero consumers.')

      expect(await shown(session)).toContain('source has three producers and zero consumers.')
    })

    test("renders the engine's band when nothing is highlighted or offered", async ($, on) => {
      const session = await startSession($, on, surface)
      await highlight(session, undefined)

      expect(await shown(session)).toEqual(['engine'])
    })

    test('inserts quoted text at cursor as its own paragraph', async ($, on) => {
      const session = await startSession($, on, surface)
      type(session, 'two things first:')

      await quote(session, 'source has three producers.')

      expect(session.screen.draft).toBe('two things first:\n\n> source has three producers.\n\n')
    })

    test('preserves submitted message text verbatim', async ($, on) => {
      const session = await startSession($, on, surface)
      await quote(session, 'source has three producers.')

      await send(session, '> source has three producers.\n\new, drop it\n\nalso, how is the build?')

      expect(session.screen.sent).toEqual(['> source has three producers.\n\new, drop it\n\nalso, how is the build?'])
    })

    test('adds ellipses around a mid-sentence selection from a reply', async ($, on) => {
      const session = await startSession($, on, surface)
      session.screen.replies = ['source has three producers and zero consumers.']

      await quote(session, 'three producers')

      expect(session.screen.draft).toBe('> …three producers…\n\n')
    })

    test('does not re-offer text after it has been quoted', async ($, on) => {
      const session = await startSession($, on, surface)
      await quote(session, 'quoted once')

      await session.clock.advance(2000)

      expect(await shown(session)).not.toContain('❝')
    })

    test('dismisses the offer when the dismiss button is pressed', async ($, on) => {
      const session = await startSession($, on, surface)
      await highlight(session, 'not this one')
      const band = await mountBand(session)

      await band.press({ key: 'dismiss' })

      expect(await band.drawn()).toMatchObject({ children: ['engine'] })
    })

    test('expires an untouched offer after the timeout', async ($, on) => {
      const session = await startSession($, on, surface)
      await highlight(session, 'left alone')
      expect(await shown(session)).toContain('left alone')

      await session.clock.advance(9000)

      expect(await shown(session)).toEqual(['engine'])
    })

    test('withdraws the offer when the selection clears', async ($, on) => {
      const session = await startSession($, on, surface)
      await highlight(session, 'gone soon')
      await highlight(session, undefined)

      expect(await shown(session)).toEqual(['engine'])
    })

    test('ignores selections that match text already in the prompt draft', async ($, on) => {
      const session = await startSession($, on, surface)
      session.screen.draft = 'please fix the eviction scan'

      await highlight(session, 'eviction scan')

      expect(await shown(session)).toEqual(['engine'])
    })
  })
}
