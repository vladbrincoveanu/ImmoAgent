import { brand, historyLimit, proName } from '@/lib/site';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';
import { getDb, ObjectId } from '@/lib/mongodb';
import { profileMembership } from '@/lib/mcp/alert-access';
import { loginAvailable } from '@/lib/operator';
import { historyListings } from '@/lib/purchase-quality';
import { savedSearches } from '@/lib/saved-searches';
import { currentAccount, guestId, profileMarker } from '@/lib/user';
import { enabled as shortlists, localTest } from '@/lib/shortlist/config';
import styles from './account.module.css';

export const metadata = { title: 'Account', robots: { index: false, follow: false } };

const problems: Record<string, string> = {
  signin: 'Google sign-in failed or expired. Please start again.',
  cancelled: 'Sign-in cancelled. You can continue as a guest.',
  session: 'Your session changed. Check the account below before trying again.',
  confirm: 'Type DELETE to confirm account deletion.',
  name: 'Enter a display name of 1 to 80 characters.',
  update: 'We couldn’t confirm your changes. Check the details below and try again.',
};

const date = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'Europe/Vienna' });
const time = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/Vienna' });

async function load() {
  const db = getDb();
  if (!db) return null;
  const jar = await cookies();
  const account = await currentAccount(db, jar, { history: true });
  const guest = guestId(jar);
  const id = account?._id ?? guest;
  const recent = account?.recent?.slice(0, 20) ?? [];
  const watching = account?.watching ?? [];
  const [pro, searches, guestCount, listings, ads] = await Promise.all([
    profileMembership(db, account),
    id ? savedSearches(db, id) : [],
    account && guest ? db.collection('saved_searches').countDocuments({ user_id: guest }) : 0,
    historyListings(db, [...recent, ...watching].map(view => view.id)),
    // Our page can hide an ad for a while that we still follow. Only a removed one is unavailable.
    db.collection('listings').find({ _id: { $in: watching.map(home => new ObjectId(home.id)) }, listing_status: { $ne: 'taken' } },
      { projection: { title: 1, bezirk: 1 } }).toArray(),
  ]);
  // Stored visits are newest first, including visits from before ad deduplication.
  const seen = new Set<string>();
  const visits = recent.flatMap(view => {
    if (seen.has(view.id)) return [];
    const listing = listings.get(view.id);
    listing?.aliases.forEach(id => seen.add(id));
    return [{ ...view, label: listing?.label }];
  });
  return { account, pro, searches, guestCount, visits,
    watching: watching.map(({ id }) => {
      const ad = ads.find(row => String(row._id) === id);
      return { id, open: !!listings.get(id)?.label, label: ad && String(ad.title || 'Apartment in ' + ad.bezirk) };
    }), form: account && profileMarker(jar) };
}

function GoogleButton() {
  return <form action="/api/auth/google" method="post">
    <label className={styles.choice}><input type="checkbox" name="weekly" />
      <span>Email me up to 3 homes for sale each Thursday, picked from my saved searches, watched homes and preferred areas. I can stop at any time.</span></label>
    <button className={styles.google}>
      <svg width="20" height="20" viewBox="0 0 48 48" aria-hidden="true">
        <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/>
        <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94a11.07 11.07 0 0 1-4.79 7.18l7.73 6c4.51-4.18 7.1-10.36 7.1-17.65z"/>
        <path fill="#FBBC05" d="M10.53 28.59a14.79 14.79 0 0 1 0-9.18l-7.98-6.19a24.05 24.05 0 0 0 0 21.56z"/>
        <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.88-5.81l-7.73-6a14.39 14.39 0 0 1-8.15 2.31c-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/>
      </svg>
      Continue with Google
    </button>
  </form>;
}

