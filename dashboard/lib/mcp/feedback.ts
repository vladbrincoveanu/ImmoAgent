import type { Db } from 'mongodb';
import { z } from 'zod';
import { deadline, hash } from './access';
import { hourBucket, reserveFeedback } from './demand';
import { countUsage } from './usage';

export const feedbackInput = z.strictObject({
  message: z.string().trim().min(1).max(1500).describe('The feedback the user asked to send. Omit credentials and private conversation.'),
  category: z.enum(['data', 'bug', 'feature', 'other']).default('other'),
  email: z.string().trim().max(254).email().optional().describe('Only include an email if the user requests a reply.'),
});

type Feedback = z.infer<typeof feedbackInput> & { _id: string; created_at: Date };
export const feedback = (db: Db) => db.collection<Feedback>('mcp_feedback');

export async function submitFeedback(db: Db, keyHash: string, input: z.infer<typeof feedbackInput>) {
  const credential = /immo_(?:mcp|owner|market)_|bearer\s+\S+/i;
  if (credential.test(input.message) || (input.email && credential.test(input.email))) {
    return { status: 400, error: 'Remove credentials from the message and try again.' } as const;
  }
  try {
    const created_at = new Date();
    const hour = hourBucket(created_at.getTime());
    // Keep retries within an hour from creating duplicate inbox entries.
    const _id = hash(JSON.stringify([keyHash, hour, input.category, input.message, input.email]));
    const inbox = feedback(db);
    const timeout = deadline(5000);
    if (!await inbox.findOne({ _id }, { projection: { _id: 1 }, ...timeout })) {
      if (!await reserveFeedback(db, keyHash, hour, _id, timeout)) {
        await countUsage(db, 'limited.feedback');
        return { status: 429, retryAt: (hour + 1) * 3600000, error: 'Feedback limit reached. Try again next hour.' } as const;
      }
      await inbox.updateOne({ _id }, { $setOnInsert: { ...input, created_at } }, { upsert: true, ...timeout });
    }
    return { status: 200, receipt: { received: true } } as const;
  } catch {
    return { status: 503, error: 'Could not confirm delivery. Please try again later.' } as const;
  }
}
