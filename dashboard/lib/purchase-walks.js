// Server only. Shared by Next and the report runner. Never lookup a publisher pin.
const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { gunzipSync } = require('node:zlib');
const neighbourhoods = require('../data/graetzl.json');

// The file holds 147,000 entrances, and a page needs a few hundred at most. Parsing them all took 0.4 seconds and 135 MB
// on each new server. Keep them as bytes, and parse only the rows that are asked for.
function readWalks(json) {
  const start = json.indexOf('"entrances":{') + '"entrances":{'.length;
  const { entrances, ...index } = JSON.parse(json.toString('utf8', 0, start) + '}}');
  return { ...index, rows: json.subarray(start, json.lastIndexOf(']') + 1) };
}

// scripts/build_purchase_walks.py sorts the entrances, and all keys have the same length.
function findRow(rows, key) {
  let low = 0, high = rows.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    let start = rows.indexOf('"', middle);
    // This quote can end a key. The next one starts the row after it.
    if (rows[start + 1] === 58) start = rows.indexOf('"', start + 1);
    if (start < 0 || start >= high) { high = middle; continue; }
    const colon = rows.indexOf(':', start);
    const found = rows.toString('latin1', start + 1, colon - 1);
    if (found === key) {
      const next = rows.indexOf('"', colon);
      return JSON.parse(rows.toString('latin1', colon + 1, next < 0 ? rows.length : next - 1));
    }
    if (found < key) low = colon;
    else high = middle;
  }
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
      index = { rows: Buffer.alloc(0) };
    }
  }
  const row = findRow(index.rows, key);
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
  if (!index.kinds?.includes("metro") || !index.rows.length) {
    throw new Error("Missing U-Bahn route index. Keeping the last prepared ranking.");
  }
}

module.exports = { atEntrance, requireWalks };
