import { z } from 'zod';
import { getDb, ObjectId } from '@/lib/mongodb';
import { error, privateHeaders, sameOrigin } from '@/lib/mcp/access';
import { limited } from '@/lib/mcp/demand';
import { acceptsBuyerMail, buyerMail } from '@/lib/buyer-mail';
import { declaration } from '@/lib/withdrawal';
import contact from '@/lib/contact.json';
import { proName } from '@/lib/site';
import { sendMail } from '@/lib/mailer';

const line = z.string().trim().min(1).regex(/^[^\r\n<>]+$/);
const schema = z.strictObject({ name: line.max(140), contract: line.max(254),
  email: z.string().trim().max(254).email(), confirm: z.literal(true) });

export async function POST(req: Request) {
  if (!sameOrigin(req)) return error(403, 'Invalid origin');
  const body = schema.safeParse(await req.json().catch(() => null));
  if (!body.success) return error(400, 'Bitte prüfe deine Angaben.');
  const db = getDb();
  if (!db || !acceptsBuyerMail()) return error(503, 'Bitte per E-Mail widerrufen.');
  if (await limited(db, req, 'withdraw', 12)) return error(429, 'Bitte per E-Mail widerrufen.');
  const { name, email, contract } = body.data;
  const now = new Date();
  const received = now.toLocaleString('de-AT', { timeZone: 'Europe/Vienna', timeZoneName: 'short' });
  const _id = new ObjectId();
  const text = ['Eingang am ' + received, declaration(name, contract, email), 'Referenz ' + _id].join('\n\n');
  const direct = process.env.SMTP_USER && process.env.SMTP_PASSWORD;
  const receipt = buyerMail(email, proName + ' · Eingangsbestätigung deines Widerrufs', text,
    direct ? new Date(+now + 60000) : now);
  const requests = db.collection('withdrawals');
  await requests.insertOne({ _id, received_at: now, name, email, contract, status: 'received', receipt,
    operator: buyerMail(contact.email, proName + ' · Widerruf prüfen', text) });
  if (direct && (await sendMail({ ...receipt, html: '<pre>' + text.replaceAll('&', '&amp;').replaceAll('<', '&lt;') + '</pre>' })).ok) {
    await requests.updateOne({ _id }, { $unset: { receipt: '' }, $set: { receipt_sent: new Date() } });
  }
  return Response.json({ received }, { status: 201, headers: privateHeaders });
}
