import type { Db } from 'mongodb';
import { deadline } from './access';

export const assistants = ['chatgpt', 'claude', 'web', 'other'] as const;
type Counts = Partial<Record<'requests' | 'searches' | 'refused', number>>;
type UsageDay = { _id: string; mcp?: Partial<Record<typeof assistants[number], Counts>>; limited?: Record<string, number> };

const usageDays = (db: Db) => db.collection<UsageDay>('usage_days');

// Self-reported, so good enough for totals but never for access decisions.
export function assistant(headers: Headers): typeof assistants[number] {
  const agent = headers.get('user-agent') ?? '';
  if (/openai|chatgpt/i.test(agent)) return 'chatgpt';
  if (/claude|anthropic/i.test(agent)) return 'claude';
  return /^mozilla/i.test(agent) ? 'web' : 'other';
}

// Daily UTC totals only. A failed count must never fail the request it describes.
export async function countUsage(db: Db, field: `mcp.${typeof assistants[number]}.${keyof Counts}` | `limited.${string}`) {
  await usageDays(db).updateOne({ _id: new Date().toISOString().slice(0, 10) }, { $inc: { [field]: 1 } },
    { upsert: true, ...deadline(1500) }).catch(() => {});
}

export async function usageReport(db: Db, since: string) {
  const days = await usageDays(db).find({ _id: { $gte: since } }).toArray();
  const sum = (read: (day: UsageDay) => number | undefined) => days.reduce((total, day) => total + (read(day) ?? 0), 0);
  const actions = [...new Set(days.flatMap(day => Object.keys(day.limited ?? {})))].sort();
  return {
    mcp: assistants.map(name => ({
      name, requests: sum(d => d.mcp?.[name]?.requests), searches: sum(d => d.mcp?.[name]?.searches), refused: sum(d => d.mcp?.[name]?.refused),
    })),
    limited: actions.map(action => ({ action, blocked: sum(d => d.limited?.[action]) })),
  };
}
