// Batch input and output stay on local pipes. No address or Mongo connection crosses this boundary.
const { readFileSync } = require('node:fs');
const { purchaseScorer } = require('../lib/purchase-ranking');

const { market, preferences } = JSON.parse(readFileSync(0, 'utf8'));
const score = purchaseScorer(market, preferences);
for (const home of market) process.stdout.write(JSON.stringify(score(home)) + '\n');
