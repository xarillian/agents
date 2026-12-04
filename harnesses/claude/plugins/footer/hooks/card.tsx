import { line } from './runs.js'
import type { Run, Table } from './runs.js'

export const CARD_WIDTH = 48

/** Solid-filled card overlay so prompt text underneath doesn't bleed through. */
export function card(table: Table, title: readonly Run[], rows: readonly Run[][]) {
  const { Box } = table

  return (
    <Box flexDirection="column" width={CARD_WIDTH} borderStyle="round" borderColor="subtle" backgroundColor="userMessageBackground" paddingX={1}>
      {line(table, title)}
      {rows.map(row => line(table, row))}
    </Box>
  )
}
