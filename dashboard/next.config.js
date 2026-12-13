const { PHASE_PRODUCTION_BUILD } = require('next/constants');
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
  images: {
    remotePatterns: ALLOWED_IMAGE_HOSTS.map((hostname) => ({
      protocol: 'https',
      hostname,
    })),
  },
};

module.exports = (phase) => {
  if (phase === PHASE_PRODUCTION_BUILD) readAddressIndex();
  return nextConfig;
};
