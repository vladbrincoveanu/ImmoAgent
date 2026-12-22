import type { NextRequest } from 'next/server';
import { deleteFreeAlert } from '@/lib/free-alert';
import { privateHeaders } from '@/lib/mcp/access';
import { getDb } from '@/lib/mongodb';
import { brand } from '@/lib/site';

export const dynamic = 'force-dynamic';

const page = (status: number, title: string, body: string) => new Response(
  `<!doctype html><html lang="de-AT"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<meta name="robots" content="noindex"><title>${title} · ${brand}</title><style>
body{font:17px/1.5 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 20px;color-scheme:light dark}
button{font:inherit;padding:12px 20px;cursor:pointer}</style></head><body><main><h1>${title}</h1>${body}</main></body></html>`,
  { status, headers: { ...privateHeaders, 'Content-Type': 'text/html; charset=utf-8', 'Referrer-Policy': 'no-referrer' } });

// Mail scanners open links. Only the button deletes the alert.
export function GET() {
  return page(200, 'Wohnungsalarm beenden', `<p>Du bekommst danach keine E-Mails zu diesem Suchauftrag mehr.
<br><span lang="en">You will stop receiving emails for this search.</span></p>
<form method="post"><button>Alarm beenden / <span lang="en">Stop alert</span></button></form>`);
}

export async function POST(req: NextRequest) {
  try {
    const db = getDb();
    if (!db) throw new Error('Missing database');
    await deleteFreeAlert(db, req.nextUrl.searchParams.get('token') ?? '');
  } catch {
    return page(503, 'Bitte versuche es noch einmal', `<p>Der Alarm ist noch aktiv.
<span lang="en">Your alert is still active. Please try again.</span></p>`);
  }
  return page(200, 'Alarm beendet', '<p>Wir schicken dir keine weiteren Treffer. <span lang="en">Your alert has stopped.</span></p>');
}
