// Local mocked HTTP and persistence only; no network or write permissions.
await import('./campaign-monitor-deno.test.mjs')
await import('../gog-integrity.test.mjs')
await import('../commercial-integrity.test.mjs')
await import('../sales-lifecycle.test.mjs')
