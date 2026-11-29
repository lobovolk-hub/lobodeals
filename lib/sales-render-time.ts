import { connection } from 'next/server'
import { cache } from 'react'

// One clock reading for the request, outside the revalidated Sales data.
export const getSalesRenderTime = cache(async () => {
  await connection()
  return Date.now()
})
