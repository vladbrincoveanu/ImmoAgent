// Shared by Next's build preflight and server-side listing reads.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { join } = require('node:path');
const { gunzipSync } = require('node:zlib');
const { sha256, districtCentres } = require('../data/vienna-index.json');

function readAddressIndex() {
  const payload = gunzipSync(fs.readFileSync(join(process.cwd(), 'data/vienna-addresses.json.gz')));
  if (createHash('sha256').update(payload).digest('hex') !== sha256) {
    throw new Error('Vienna address index checksum mismatch. Rebuild with scripts/build_vienna_addresses.py');
  }
  const geo = JSON.parse(fs.readFileSync(join(process.cwd(), 'public/vienna-districts.geojson'), 'utf8'));
  const boundaries = Object.fromEntries(geo.features
    .filter(f => f.geometry.type === 'Polygon')
    .map(f => [f.properties.bezirk, f.geometry.coordinates]));
  if (Object.keys(districtCentres).some(code => !boundaries[code]?.length)) {
    throw new Error('Incomplete Vienna district boundaries');
  }
  return { streets: JSON.parse(payload.toString('utf8')), boundaries };
}

module.exports = { readAddressIndex };
