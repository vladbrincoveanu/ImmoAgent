import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import type { Db } from 'mongodb';
import { freeMcpQueries, monthlyEuro, site } from '@/lib/site';
import { localHost } from '@/lib/operator';
import { deadline, nonce } from './access';
import { type BuyerQuery, report, unavailable } from './buyer-tools';
import { platformAddress } from './demand';
import { mcpMarket } from './market';
import { assistant, countUsage } from './usage';

const trials = (db: Db) => db.collection<{
  _id: string; key?: string; used?: number; pending?: { id: string; until: Date }[];
}>('mcp_trials');

// Both routes and the web form use the same one-time allowance, independent
// of the rotating hourly abuse limit. Never persist an address or search.
async function identity(db: Db, headers: Headers) {
  const ip = platformAddress({ headers }) || (localHost(headers.get('host') ?? '') ? '127.0.0.1' : '');
  if (!isIP(ip)) throw new Error('Missing client address');
  const secret = await trials(db).findOneAndUpdate({ _id: 'key' }, { $setOnInsert: { key: nonce() } },
    { upsert: true, returnDocument: 'after', ...deadline(3000) });
  if (!secret?.key) throw new Error('Missing trial key');
  const address = ip.includes(':') ? new URL('http://[' + ip + ']').hostname : ip;
  return createHmac('sha256', secret.key).update(address).digest('hex');
}

export async function remainingQueries(db: Db, headers: Headers) {
  const _id = await identity(db, headers);
  const trial = await trials(db).findOne({ _id }, deadline(3000));
  return Math.max(0, freeMcpQueries - (trial?.used ?? 0));
}

function balance(remaining: number) {
  return { limit: freeMcpQueries, remaining, upgrade_url: site + '/mcp#access',
    pro_url: site + '/api/mcp', monthly_eur: monthlyEuro };
}

export async function trialQuery(db: Db | null, headers: Headers, read: BuyerQuery) {
  if (!db) return unavailable();
  try {
    const _id = await identity(db, headers);
    // Reserve capacity before reading. Only completed queries count towards
    // payment. Reclaim abandoned slots if a server stops during a query.
    const id = nonce();
    const slot = { id, until: new Date(Date.now() + 60_000) };
    const counters = trials(db);
    const current = await counters.findOneAndUpdate({ _id }, [
      { $set: { used: { $ifNull: ['$used', 0] }, pending: { $filter: {
        input: { $ifNull: ['$pending', []] }, cond: { $gt: ['$$this.until', '$$NOW'] },
      } } } },
      { $set: { pending: { $cond: [
        { $lt: [{ $add: ['$used', { $size: '$pending' }] }, freeMcpQueries] },
        { $concatArrays: ['$pending', [slot]] }, '$pending',
      ] } } },
    ], { upsert: true, returnDocument: 'after', ...deadline(3000) });
    if (!current) return unavailable();
    if ((current.used ?? 0) >= freeMcpQueries) {
      await countUsage(db, `mcp.${assistant(headers)}.refused`);
      const trial = balance(0);
      return {
        isError: true, structuredContent: { error: 'payment_required', trial },
        content: [{ type: 'text' as const, text: 'This network has used all ' + freeMcpQueries +
          ' free buyer queries. Continue with Pro (€' + monthlyEuro + '/month) at ' + trial.upgrade_url +
          ' or connect to ' + trial.pro_url + ' with your existing Pro MCP key.' }],
      };
    }
    if (!current.pending?.some(slot => slot.id === id)) return {
      isError: true, structuredContent: { error: 'query_in_progress' },
      content: [{ type: 'text' as const, text: 'A buyer query is still running. Please retry when it finishes.' }],
    };
    const run = async () => {
      const data = await read(mcpMarket(db, false));
      const done = await counters.findOneAndUpdate({ _id, 'pending.id': id },
        { $pull: { pending: { id } }, $inc: { used: 1 } }, { returnDocument: 'after', ...deadline(3000) });
      if (!done?.used) throw new Error('Trial reservation expired');
      return { ...data, charge_eur: 0, trial: balance(freeMcpQueries - done.used) };
    };
    const result = await report(run());
    if (result.isError) await counters.updateOne({ _id }, { $pull: { pending: { id } } }, deadline(3000));
    else await countUsage(db, `mcp.${assistant(headers)}.searches`);
    return result;
  } catch {
    return unavailable();
  }
}
