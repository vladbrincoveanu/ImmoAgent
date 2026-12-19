import type { Metadata } from 'next';
import { previewPage, viewer } from './data';
import { notFound } from 'next/navigation';
import { getDb } from '@/lib/mongodb';
import { billingReady } from '@/lib/shortlist/billing';
import { enabled, isId, previewPath } from '@/lib/shortlist/config';
import { delivered, orders, previews, saved } from '@/lib/shortlist/orders';
import { criteria, date, money, PRICE } from '@/lib/shortlist/search';
import { Action, HomeCards, Login, Payment, Purchased, ReceiptLink, SearchForm } from './components';
import { CopyButton } from './CopyButton';
import './shortlist.css';

export const dynamic = 'force-dynamic';
export const metadata: Metadata = { title:'Vienna co-op shortlist', robots:{index:false,follow:false}, referrer:'same-origin' };
const problems: Record<string,string> = {
  expired:'This preview or review expired. Check your limits again. Purchased results stay in My shortlists.',
  limits:'Check the district, room count and budgets. Enter amounts to the nearest cent.',
  changed:'The homes or terms changed during verification. Checkout was stopped. Check again to review fresh results.',
  pending:'You already have an open checkout. Finish or cancel it in My shortlists.',
  deletion:'Your account is still active. Finish or cancel the open checkout before deleting your account.',
  busy:'The preview limit has been reached. Try again later.',
  retry:'We couldn’t confirm the update. Check My shortlists before you try again.',
  billing:'Stripe test checkout is unavailable. You can still preview and save.',
  search:'Search is temporarily unavailable. No payment was started.',
  session:'Your session changed. Sign in again to continue.',
};

