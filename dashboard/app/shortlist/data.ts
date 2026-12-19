import type { Db } from 'mongodb';
import { cookies, headers } from 'next/headers';
import { hash } from '@/lib/mcp/access';
import { membership } from '@/lib/mcp/alert-access';
import { currentAccount, profileMarker, sessionCookie } from '@/lib/user';
import { active, coverage, previews, quote, type Preview } from '@/lib/shortlist/orders';
import { previewText } from '@/lib/shortlist/search';

// React can serialize the resolved values of component awaits in development.
// Only fetch the public preview and homes the signed-in viewer already owns.
export async function viewer(db:Db) {
  const host = (await headers()).get('host');
  const jar = await cookies();
  const account = await currentAccount(db,jar);
  const included = !!await membership(db,jar,account);
  return {host,owner:account?._id,marker:profileMarker(jar),session:hash(jar.get(sessionCookie)?.value ?? ''),included};
}
type Viewer = Awaited<ReturnType<typeof viewer>>;
function sharing(p:Preview, v:Viewer) {
  const until = p.grant?.owner === v.owner && p.grant?.session === v.session && p.grant.until > new Date()
    ? p.grant.until : undefined;
  return {connection:!!p.connection,until};
}
export async function previewPage(db:Db, ref:string, v:Viewer, review:boolean, open:boolean) {
  const p = await previews(db).findOne(active(ref));
  if (!p?.free) return null;
  const owned = v.owner && p.keys.length ? await coverage(db,v.owner,p) : null;
  const offer = v.owner && review && owned ? await quote(db,v.owner,p,v.included,owned.missing) : null;
  const {_id,info,query,checked,expires} = p;
  const missing = owned?.missing.length ?? p.keys.length;
  return {_id,info,query,checked,expires,...sharing(p,v), text:previewText(p),free:p.free,
    complete:owned?.complete,previous:p.keys.length-missing,missing,offer:offer?._id,
    unlocked:open && owned?.complete ? {checked:owned.checked,homes:owned.homes} : null};
}
