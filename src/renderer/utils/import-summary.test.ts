import { expect, it } from 'vitest'
import { importSummary } from './import-summary'

it('distinguishes terminal totals, punches in range and local additions', () => {
  const counts = { fetched: 3624, inRange: 147, imported: 147, localOnly: 147, ignored: 0 }
  expect(importSummary('Reader', counts)).toBe(
    'Reader — 147 of 3624 records in range. Added 147 to Access Logs. 147 local only (no IN/OUT).',
  )
  expect(importSummary('Reader', { ...counts, imported: 0, localOnly: 0 })).toContain(
    '147 already saved.',
  )
})
