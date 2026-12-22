import { randomBytes } from 'node:crypto';
import type { Db, Document, ObjectId } from 'mongodb';

const day = 86400000;
const collection = (db: Db) => db.collection('alert_subscriptions');

// Pro sells Telegram, broader feeds and more searches. One co-op search by email is free.
export const freeKinds = ['mygewo', 'coop_private'];

/** Save an unconfirmed free alert. False means this address has enough unopened
 * confirmations today. Never tell the caller, who may not own the address. */
export async function createFreeAlert(db: Db, doc: Document & { _id: ObjectId; email: string }) {
  const alerts = collection(db);
  await alerts.deleteMany({ free: true, confirmed: false, created_at: { $lt: new Date(Date.now() - 7 * day) } });
  const waiting = await alerts.countDocuments({
    free: true, email: doc.email, confirmed: false, created_at: { $gt: new Date(Date.now() - day) },
  }, { limit: 3 });
  if (waiting >= 3) return false;
  await alerts.insertOne({ ...doc, free: true, telegram_chat_id: null, unsubscribe_token: randomBytes(24).toString('hex') });
  return true;
}

/** Only the inbox owner can replace the current free search, by confirming a new one. */
export async function confirmFreeAlert(db: Db, alert: Document, token: string) {
  const confirmed = await collection(db).findOneAndUpdate(
    { _id: alert._id, free: true, confirm_token: token, confirmed: false },
    { $unset: { confirm_token: '' }, $set: { confirmed: true, confirmed_at: new Date() } },
  );
  if (confirmed) await collection(db).deleteMany({ free: true, email: confirmed.email, _id: { $ne: confirmed._id } });
  return !!confirmed;
}

export async function deleteFreeAlert(db: Db, token: string) {
  if (!/^[a-f0-9]{48}$/.test(token)) return false;
  return (await collection(db).deleteOne({ free: true, unsubscribe_token: token })).deletedCount > 0;
}
