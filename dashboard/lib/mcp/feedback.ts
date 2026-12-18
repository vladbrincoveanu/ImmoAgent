import { brand } from '@/lib/site';
import type { Db } from 'mongodb';
import { z } from 'zod';
import { hash } from './access';
import { hourBucket, hourlyLimit } from './demand';

export const feedbackInput = z.strictObject({
  message: z.string().trim().min(1).max(1500).describe('The feedback the user asked to send. Omit credentials and private conversation.'),
  category: z.enum(['data', 'bug', 'feature', 'other']).default('other'),
  email: z.string().trim().max(254).email().optional().describe('Only include an email if the user requests a reply.'),
});

type Feedback = z.infer<typeof feedbackInput> & { _id: string; created_at: Date };
export const feedback = (db: Db) => db.collection<Feedback>('mcp_feedback');

export async function sendFeedback(db: Db, keyHash: string, input: z.infer<typeof feedbackInput>) {
  const fail = (text: string) => ({ isError: true, content: [{ type: 'text' as const, text }] });
  if (/immo_(?:mcp|owner)_|bearer\s+\S+/i.test(input.message + " " + (input.email ?? ""))) {
    return fail('Remove credentials from the message and try again.');
  }
  try {
    const created_at = new Date();
    const hour = hourBucket(created_at.getTime());
    // Keep retries within an hour from creating duplicate inbox entries.
    const _id = hash(JSON.stringify([keyHash, hour, input.category, input.message, input.email]));
    const inbox = feedback(db);
    if (!await inbox.findOne({ _id }, { projection: { _id: 1 } })) {
      if (await hourlyLimit(db, 'feedback', keyHash, 5, hour)) {
        return fail('Feedback limit reached. Try again next hour.');
      }
      await inbox.updateOne({ _id }, { $setOnInsert: { ...input, created_at } }, { upsert: true });
    }
    return { structuredContent: { received: true }, content: [{ type: 'text' as const, text: `${brand} received your feedback.` }] };
  } catch {
    return fail('Could not confirm delivery. Please try again later.');
  }
}
