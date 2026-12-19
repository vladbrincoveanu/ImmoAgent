import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { error, privateHeaders } from '@/lib/mcp/access';
import { accountOrigin, currentAccount } from '@/lib/user';
import { enabled, isId, receiptPath } from '@/lib/shortlist/config';
import { orders } from '@/lib/shortlist/orders';
import { sync } from '@/lib/shortlist/billing';

export async function GET(req: NextRequest) {
  if (!enabled()) return error(404,'Unavailable');
  const go = (path: string) => NextResponse.redirect(new URL(path,accountOrigin(req)),
    {status:303,headers:privateHeaders});
  try {
    const db = getDb();
    const id = req.nextUrl.searchParams.get('order');
    const account = db && await currentAccount(db,req.cookies);
    if (!account || !db || !isId(id)) return go('/shortlist?mine=1');
    const order = await orders(db).findOne({_id:id,owner:account._id});
    if (!order) return go('/shortlist?mine=1');
    const result = await sync(db,req,order,'return');
    return go(result.status === 'paid' ? receiptPath(id) : '/shortlist?payment='+id);
  } catch {
    return go('/shortlist?problem=retry');
  }
}
