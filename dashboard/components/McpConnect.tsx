'use client';

import { useState } from 'react';
import { DistrictSelect } from '@/components/DistrictSelect';
import type { searchListings } from '@/lib/mcp/market';
import { freeMcpQueries, monthlyEuro, site } from '@/lib/site';
import { formatPrice } from '@/lib/utils';

const clients = {
  URL: { file: 'MCP server URL', docs: null },
  'Claude Code': { file: '.mcp.json', docs: 'https://code.claude.com/docs/en/mcp' },
  'VS Code': { file: '.vscode/mcp.json', docs: 'https://code.visualstudio.com/docs/agents/reference/mcp-configuration' },
  Codex: { file: '~/.codex/config.toml', docs: 'https://developers.openai.com/codex/mcp/' },
};
type Client = keyof typeof clients;
const demoPath = '/api/mcp/demo';
type Results = Awaited<ReturnType<typeof searchListings>>;

function snippet(client: Client, pro: boolean) {
  const url = site + (pro ? '/api/mcp' : demoPath);
  if (client === 'URL') return url;
  const name = pro ? 'immo-wien' : 'immo-wien-demo';
  if (client === 'Codex') {
    return `[mcp_servers.${name}]\nurl = "${url}"` + (pro ? '\nbearer_token_env_var = "IMMO_WIEN_MCP_KEY"' : '');
  }
  const vscode = client === 'VS Code';
  const token = vscode ? '${env:IMMO_WIEN_MCP_KEY}' : '${IMMO_WIEN_MCP_KEY}';
  return JSON.stringify({ [vscode ? 'servers' : 'mcpServers']: { [name]: {
    type: 'http', url, ...(pro && { headers: { Authorization: 'Bearer ' + token } }),
  } } }, null, 2);
}

function FreeSearch({ remaining, update, member }: {
  remaining: number | null; update: (value: number) => void; member: boolean;
}) {
  const [district, setDistrict] = useState('');
  const [price, setPrice] = useState('400000');
  const [rooms, setRooms] = useState('2');
  const [state, setState] = useState<'ready' | 'loading' | 'error' | 'limited' | Results>('ready');
  const results = typeof state === 'object' ? state : null;

  async function search(offset = 0) {
    setState('loading');
    try {
      const response = await fetch(demoPath, {
        method: 'POST', credentials: 'omit',
        headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name: 'search_listings', arguments: {
            ...(district && { districts: [district] }), ...(rooms && { min_rooms: Number(rooms) }),
            ...(price && { max_price_eur: Number(price) }), sort: 'price_asc', limit: 5, offset,
          },
        } }),
      });
      if (response.status === 429) return setState('limited');
      if (!response.ok) throw new Error();
      const text = await response.text();
      // The stateless transport can return a single SSE event or JSON.
      const reply = JSON.parse(text.split('\n').find(line => line.startsWith('data:'))?.slice(5) ?? text);
      const data = reply.result?.structuredContent;
      if (data?.error === 'payment_required') {
        update(0);
        return setState('ready');
      }
      if (reply.result?.isError || !Number.isInteger(data?.trial?.remaining) || !Array.isArray(data.listings)) throw new Error();
      update(data.trial.remaining);
      setState(data);
    } catch { setState('error'); }
  }

  return <figure className="mcp-sample">
    <figcaption>Find apartments for sale</figcaption>
    <div role="status" className="mcp-balance">
      {remaining === 0 ? <>
        <strong>{freeMcpQueries} free queries used.</strong>{' '}
        {member ? <a className="beta-link" href="/mcp/account">Use your Pro MCP key</a>
          : <a className="beta-link" href="#access">Continue with Pro for €{monthlyEuro}/month</a>}
      </> : remaining == null ? 'Each search uses one query.'
        : <strong>{remaining} free {remaining === 1 ? 'query' : 'queries'} left</strong>}
    </div>
    {remaining !== 0 && <form onSubmit={event => { event.preventDefault(); search(); }} onChange={() => setState('ready')}>
      <fieldset disabled={state === 'loading'}>
        <label>District<DistrictSelect value={district} onChange={event => setDistrict(event.target.value)} /></label>
        <label>Max price (€)<input type="number" inputMode="numeric" min="1" max="100000000"
          placeholder="No limit" value={price} onChange={event => setPrice(event.target.value)} /></label>
        <label>Min. rooms<input type="number" inputMode="decimal" min="0.5" max="30" step="0.5"
          placeholder="Any" value={rooms} onChange={event => setRooms(event.target.value)} /></label>
      </fieldset>
      <button type="submit" className="beta-button" disabled={state === 'loading'}>
        {state === 'loading' ? 'Searching…' : 'Search for free'}
      </button>
    </form>}
    <div aria-live="polite">
      {state === 'error' && <p>We couldn’t load listings. Please try again.</p>}
      {state === 'limited' && <p>You’ve reached the hourly request limit. Please try again later.</p>}
      {results?.listings.length === 0 && <p>No matches. Try another district, a higher price or fewer rooms.</p>}
      {results && results.listings.length > 0 && <>
        <table>
          <caption>{results.listings.length > 1 && `${results.offset + 1}–`}{results.offset + results.listings.length} of {results.matched_listings} for sale</caption>
          <thead><tr><th>Listing</th><th>Asking</th><th>With extras</th></tr></thead>
          <tbody>{results.listings.map(flat => <tr key={flat.listing_id}>
            <td><a className="beta-link" href={'/dashboard/listings/' + flat.listing_id}>{flat.district} · {flat.area_m2} m²</a></td>
            <td>{formatPrice(flat.asking_eur)}</td>
            <td>{flat.package_eur == null ? 'Unknown' : formatPrice(flat.package_eur)}</td>
          </tr>)}</tbody>
        </table>
        <p>“With extras” includes required parking where identified, before fees. Confirm the full price and handover date with the seller.</p>
        {remaining !== 0 && results.next_offset != null &&
          <button type="button" className="beta-link" onClick={() => search(results.next_offset!)}>Next page · 1 query</button>}
      </>}
    </div>
    {remaining !== 0 && <>
      <p>Ask your assistant</p>
      <blockquote>“Find apartments for sale in {district || 'Vienna'}{price && ` for up to ${formatPrice(Number(price))}`}{rooms && ` with at least ${Number(rooms)} ${Number(rooms) === 1 ? 'room' : 'rooms'}`}. Include required parking, flag tenancies and show listing links.”</blockquote>
    </>}
  </figure>;
}

