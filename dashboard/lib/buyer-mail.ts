import { nonce } from './mcp/access';

// Mail lives with its owner. Removing the saved search also removes unclaimed mail.
export function buyerMail(to: string, subject: string, text: string, due = new Date()) {
  return { id: nonce(), to, subject, text, due, status: 'pending', attempts: 0 };
}

export function acceptsBuyerMail() {
  return process.env.VERCEL_ENV === 'production' || process.env.BUYER_MAIL_LOCAL === '1';
}
