import { brand } from '@/lib/site';
import nodemailer from 'nodemailer';

export const SMTP_TIMEOUT_MS = 5_000;

let _transporter: ReturnType<typeof nodemailer.createTransport> | null = null;

function getTransporter() {
  if (_transporter) return _transporter;
  const host = process.env.SMTP_HOST ?? 'smtp.gmail.com';
  const port = Number(process.env.SMTP_PORT ?? 587);
  const user = process.env.SMTP_USER ?? '';
  const pass = process.env.SMTP_PASSWORD ?? '';
  if (!user || !pass) return null;
  _transporter = nodemailer.createTransport({
    host,
    port,
    secure: port === 465,
    requireTLS: port !== 465,
    auth: { user, pass },
    connectionTimeout: SMTP_TIMEOUT_MS,
    greetingTimeout: SMTP_TIMEOUT_MS,
    socketTimeout: SMTP_TIMEOUT_MS,
  });
  return _transporter;
}

export async function sendMail(opts: {
  to: string;
  subject: string;
  html: string;
  text?: string;
}): Promise<{ ok: boolean; error?: string }> {
  const t = getTransporter();
  if (!t) return { ok: false, error: 'SMTP not configured (set SMTP_USER + SMTP_PASSWORD)' };
  try {
    const from = process.env.SMTP_FROM?.trim() || { name: brand, address: process.env.SMTP_USER! };
    await t.sendMail({ from, to: opts.to, subject: opts.subject, html: opts.html, text: opts.text });
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err) };
  }
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (char) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  }[char] ?? char));
}

export function alertTestEmail(keywords: string[]): string {
  const label = keywords.length
    ? keywords.map(escapeHtml).join(', ')
    : '(alle Treffer)';

  return `
    <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#16243a">
      <h2 style="font-size:20px;margin-bottom:8px">${brand} Alert-Test</h2>
      <p style="color:#5b6b80;font-size:14px">
        Diese Test-E-Mail bestätigt, dass neue passende Anzeigen
        an diese Adresse gesendet werden.
      </p>
      <p style="font-size:13px;color:#5b6b80"><b>Suchbegriffe:</b> ${label}</p>
    </div>
  `;
}

export function confirmationEmail(email: string, params: Record<string, string>, confirmUrl: string): string {
  const filterLines = Object.entries(params)
    .filter(([, v]) => v)
    .map(([k, v]) => (
      `<li style="margin:4px 0"><b>${escapeHtml(k)}:</b> ${escapeHtml(v)}</li>`
    ))
    .join('');

  return `
    <div style="font-family:sans-serif;max-width:520px;margin:0 auto;color:#16243a">
      <h2 style="font-size:20px;margin-bottom:8px">Confirm your ${brand} alert</h2>
      <p style="color:#5b6b80;font-size:14px;margin-bottom:16px">
        You signed up for <b>${escapeHtml(email)}</b> to receive listing alerts.
        Click below to confirm and activate your alert.
      </p>
      ${filterLines ? `<ul style="font-size:13px;color:#5b6b80;padding-left:16px;margin-bottom:20px">${filterLines}</ul>` : ''}
      <a href="${escapeHtml(confirmUrl)}"
        style="display:inline-block;background:#2456e6;color:#fff;padding:12px 28px;border-radius:8px;text-decoration:none;font-weight:600;font-size:14px">
        Confirm alert
      </a>
      <p style="font-size:11px;color:#93a1b3;margin-top:24px">
        If you didn't request this, ignore this email.
      </p>
    </div>
  `;
}
