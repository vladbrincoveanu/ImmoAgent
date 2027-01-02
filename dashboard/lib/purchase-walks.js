// Server only. Shared by Next and the report runner. Never lookup a publisher pin.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { gunzipSync } = require('node:zlib');
const neighbourhoods = require('../data/graetzl.json');

// Keep each entrance's row as text and parse it when asked for: 147,000 parsed
// rows held 135 MB of heap in every server process.
function readWalks(json) {
  const start = json.indexOf('"entrances":{') + '"entrances":{'.length;
  const { entrances, ...index } = JSON.parse(json.toString('utf8', 0, start) + '}}');
  const rows = new Map(json.toString('latin1', start, json.length - 2).split(/,(?=")/).map(row => {
    const colon = row.indexOf(':');
    return [row.slice(1, colon - 1), row.slice(colon + 1)];
  }));
  return { ...index, rows };
}

let index;
function atEntrance(key) {
  if (!key) return {};
  if (!index) {
    const file = join(process.cwd(), 'data/vienna-walks.json.gz');
    try {
      index = readWalks(gunzipSync(readFileSync(file)));
    } catch {
      console.error('Pedestrian route index unavailable. Walks are pending.');
      index = { rows: new Map() };
    }
  }
  const text = index.rows.get(key);
  if (!text) return {};
  const row = JSON.parse(text);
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
