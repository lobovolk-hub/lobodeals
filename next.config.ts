import type { NextConfig } from "next";

const nextConfig: NextConfig = {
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