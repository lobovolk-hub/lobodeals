export type SalesAvailability = Readonly<{
  storeSlug: string
  availability: 'available' | 'temporarily_unavailable'
  // Older responses only report health. Missing coverage remains uncertain.
  coverage?: 'partial' | 'authoritative-complete-current-set'
}>

export function getSalesAvailability(
  availability: readonly SalesAvailability[],
  storeSlugs: readonly string[],
  sourceUnavailable: boolean,
  aggregate: boolean
) {
  const byStore = new Map(availability.map((entry) => [entry.storeSlug, entry]))
  const affected = storeSlugs.filter((slug) => byStore.get(slug)?.availability === 'temporarily_unavailable')
  const allUnavailable = storeSlugs.length > 0 && affected.length === storeSlugs.length
  const globalUnavailable = sourceUnavailable || (aggregate && allUnavailable)
  const incomplete = globalUnavailable || storeSlugs.some((slug) => {
    const entry = byStore.get(slug)
    return entry?.availability !== 'available' || entry.coverage !== 'authoritative-complete-current-set'
  })
  return { affected, globalUnavailable, incomplete }
}
