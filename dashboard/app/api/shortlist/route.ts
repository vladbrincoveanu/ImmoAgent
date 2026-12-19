import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { error, hash, nonce, privateHeaders } from '@/lib/mcp/access';
import { limited } from '@/lib/mcp/demand';
import { membership } from '@/lib/mcp/alert-access';
import { accountOrigin, accountRequest, cookieOptions, currentAccount, profileMarker, signIn } from '@/lib/user';
import { billingReady, sync } from '@/lib/shortlist/billing';
import { enabled, isId, isSavedId, localTest, previewPath, receiptPath } from '@/lib/shortlist/config';
import { active, delivered, makePreview, orders, previews, reserve, save, saved, share, type Order } from '@/lib/shortlist/orders';
import { querySchema } from '@/lib/shortlist/search';

export async function POST(req: NextRequest) {
  if (!enabled()) return error(404,'Unavailable');
  if (!accountRequest(req)) return error(403,'Invalid origin');
  const db = getDb();
  if (!db) return error(503,'Unavailable');
  const data = await req.formData().catch(() => null);
  if (!data) return error(400,'Invalid form');
  const action = data.get('action');
  const ref = data.get('preview');
  const id = data.get('id');
  const host = req.headers.get('host');
  const mine = '/shortlist?mine=1';
  const go = (path: string) => NextResponse.redirect(new URL(path,accountOrigin(req)),{status:303,headers:privateHeaders});
  const issue = (name: string) => go('/shortlist?problem=' + name);
  const payment = async (order: Order, mode: 'start'|'cancel') => {
    const state = await sync(db,req,order,mode);
    if (state.status === 'expired') return go(mine+'&cancelled=1');
    if (state.status !== 'pending') return go(receiptPath(order._id));
    return go(mode === 'start' && 'url' in state && state.url ? state.url : '/shortlist?payment='+order._id);
  };
  try {
    if (action === 'search') {
      const field = (name: string) => {
        const value = data.get(name);
        return typeof value === 'string' && /^\d+(\.\d{1,2})?$/.test(value) ? Number(value) : NaN;
      };
      const q = querySchema.safeParse({district:data.get('district'), min_rooms:field('min_rooms'),
        max_monthly_rent_eur:field('max_monthly_rent_eur'), max_upfront_eur:field('max_upfront_eur'),
        budget_scope:data.get('budget_scope')});
      if (!q.success) return issue('limits');
      if (await limited(db,req,'shortlist',40)) return issue('busy');
      return go(previewPath((await makePreview(db,q.data))._id));
    }
    const account = await currentAccount(db,req.cookies);
    if (action === 'local' && localTest(host) && !account) {
      // Only a random browser profile in the isolated local database. No caller-supplied identity.
      const res = go(isId(ref) ? previewPath(ref) : mine);
      const cookie = 'immo_shortlist_device';
      const existing = req.cookies.get(cookie)?.value;
      const device = isId(existing) ? existing : nonce();
      res.cookies.set(cookie,device,cookieOptions(req,30*86400));
      await signIn(db,req,res,{sub:'local-shortlist-'+hash(device),email:'tester@example.invalid',name:'Local tester'});
      return res;
    }
    if (!account || data.get('form') !== profileMarker(req.cookies)) return issue('session');
    const owner = account._id;
    if (isId(id) && (action === 'resume' || action === 'cancel')) {
      const order = await orders(db).findOne({_id:id,owner});
      return order ? await payment(order,action === 'cancel' ? 'cancel' : 'start') : issue('expired');
    }
    if (action === 'feedback' && isId(id)) {
      const outcome = data.get('outcome');
      if (outcome !== 'useful' && outcome !== 'miss') return error(400,'Invalid feedback');
      await orders(db).updateOne({_id:id,owner,status:delivered},{$set:{outcome}});
      return go(receiptPath(id));
    }
    if (isSavedId(id) && action === 'remove') {
      await saved(db).deleteOne({_id:id,owner});
      return go(mine);
    }
    if (isSavedId(id) && action === 'run') {
      const row = await saved(db).findOne({_id:id,owner});
      if (!row) return issue('expired');
      if (await limited(db,req,'shortlist',40)) return issue('busy');
      return go(previewPath((await makePreview(db,row.query))._id));
    }
    const p = isId(ref) && await previews(db).findOne(active(ref));
    if (!p) return issue('expired');
    const path = previewPath(p._id);
    if (action === 'save') return await save(db,req,owner,p) ? go(path+'&saved=1') : issue('session');
    if (action === 'approve' && isId(id)) {
      const included = !!await membership(db,req.cookies,account);
      if (!included && !billingReady(host)) return issue('billing');
      const result = await reserve(db,req,owner,p,id,included);
      if (result === 'owned') return go(path+'&open=1');
      if (typeof result === 'string') return go(path+'&problem='+result);
      return await payment(result,'start');
    }
    if (action === 'share' || action === 'revoke') {
      if (action === 'share') {
        if (!await share(db,req,owner,p)) return issue('expired');
      } else {
        await previews(db).updateOne({_id:p._id,'grant.owner':owner},{$unset:{grant:''}});
      }
      return go(path+'&open=1');
    }
    return error(400,'Invalid action');
  } catch {
    // Stripe failures can include credentials or hosted payment URLs.
    return issue(action === 'search' || action === 'run' ? 'search' : 'retry');
  }
}
