import { withdrawalNotice } from '@/lib/withdrawal';
import { createCipheriv, createHmac, randomBytes } from 'node:crypto';
import type { Db } from 'mongodb';
import { z } from 'zod';
import { sendMail } from '@/lib/mailer';
import { brand, proName, site } from '@/lib/site';
import { hash, nonce, seats } from './access';

function directMail() {
  return !!process.env.SMTP_USER?.trim() && !!process.env.SMTP_PASSWORD?.trim();
}

function workerKey() {
  const hex = process.env.MCP_MAIL_QUEUE_KEY?.trim();
  return process.env.VERCEL_ENV === 'production' && hex && /^[a-f0-9]{64}$/i.test(hex)
    ? Buffer.from(hex, 'hex') : null;
}

export function deliveryReady() {
  return (directMail() || !!workerKey())
    && (process.env.MCP_DELIVERY_SECRET?.trim().length ?? 0) >= 32;
}

// Each reservation is random, including on seat reuse. The server-only secret
// lets a webhook retry and the one-time browser claim return the same key.
// Replacement keys are independent random values and never use this path.
export function initialKey(reservation: string) {
  const secret = process.env.MCP_DELIVERY_SECRET?.trim();
  if (!secret || secret.length < 32) throw new Error('Key delivery is not configured');
  return 'immo_mcp_' + createHmac('sha256', secret).update('immoscouter/mcp/v1/' + reservation).digest('base64url');
}

const recipient = z.string().trim().max(254).email();

export async function deliverInitialKey(db: Db, reservation: string, subscription: string, email?: string | null) {
  const collection = seats(db);
  const key = initialKey(reservation);
  const now = new Date();
  const lease = nonce();
  // Stripe can deliver multiple event types concurrently for a single payment.
  const active = { reservation, subscription, state: 'active' as const,
    paid_until: { $gt: now }, key_hash: hash(key) };
  const seat = await collection.updateOne({
    ...active, $or: [{ 'key_mail.status': 'pending' },
      { 'key_mail.status': 'sending', 'key_mail.until': { $lte: now } }],
  }, { $set: { key_mail: { status: 'sending', lease, until: new Date(now.getTime() + 60_000) } } });
  if (!seat.matchedCount) return;
  const claim = { reservation, subscription, key_hash: active.key_hash, 'key_mail.lease': lease };
  try {
    const to = recipient.parse(email);
    const message = {
      to, subject: `Your ${proName} MCP key`,
      text: [
        `Payment confirmed. Connect to ${brand} via Streamable HTTP.`,
        'Server URL\n' + site + '/api/mcp',
        'Bearer token\n' + key,
        'Save the token in your client’s secret settings. Keep it out of chat prompts.',
        'For alerts and billing, save your separate management key in the checkout browser within 24 hours.\n' + site + '/mcp/account',
        withdrawalNotice(),
      ].join('\n\n'),
      html: `<h2>Your MCP key is ready</h2>
        <p>Payment confirmed. Add ${brand} to your assistant using Streamable HTTP.</p>
        <p>Server URL<br><code>${site}/api/mcp</code></p>
        <p>Bearer token<br><code style="overflow-wrap:anywhere">${key}</code></p>
        <p>For a custom header, use <code>Authorization</code> with <code>Bearer</code>, one space and your token.</p>
        <p>Keep this key private. Save it in your client’s secret settings, never in a chat prompt.</p>
        <p>For alerts and billing, <a href="${site}/mcp/account">save your separate management key</a>
        in the checkout browser within 24 hours.</p>
        <pre style="white-space:pre-wrap">${withdrawalNotice().replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</pre>`,
    };
    const transportKey = workerKey();
    if (!directMail() && transportKey) {
      // Only the mail worker needs Gmail credentials. Bind the envelope to
      // this reservation and credential so it cannot be moved to another seat.
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', transportKey, iv);
      cipher.setAAD(Buffer.from('immoscouter/mcp-mail/v1/' + reservation + '/' + active.key_hash));
      const payload = Buffer.concat([iv, cipher.update(JSON.stringify(message)), cipher.final(),
        cipher.getAuthTag()]).toString('base64');
      await collection.updateOne(claim, { $set: { notice_in_contract: true, key_mail: { status: 'queued', due: now, attempts: 0, payload } } });
      return;
    }
    const result = await sendMail(message);
    if (!result.ok) throw new Error('Key email failed');
  } catch {
    await collection.updateOne(claim, { $set: { key_mail: { status: 'pending' } } });
    // The webhook responds 503 so Stripe retries. Never log the SMTP response.
    throw new Error('Key email failed');
  }
  await collection.updateOne(claim, { $set: { notice_in_contract: true, key_mail: { status: 'sent', sent_at: new Date() } } });
}
