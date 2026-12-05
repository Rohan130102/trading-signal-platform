import { resolve } from 'node:path';
import type { NextConfig } from 'next';

const apiOrigin = process.env.API_ORIGIN ?? 'http://localhost:4000';

const config: NextConfig = {
  output: 'standalone',
  outputFileTracingRoot: resolve(import.meta.dirname, '../..'),
  turbopack: { root: resolve(import.meta.dirname, '../..') },
  transpilePackages: ['@signaldesk/domain', 'geist'],
  poweredByHeader: false,
  agentRules: false,
  reactStrictMode: true,
  // The browser only ever talks to this origin, which keeps the session cookie first-party.
  async rewrites() {
    return [{ source: '/api/v1/:path*', destination: `${apiOrigin}/api/v1/:path*` }];
  },
  async headers() {
    // Brand images and the manifest are always checked with the server before use, so a changed logo reaches
    // every browser on its next visit. Their URLs also carry a version (src/lib/brand.ts).
    const brand = [
      '/manifest.webmanifest',
      '/icon-192.png',
      '/icon-512.png',
      '/icon-maskable-512.png',
      '/apple-touch-icon.png',
      '/logo-mark.png',
      '/logo-full.png',
    ];
    return [
      ...brand.map((source) => ({
        source,
        headers: [{ key: 'Cache-Control', value: 'public, max-age=0, must-revalidate' }],
      })),
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' },
        ],
      },
    ];
  },
};

export default config;