export default async function AccountPage({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const data = await load().catch(() => null);
  const issue = (await searchParams).error;
  const problem = typeof issue === 'string' && Object.hasOwn(problems, issue) ? problems[issue] : null;
  const account = data?.account;
  const host = (await headers()).get('host');
  const enabled = data && loginAvailable(host);

  function Action({ name, children }: { name: string; children: ReactNode }) {
    return <form action="/api/account" method="post" className={styles.action}>
      <input type="hidden" name="form" value={data?.form ?? ''} />
      <input type="hidden" name="action" value={name} />
      {children}
    </form>;
  }

  return <main className={'wrap ' + styles.page} id="top" tabIndex={-1}>
    {problem && <p className={styles.problem} role="alert">{problem}</p>}
    {!data && <p className={styles.problem} role="alert">Accounts are temporarily unavailable. <a href="/account">Try again</a></p>}
    <div className={styles.grid}>
      <div>
        {account ? <>
          <div className={styles.identity}>
            <span aria-hidden="true">{Array.from(account.name)[0].toUpperCase()}</span>
            <div><h1>My profile</h1><p>{account.email}</p></div>
          </div>
          <Action name="name">
            <label>Display name<input name="name" autoComplete="nickname" defaultValue={account.name} maxLength={80} required /></label>
            <button className={styles.solid}>Save name</button>
          </Action>
          <dl>
            <div><dt>Member since</dt><dd>{date.format(account.created_at)}</dd></div>
            <div><dt>Last sign-in</dt><dd>{time.format(account.last_sign_in)} Vienna</dd></div>
          </dl>
          <Action name="signout"><button>Sign out</button></Action>
        </> : <>
          <h1>{enabled ? 'Sign in' : 'Your account'}<span>.</span></h1>
          {enabled ? <>
            <p className={styles.lead}>Keep your saved searches with you on any device.</p>
            <GoogleButton />
            <p className={styles.note}>Google shares your account ID, verified email and name. Listing history is off until you turn it on.</p>
            <p className={styles.note}>By continuing you agree to the <a href="/legal#terms">terms of use</a>. See how we use your data in our <a href="/legal#privacy">privacy notice</a>.</p>
          </> : <p className={styles.lead}>Google sign-in is currently unavailable.{data && ' You can still browse and save searches in this browser.'}</p>}
          <a className={styles.browse} href="/dashboard">Browse listings <span aria-hidden="true">→</span></a>
        </>}
        {shortlists() && <section>
          <h2>Co-op shortlists</h2>
          <div className={styles.links}>
            <a href="/shortlist">Check my budget</a>
            {account && <a href="/shortlist?mine=1">My shortlists</a>}
          </div>
          {!account && localTest(host) && <form method="post" action="/api/shortlist">
            <button className={styles.solid} name="action" value="local">Continue with test profile</button>
          </form>}
        </section>}
        {account?.admin === true && <section>
          <h2>Admin</h2>
          <div className={styles.links}>
            <a href="/admin">Admin tools</a><a href="/admin/demand">Pro demand</a>
          </div>
        </section>}
        <section>
          <h2>{proName}</h2>
          {data?.pro ? <>
            <p><strong>Pro is active</strong> on this Google account. You have complimentary access on every device where you sign in.</p>
            <div className={styles.links}>
              <a href="/alerts">My alerts</a><a href="/dashboard/taken">Market history</a><a href="/mcp/account">MCP key</a>
            </div>
          </> : <>
            <p>Use your management key to access a paid subscription.</p>
            <div className={styles.links}><a href="/alerts">My alerts</a><a href="/mcp/account">Keys &amp; billing</a></div>
          </>}
        </section>
      </div>
      <div>
        <section>
          <h2>{account ? 'Saved searches' : 'Saved in this browser'}</h2>
          {!!data?.guestCount && <div className={styles.import}>
            <p>Only move searches from this browser if they belong to you.</p>
            <Action name="import"><button>Move {data.guestCount} {data.guestCount === 1 ? 'search' : 'searches'} to my account</button></Action>
          </div>}
          {!data && <p>We couldn’t load your searches. Try again later.</p>}
          {data && (data.searches.length ? <ul>
            {data.searches.map(search => <li key={search._id}>
              <a href={'/dashboard?' + new URLSearchParams(search.params)}>{search.name}</a>
              {account && <Action name="remove"><input type="hidden" name="id" value={search._id} />
                <button aria-label={'Remove ' + search.name}>Remove</button></Action>}
            </li>)}
          </ul> : <p>Choose your filters in <a href="/dashboard">Listings</a> and select <strong>Save search</strong>. Your searches will appear here.</p>)}
        </section>
        {account && <>
          <section id="favourites">
            <h2>Favourites</h2>
            <p>{account.favourites?.length ? `You have ${account.favourites.length} ${account.favourites.length === 1 ? 'favourite' : 'favourites'}. ` : 'Save homes with the heart. '}
              {account.favourite_emails && <>Price emails are <strong>on</strong>. </>}Follow their prices, your progress and your emails in one place.</p>
            <div className={styles.links}><a href="/dashboard/favourites">Open favourites</a></div>
          </section>
          <section id="watching">
            <h2>Watched homes</h2>
            {data.watching.length ? <ul>{data.watching.map(home => <li key={home.id}>
              {home.open ? <a href={'/dashboard/listings/' + home.id}>{home.label}</a> : <span>{home.label ?? 'Listing no longer available'}</span>}
              <Action name="unwatch"><input type="hidden" name="id" value={home.id} />
                <button aria-label={'Stop watching ' + (home.label ?? 'this listing')}>Stop watching</button></Action>
            </li>)}</ul> : <p>Open a listing and select <strong>Watch this flat</strong>. We’ll email you if the price drops or the ad is taken down.</p>}
          </section>
          <section id="weekly">
            <h2>Weekly email</h2>
            <p>{account.weekly ? <>The weekly email is <strong>on</strong>. Every Thursday we send up to 3 homes for sale to {account.email}.</>
              : 'Get up to 3 homes for sale by email every Thursday.'} We pick them from your saved searches. Without one, we use the homes you watch or the areas you prefer. We never use your listing history.</p>
            <Action name={account.weekly ? 'weekly-off' : 'weekly-on'}>
              <button>Turn {account.weekly ? 'off' : 'on'} weekly email</button>
            </Action>
          </section>
          <section>
            <h2>Recently viewed</h2>
            <p>{account.history_since ? 'History is on. ' : 'History is off. '}{account.history_since && !account.history_limit
              ? `It keeps the last 20 listings you open on ${brand}. Turn on marks to keep the last ${historyLimit} you open or share.`
              : `You can keep the last ${historyLimit} listings you open or share on ${brand}. We mark them in your results and show the latest 20 here.`} Turning history off clears the list on all devices.</p>
            <div className={styles.links}>
              {account.history_since && !account.history_limit && <Action name="enable"><button>Turn on marks</button></Action>}
              <Action name={account.history_since ? 'disable' : 'enable'}>
                <button>Turn {account.history_since ? 'off' : 'on'} history</button>
              </Action>
              {!!account.recent?.length && <Action name="clear"><button>Clear history</button></Action>}
            </div>
            <ul>{data.visits.map(view => (
              <li key={view.id}>
                {view.label ? <a href={'/dashboard/listings/' + view.id}>{view.label}</a>
                  : <span>Listing no longer available</span>}
                <time dateTime={view.viewed_at.toISOString()}>{view.shared_at && 'Shared · '}{date.format(view.viewed_at)}</time>
              </li>
            ))}</ul>
          </section>
          <section>
            <h2>Your data</h2>
            <Action name="export"><button>Download profile, searches, favourites, watched homes and history</button></Action>
            <details>
              <summary>Delete account</summary>
              {account.admin === true && <p>Deleting this profile also removes its admin access.</p>}
              <p>This permanently removes your search profile, saved searches, favourites, watched homes and history from all devices. It also removes any complimentary Pro access, alerts and MCP key linked to this profile. Private notes and photos of favourites stay in each browser until you remove them there. Paid subscriptions and their alerts continue separately.</p>
              <Action name="delete">
                <label>Type DELETE to confirm<input name="confirm" pattern="DELETE" required autoComplete="off" /></label>
                <button className={styles.danger}>Delete account</button>
              </Action>
            </details>
          </section>
        </>}
      </div>
    </div>
  </main>;
}
