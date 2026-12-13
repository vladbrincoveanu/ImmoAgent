import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { alertReservation } from '@/lib/mcp/alert-access';
import { error, privateHeaders } from '@/lib/mcp/access';

// Resolve the sender on demand. Only the public username leaves this route.
export async function GET(req: NextRequest) {
  const db = getDb();
  if (!db) return error(503, 'Database unavailable');
  if (!await alertReservation(db, req)) return error(402, 'Co-op alerts require ImmoScouter Pro.');
  const token = process.env.TELEGRAM_MAIN_BOT_TOKEN;
  if (token) {
    try {
      const result = await fetch('https://api.telegram.org/bot' + token + '/getMe', {
        cache: 'no-store', signal: AbortSignal.timeout(5000), redirect: 'error',
      });
      const data = result.ok && await result.json();
      const username = data?.result?.username;
      if (data?.ok && typeof username === 'string' && /^[a-z0-9_]{5,32}$/i.test(username)) {
        return NextResponse.redirect('https://t.me/' + username, { status: 303, headers: privateHeaders });
      }
    } catch { /* Never log an upstream URL containing the bot credential. */ }
  }
  return new NextResponse('Telegram is unavailable. Try again later or choose email.', {
    status: 503, headers: { ...privateHeaders, 'Content-Type': 'text/plain; charset=utf-8' },
  });
}
