import type { ReactNode } from 'react';
import { MAX_CONTRIBUTION_EUR } from '@/lib/coop-limits';
import { districts } from '@/lib/district-names';
import { localTest, previewPath, receiptPath } from '@/lib/shortlist/config';
import { loginAvailable } from '@/lib/operator';
import { comparison, date, money, PRICE, type Home, type Query } from '@/lib/shortlist/search';
import type { Order } from '@/lib/shortlist/orders';
import { CopyButton } from './CopyButton';

export function Action({action,marker,id,preview,children,primary}: {
  action:string; marker?:string; id?:string; preview?:string; children:ReactNode; primary?:boolean;
}) {
  return <form action="/api/shortlist" method="post">
    <input type="hidden" name="action" value={action}/>
    {marker && <input type="hidden" name="form" value={marker}/>}
    {preview && <input type="hidden" name="preview" value={preview}/>}
    {id && <input type="hidden" name="id" value={id}/>}
    <button className={'sl-button'+(primary ? ' primary' : '')}>{children}</button>
  </form>;
}

export function Login({host,preview}: {host:string|null; preview?:string}) {
  return <div className="sl-panel">
    <h2>Keep it in your account</h2>
    <p>Sign in to save searches and reopen your shortlists. Your free listings stay available without an account.</p>
    {localTest(host) ? <Action action="local" preview={preview} primary>Continue with test profile</Action>
      : loginAvailable(host) ? <form action={'/api/auth/google'+(preview ? '?shortlist='+preview : '')} method="post">
        <button className="sl-button primary">Continue with Google</button>
        <p>Google shares your account ID, verified email and name. <a href="/legal#privacy">Privacy notice</a></p>
      </form> : <p>Sign-in is currently unavailable.</p>}
    {preview && <a href={previewPath(preview)}>Back to preview</a>}
  </div>;
}

export function SearchForm({query,district}: {query?:Query; district?:string}) {
  const initial = query?.district ?? (district && /^1(?:0[1-9]|1\d|2[0-3])0$/.test(district) ? district : '1220');
  return <form action="/api/shortlist" method="post" className="sl-panel">
    <input type="hidden" name="action" value="search"/>
    <h2>Your search</h2>
    <div className="sl-fields">
      <label>District<select name="district" defaultValue={initial}>
        <option value="all">All Vienna</option>
        {districts.map((name,i) => <option key={name} value={1010+i*10}>{1010+i*10} · {name}</option>)}
      </select></label>
      <label>Minimum rooms<input name="min_rooms" type="number" min="2" max="30" step="1" defaultValue={query?.min_rooms ?? 2} required/></label>
      <label>Max. rent / month (€)<input name="max_monthly_rent_eur" type="number" min="0.01" max="50000"
        step="0.01" defaultValue={query?.max_monthly_rent_eur ?? 1000} required/></label>
      <label>Upfront limit (€)<input name="max_upfront_eur" type="number" min="0" max={MAX_CONTRIBUTION_EUR}
        step="0.01" defaultValue={query?.max_upfront_eur ?? 10000} required/></label>
    </div>
    <label>What must the upfront limit cover?
      <select name="budget_scope" defaultValue={query?.budget_scope ?? 'contribution'}>
        <option value="contribution">Co-op contribution only</option>
        <option value="total_move_in">Everything due at move-in</option>
      </select>
    </label>
    <p className="sl-note">The contribution can exclude first rent, deposits and improvements. Only homes with confirmed costs count.</p>
    <button className="sl-button primary">{query ? 'Check again' : 'Preview for free'} <span aria-hidden="true">→</span></button>
  </form>;
}

