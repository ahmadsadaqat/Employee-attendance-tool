export type ImportCounts = {
  fetched: number
  inRange: number
  imported: number
  localOnly: number
  ignored: number
}

export function importSummary(source: string, counts: ImportCounts) {
  const { fetched, inRange, imported, localOnly, ignored } = counts
  const existing = inRange - imported - ignored
  const parts = [
    `${source} — ${inRange} of ${fetched} records in range.`,
    `Added ${imported} to Access Logs.`,
  ]
  if (localOnly) parts.push(`${localOnly} local only (no IN/OUT).`)
  if (existing > 0) parts.push(`${existing} already saved.`)
  if (ignored) parts.push(`${ignored} double punches ignored.`)
  return parts.join(' ')
}
