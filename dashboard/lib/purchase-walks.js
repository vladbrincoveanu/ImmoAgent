// Server only. Shared by Next and the report runner. Never lookup a publisher pin.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { gunzipSync } = require('node:zlib');
const neighbourhoods = require('../data/graetzl.json');

let index;
function atEntrance(key) {
  if (!key) return {};
  if (!index) {
    const file = join(process.cwd(), 'data/vienna-walks.json.gz');
    try {
      index = JSON.parse(gunzipSync(readFileSync(file)).toString('utf8'));
    } catch {
      console.error('Pedestrian route index unavailable. Walks are pending.');
      index = { entrances: {} };
    }
  }
  const row = index.entrances[key];
  if (!row) return {};
  const [id, green] = row;
  const routes = {};
  index.kinds.forEach((kind, i) => {
    routes[kind] = row[i + 2].map(([site, seconds, accessible = true]) => ({
      site, name: index.names[site], minutes: seconds / 60,
      stepFree: kind === 'kindergarten' || kind === 'playground' ? (accessible || null) : undefined,
    }));
  });
  return { id, name: neighbourhoods[id], routes, date: index.date, green: green < 0 ? null : green / 100 };
}

// Publishing an empty route index would invalidate every last good walk.
function requireWalks() {
  atEntrance("check");
  if (!index.kinds?.includes("metro") || !Object.keys(index.entrances).length) {
    throw new Error("Missing U-Bahn route index. Keeping the last prepared ranking.");
  }
}

module.exports = { atEntrance, requireWalks };