export function Payment({order,marker}: {order:Order; marker:string}) {
  return <div className="sl-panel">
    <h2>Checkout in progress</h2>
    <p>{order.info.criteria}</p>
    <p>Return to this checkout to check payment or finish at Stripe. Cancelling closes the unpaid session.</p>
    <div className="sl-actions">
      <Action action="resume" id={order._id} marker={marker} primary>Resume checkout · {money(PRICE)}</Action>
      <Action action="cancel" id={order._id} marker={marker}>Cancel checkout</Action>
    </div>
  </div>;
}

export function HomeCards({homes}: {homes:Home[]}) {
  return (
    <div className="sl-homes">
      {homes.map((h,i) => <article key={h.unit}>
        <p className="sl-label">{String(i+1).padStart(2,'0')} · {h.provider} · {h.district}</p>
        <h2>{money(h.rent)} <small>/ month</small></h2>
        <p>{h.rooms} rooms · {h.area} m² {h.availableFrom && '· Advertised start '+h.availableFrom}</p>
        <dl>{Object.entries({Contribution:h.contribution,Deposit:h.deposit,Improvements:h.extra}).map(([label,value]) =>
          <div key={label}><dt>{label}</dt><dd>{money(value)}</dd></div>)}</dl>
        {!!h.extra && <p className="sl-alert">If improvements are required, allow {money(h.extra+h.contribution)} before first rent.</p>}
        <p>{h.utilities}</p>
        <a className="sl-button source" href={h.link} target="_blank" rel="noreferrer"
          aria-label={'View at '+h.provider+' · '+money(h.rent)+'/month · '+h.area+' m²'}>View at {h.provider} ↗</a>
      </article>)}
    </div>
  );
}

export function Purchased({checked,homes,marker,preview,order}: {
  checked:Date; homes:Home[]; marker:string; preview?:{_id:string; connection:boolean; until?:Date; info:Order['info']}|null; order?:Order;
}) {
  return <>
    <div className="sl-split">
      <div>
        <p className="sl-label">{order?.status === 'included' ? 'Included with Pro' : order ? 'Test payment confirmed · '+money(order.cents) : 'Already unlocked'}</p>
        <h1>Your shortlist<span>.</span></h1>
        <p>{order?.info.criteria || preview?.info.criteria}</p>
        <p className="sl-note">Checked {date(checked)}. Saved prices may change. Confirm availability and the full cost before applying.</p>
        <div className="sl-actions">
          <CopyButton text={comparison(checked,homes)}/>
          <a href="/shortlist?mine=1">My shortlists</a>
        </div>
      </div>
      {preview?.connection && <div className="sl-panel">
        <h2>{preview.until ? 'Sharing is on' : 'Use this in your chat'}</h2>
        <p>{preview.until ? 'The original connection can read these homes until '+date(preview.until)+'. Stopping blocks future reads.'
          : 'Only share if you started this preview in your own chat. The original connector can read these homes, costs and links for up to 10 minutes.'}</p>
        <Action marker={marker} action={preview.until ? 'revoke' : 'share'} preview={preview._id}>
          {preview.until ? 'Stop sharing' : 'Share with Claude'}
        </Action>
      </div>}
    </div>
    <HomeCards homes={homes}/>
    {order && (order.outcome ? <p role="status">Thanks for the feedback.</p> :
      <form className="sl-actions" method="post" action="/api/shortlist">
        <input type="hidden" name="action" value="feedback"/>
        <input type="hidden" name="id" value={order._id}/>
        <input type="hidden" name="form" value={marker}/>
        Did you find a home worth contacting?
        <button className="sl-button" name="outcome" value="useful">Yes</button>
        <button className="sl-button" name="outcome" value="miss">No</button>
      </form>)}
  </>;
}

export function ReceiptLink({order}: {order:Order}) {
  return <div className="sl-row">
    <div><p>{order.info.criteria}</p><p className="sl-note">{date(order.checked)} · {order.cents ? money(order.cents)+' test payment' : 'Included with Pro'}</p></div>
    <a className="sl-button" href={receiptPath(order._id)}>Open shortlist</a>
  </div>;
}