type Params = Record<string,string|undefined>;
async function Screen({q}: {q:Params}) {
  const db = getDb();
  if (!db) return <p role="alert">Shortlists are temporarily unavailable.</p>;
  const v = await viewer(db);
  const { host, owner, marker, session, included } = v;
  const summary = {projection:{_id:1,info:1,checked:1,status:1,cents:1}};
  const expired = <><p role="alert">{problems.expired}</p><SearchForm/></>;
  if (q.mine || q.payment || q.order) {
    if (!owner) return <Login host={host}/>;
    const id = q.order || q.payment;
    if (id) {
      if (!isId(id)) return expired;
      const order = await orders(db).findOne({_id:id,owner,status:delivered},
        {projection:{checkout:0,intent:0,owner:0}});
      const pending = !order && await orders(db).findOne({_id:id,owner,status:'pending'},summary);
      if (pending) return <Payment order={pending} marker={marker}/>;
      if (!order || order.status === 'expired') return <p>This checkout is unavailable. <a href="/shortlist?mine=1">My shortlists</a></p>;
      const p = await previewPage(db,order.ref,v,false,false);
      return <Purchased order={order} checked={order.checked} homes={order.homes} marker={marker} preview={p}/>;
    }
    const [library,pending,searches,grants] = await Promise.all([
      orders(db).find({owner,status:delivered},summary).sort({created:-1}).toArray(),
      orders(db).findOne({owner,status:'pending'},summary),
      saved(db).find({owner}).toArray(),
      previews(db).find({'grant.owner':owner,'grant.session':session,'grant.until':{$gt:new Date()},expires:{$gt:new Date()}},{projection:{'grant.until':1,'info.criteria':1}}).toArray(),
    ]);
    return <div className="sl-library">
      <h1>My shortlists<span>.</span></h1>
      {q.cancelled && <p role="status">Checkout closed. No payment was made.</p>}
      {pending && <Payment order={pending} marker={marker}/>}
      {grants.map(p => <div key={p._id} className="sl-row">
        <p>Sharing {p.info.criteria} until {date(p.grant!.until)}</p>
        <Action action="revoke" marker={marker} preview={p._id}>Stop sharing</Action>
      </div>)}
      <h2>Unlocked homes</h2>
      {!library.length && <p>Your comparisons will appear here after checkout.</p>}
      {library.map(order => <ReceiptLink key={order._id} order={order}/>)}
      <h2>Saved searches</h2>
      {!searches.length && <p>Save a free preview to run the same search again.</p>}
      {searches.map(s => <div key={s._id} className="sl-row">
        <p>{criteria(s.query)}</p><div className="sl-actions">
          <Action action="run" id={s._id} marker={marker}>Run again</Action>
          <Action action="remove" id={s._id} marker={marker}>Remove</Action>
        </div>
      </div>)}
    </div>;
  }
  if (!q.preview) return <div className="sl-split">
    <div>
      <p className="sl-label">Vienna · Co-op flats</p>
      <h1>What fits your budget<span>?</span></h1>
      <p className="sl-lead">Open the three lowest-rent matches for free, with costs and direct provider links. No sign-in needed.</p>
      <ol className="sl-guide">
        <li><b>01</b><div><strong>Preview for free</strong><p>We check provider pages for rent, contributions and reservations. Ads without a verifiable source don’t count.</p></div></li>
        <li><b>02</b><div><strong>More than three matches?</strong><p>See all remaining homes for {money(PRICE)} once. Reopen the comparison for free. Included with active <a href="/mcp">Pro</a>.</p></div></li>
        <li><b>03</b><div><strong>Use your own AI</strong><p>Copy a preview or a comparison into any chat. If you started in Claude, choose when to share the result.</p></div></li>
      </ol>
    </div>
    <SearchForm district={q.district}/>
  </div>;
  const requestReview = !!owner && q.step === 'review' && !q.problem;
  const p = isId(q.preview) && await previewPage(db,q.preview,v,requestReview && (included || billingReady(host)),!!q.open);
  if (!p) return expired;
  const {info,free,missing,offer} = p;
  const path = previewPath(p._id);
  if (p.unlocked) return <Purchased {...p.unlocked} marker={marker} preview={p}/>;
  const review = requestReview && missing > 0;
  const intro = free.length < info.confirmed_matches ? 'The three lowest-rent homes are free to view.' :
    free.length === 1 ? 'This home is free to view.' : 'All '+free.length+' homes are free to view.';
  const login = !owner && (q.step === 'save' || (q.step === 'review' && missing > 0));
  return <>
    <div className="sl-split sl-results">
      <div>
        <p className="sl-label">Free preview</p>
        <h1>{info.confirmed_matches || 'No'} {info.confirmed_matches === 1 ? 'distinct home' : 'distinct homes'}<span>.</span></h1>
        <p className="sl-lead">{info.criteria}</p>
        <p className="sl-note">{info.ads_within_caps} {info.ads_within_caps === 1 ? 'ad' : 'ads'} within both listed limits · {info.duplicate_ads} duplicate {info.duplicate_ads === 1 ? 'ad' : 'ads'} removed</p>
      </div>
      <div>
        {!!free.length && <p><strong>{intro}</strong> Open the listings directly or copy them into your chat.</p>}
        {q.saved && <p role="status">Search saved. <a href="/shortlist?mine=1">My shortlists</a></p>}
        <div className="sl-actions">
          <CopyButton text={p.text}/>
          {owner ? <Action marker={marker} preview={p._id} action="save">Save search</Action>
            : <a className="sl-button" href={path+'&step=save#options'}>Save search</a>}
        </div>
        {!!free.length && <details className="sl-adjust"><summary>Edit limits</summary><SearchForm query={p.query}/></details>}
      </div>
    </div>
    {!!free.length && <HomeCards homes={free}/>}
    <p className="sl-note">Checked {date(p.checked)}. Preview expires at {date(p.expires)}.</p>
    {info.warning && <div className="sl-alert"><strong>Before you budget</strong><p>{info.warning}</p></div>}
    <div id="options">
      {login ? <Login host={host} preview={p._id}/> : p.complete ? <div className="sl-panel">
        <h2>Already unlocked</h2><p>Reopen your full comparison for free.</p>
        <a className="sl-button primary" href={path+'&open=1'}>Open my shortlist</a>
      </div> : missing > 0 && !q.problem && <div className="sl-panel">
        <h2>{missing} more {missing === 1 ? 'home' : 'homes'} · {included ? 'Included with Pro' : money(PRICE)+' once'}</h2>
        <p>Get the remaining provider links and costs in one saved comparison.
          {p.previous ? ' You already unlocked '+p.previous+' other '+(p.previous === 1 ? 'home' : 'homes')+'.' : ''}
          {!included && ' No subscription. Included with active Pro.'}</p>
        {review ? <>
          <p className="sl-note">We’ll recheck the homes before you continue. This offer lasts up to 10 minutes.</p>
          {offer ? <Action marker={marker} action="approve" id={offer} preview={p._id} primary>
            {included ? 'Unlock with Pro' : 'Continue to Stripe · '+money(PRICE)}
          </Action> : <p>{problems.billing}</p>}
          <a href={path}>Back to preview</a>
        </> : <a className="sl-button primary" href={path+'&step=review#options'}>{included ? 'Review included shortlist' : 'Review one-time purchase'}</a>}
      </div>}
      {!free.length && <SearchForm query={p.query}/>}
    </div>
  </>;
}

export default async function Shortlist({searchParams}: {searchParams:Promise<Params>}) {
  if (!enabled()) notFound();
  const q = await searchParams;
  return <main className="wrap shortlist" id="top" tabIndex={-1}>
    <nav aria-label="Shortlist"><span>Stripe test mode · No real charges</span>
      <a href="/shortlist">New preview</a><a href="/shortlist?mine=1">My shortlists</a></nav>
    {q.problem && Object.hasOwn(problems,q.problem) && <p role="alert" className="sl-alert">{problems[q.problem]}</p>}
    <Screen q={q}/>
  </main>;
}
