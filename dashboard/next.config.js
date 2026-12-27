const { PHASE_PRODUCTION_BUILD } = require('next/constants');
const { writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { readAddressIndex } = require('./lib/vienna-index');

const ALLOWED_IMAGE_HOSTS = [
  'img.derstandard.at',
  'static.derstandard.at',
  'cache.derstandard.at',
  'images.willhaben.at',
  'cache.willhaben.at',
  'cdn.willhaben.at',
  'pictures.immokurier.at',
  'cdn.immokurier.at',
];

/** @type {import('next').NextConfig} */
const nextConfig = {
  // One worker per core takes about 1.5 GB more memory and is no faster. CI and Vercel keep their defaults.
  ...(!process.env.CI && !process.env.VERCEL && { experimental: { cpus: 4 } }),
  // Older posts may still request the original card URLs.
  async rewrites() {
    return ['de', 'en'].map(lang => ({
      source: `/coop-${lang}.png`, destination: `/immo-wien-${lang}.png`,
    }));
  },
  async redirects() {
    // Keep existing webhook, MCP and account URLs working on the old host.
    // Match each base path explicitly so Vercel never interpolates an empty segment.
    return ['/', '/de', '/de/:path+', '/dashboard', '/dashboard/:path+', '/coop', '/coop/:path+', '/mcp'].map(source => ({
      source,
      has: [{ type: 'host', value: 'immo-agent-vienna\\.vercel\\.app' }],
      destination: 'https://immo-wien.xyz' + source,
      permanent: true,
    }));
  },
  images: {
    remotePatterns: ALLOWED_IMAGE_HOSTS.map((hostname) => ({
      protocol: 'https',
      hostname,
    })),
  },
};

module.exports = (phase) => {
  if (phase === PHASE_PRODUCTION_BUILD) {
    readAddressIndex();
    // IndexNow verifies ownership by fetching /<key>.txt. Only the production
    // build has this value. Never put it in client JS or source control.
    const key = process.env.INDEXNOW_KEY;
    if (key && /^indexnow-[a-f0-9]{32}$/.test(key)) {
      writeFileSync(join(__dirname, 'public', key + '.txt'), key);
    }
  }
  return nextConfig;
};
