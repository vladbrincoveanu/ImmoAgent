// Shared by Next's build preflight and server-side listing reads.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { join } = require('node:path');
const { gunzipSync } = require('node:zlib');
const { sha256 } = require('../data/vienna-index.json');

function readAddressIndex() {
  const payload = gunzipSync(fs.readFileSync(join(process.cwd(), 'data/vienna-addresses.json.gz')));
  if (createHash('sha256').update(payload).digest('hex') !== sha256) {
    throw new Error('Vienna address index checksum mismatch. Rebuild with scripts/build_vienna_addresses.py');
  }
  return JSON.parse(payload.toString('utf8'));
}

module.exports = { readAddressIndex };
