import { unstable_cache } from 'next/cache'
import { cache } from 'react'

// A page inherits the shortest lifetime among the cached reads it makes.
const retrySoon = unstable_cache(async () => true, ['sales-source-retry'], { revalidate: 60 })

/**
 * One clock reading per rendered copy of a page. Pages are cached (see
 * SALES_REVALIDATE_SECONDS); a copy made while a source was failing lasts a
 * minute instead, so a short outage is not shown for half an hour.
 */
export const getSalesRenderTime = cache(async (sourceUnavailable: boolean): Promise<number> => {
  if (sourceUnavailable) await retrySoon()
  return Date.now()
})