export function McpConnect({ member, profilePro, initialRemaining }: {
  member: boolean; profilePro: boolean; initialRemaining: number | null;
}) {
  const [remaining, setRemaining] = useState(initialRemaining);
  const [client, setClient] = useState<Client>(member ? 'Claude Code' : 'URL');
  const [pro, setPro] = useState(member);
  const [copy, setCopy] = useState('');
  const code = snippet(client, pro);
  return <section id="connect" className="mcp-connect" aria-labelledby="connect-title">
    <header>
      <h2 id="connect-title">Connect your assistant</h2>
      <div role="group" aria-label="MCP access">
        {['Free', 'Pro'].map((label, i) => <button key={label} type="button" aria-pressed={pro === Boolean(i)}
          onClick={() => { setPro(Boolean(i)); setCopy(''); }}>{label}</button>)}
      </div>
    </header>
    <div className="mcp-columns">
      <div>
        {pro ? <>
          <h3>Keep searching with Pro</h3>
          <p>{client !== 'URL' && <>Set <strong>IMMO_WIEN_MCP_KEY</strong> in your client’s environment. </>}
            {profilePro ? <a href="/mcp/account" className="beta-link">Manage your MCP key</a>
              : 'We email your MCP key after payment. Keep the management key private.'}</p>
          <blockquote>“Use market_insights to compare asking prices and time online in 1020 over the last year.”</blockquote>
        </> : <>
          <p>Try {freeMcpQueries} buyer queries without a key, then continue with Pro for €{monthlyEuro}/month. Each search, page, listing lookup or market report uses one query. People on the same network address share the trial.</p>
          <FreeSearch remaining={remaining} update={setRemaining} member={member} />
        </>}
      </div>
      <div className="mcp-config">
        <div role="group" aria-label="MCP client">
          {(Object.keys(clients) as Client[]).map(name => <button key={name} type="button" aria-pressed={client === name}
            onClick={() => { setClient(name); setCopy(''); }}>{name}</button>)}
        </div>
        <div className="mcp-code">
          <div>
            <strong>{clients[client].file}</strong>
            <button type="button" onClick={async () => {
              try { await navigator.clipboard.writeText(code); setCopy('Copied'); }
              catch { setCopy('Select and copy the configuration below.'); }
            }} aria-live="polite">
              <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true">
                <rect x="8" y="8" width="13" height="13" rx="2" /><path d="M5 16H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v1" />
              </svg>
              {copy || (client === 'URL' ? 'Copy URL' : 'Copy configuration')}
            </button>
          </div>
          <pre><code>{code}</code></pre>
        </div>
        {client === 'URL'
          ? <p>Add this URL as a remote MCP server in your assistant. {pro
            ? 'Use your Pro MCP key as the bearer token.' : 'Choose no authentication. Hosted assistants may share an address with other users.'}</p>
          : <p>Merge this into your {client} configuration and reload the client.{' '}
            <a className="beta-link" href={clients[client].docs}>Streamable HTTP setup guide</a></p>}
      </div>
    </div>
  </section>;
}
