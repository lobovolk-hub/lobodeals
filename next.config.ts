import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // A cached page older than this is rebuilt before it is served, never shown stale.
  expireTime: 3600,
  // The two languages have separate root layouts, so unmatched URLs need their own document.
  experimental: { globalNotFound: true },
  async redirects() {
    return [
      {
        source: '/deals',
        destination: '/sales',
        statusCode: 301,
      },
      {
        source: '/services/playstation-store',
        destination: '/playstation',
        statusCode: 301,
      },
      {
        source: '/services/nintendo-eshop',
        destination: '/nintendo',
        statusCode: 301,
      },
      {
        source: '/services/microsoft-store',
        destination: '/xbox',
        statusCode: 301,
      },
      // Stores retired on 17 Dec 2026: their profiles now point to the PC hub.
      ...['ea-app', 'battle-net', 'rockstar-store'].flatMap((slug) => [
        { source: `/services/${slug}`, destination: '/pc', statusCode: 301 as const },
        { source: `/es/services/${slug}`, destination: '/es/pc', statusCode: 301 as const },
      ]),
    ]
  },
};

export default nextConfig;