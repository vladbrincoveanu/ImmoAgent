import type { NextRequest } from 'next/server';
import { alertPage } from '@/lib/alert-page';
import { deleteFreeAlert } from '@/lib/free-alert';
import { getDb } from '@/lib/mongodb';

export const dynamic = 'force-dynamic';

export function GET() {
  return alertPage(200, 'Wohnungsalarm beenden', `Du bekommst danach keine E-Mails zu diesem Suchauftrag mehr.
<br><span lang="en">You will stop receiving emails for this search.</span>`, 'Alarm beenden / <span lang="en">Stop alert</span>');
}

export async function POST(req: NextRequest) {
  let deleted: boolean;
  try {
    const db = getDb();
    if (!db) throw new Error('Missing database');
    deleted = await deleteFreeAlert(db, req.nextUrl.searchParams.get('token') ?? '');
  } catch {
    return alertPage(503, 'Bitte versuche es noch einmal', `Der Alarm ist noch aktiv.
<span lang="en">Your alert is still active. Please try again.</span>`);
  }
  // Replacing a search deletes the old one, so an older email's link no longer stops anything.
  if (!deleted) return alertPage(404, 'Dieser Link gilt nicht mehr', `Dieser Alarm ist schon beendet oder wurde ersetzt.
Bekommst du noch Treffer, nimm den Link in der neuesten E-Mail.
<br><span lang="en">This alert has already stopped or was replaced. If you still get matches, use the link in the latest email.</span>`);
  return alertPage(200, 'Alarm beendet', 'Wir schicken dir keine weiteren Treffer. <span lang="en">Your alert has stopped.</span>');
}
