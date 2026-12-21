'use client';

import { useState } from 'react';
import { DistrictSelect } from '@/components/DistrictSelect';
import { FREE_MCP_RESULTS } from '@/lib/coop-limits';
import type { searchCoops } from '@/lib/mcp/market';
import { site } from '@/lib/site';
import { formatPrice } from '@/lib/utils';

const clients = {
  URL: { file: 'MCP server URL', docs: null },
  'Claude Code': { file: '.mcp.json', docs: 'https://code.claude.com/docs/en/mcp' },
  'VS Code': { file: '.vscode/mcp.json', docs: 'https://code.visualstudio.com/docs/agents/reference/mcp-configuration' },
  Codex: { file: '~/.codex/config.toml', docs: 'https://developers.openai.com/codex/mcp/' },
};
type Client = keyof typeof clients;
const demoPath = '/api/mcp/demo';
type Results = Awaited<ReturnType<typeof searchCoops>>;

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

function FreeSearch() {
  const [source, setSource] = useState('builder');
  const transfers = source === 'private_transfer';
  const [district, setDistrict] = useState('');
  const [rent, setRent] = useState('950');
  const [state, setState] = useState<'ready' | 'loading' | 'error' | 'limited' | Results>('ready');
  const results = typeof state === 'object' ? state : null;

  async function search() {
    setState('loading');
    try {
      const response = await fetch(demoPath, {
        method: 'POST', credentials: 'omit',
        headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name: 'search_coops', arguments: {
            source, ...(district && { districts: [district] }),
            ...(rent && { max_monthly_rent_eur: Number(rent) }),
          },
        } }),
      });
      if (response.status === 429) return setState('limited');
      if (!response.ok) throw new Error();
      const text = await response.text();
      // The stateless transport can return a single SSE event or JSON.
      const reply = JSON.parse(text.split('\n').find(line => line.startsWith('data:'))?.slice(5) ?? text);
      const data = reply.result?.structuredContent;
      if (reply.result?.isError || data?.sample || !Array.isArray(data?.listings)) throw new Error();
      setState(data);
    } catch { setState('error'); }
  }

  return <figure className="mcp-sample">
    <figcaption>Try a live co-op search</figcaption>
    <form onSubmit={event => { event.preventDefault(); search(); }} onChange={() => setState('ready')}>
      <fieldset disabled={state === 'loading'}>
        <label>Listing source
          <select value={source} onChange={event => setSource(event.target.value)}>
            <option value="builder">Housing providers</option>
            <option value="private_transfer">Private transfers</option>
          </select>
        </label>
        <label>District<DistrictSelect value={district} onChange={event => setDistrict(event.target.value)} /></label>
        <label>Max rent (€/mo)<input type="number" inputMode="decimal" min="0.01" max="50000" step="0.01"
          placeholder="No limit" value={rent} onChange={event => setRent(event.target.value)} /></label>
      </fieldset>
      <button type="submit" className="beta-button" disabled={state === 'loading'}>
        {state === 'loading' ? 'Searching…' : 'Search for free'}
      </button>
    </form>
    <div aria-live="polite">
      {state === 'error' && <p>We couldn’t load listings. Please try again.</p>}
      {state === 'limited' && <p>You’ve reached the hourly limit for free searches. Please try again later.</p>}
      {results?.listings.length === 0 && <p>No matches. Try another listing source, district or rent limit.</p>}
      {results && results.listings.length > 0 && <table>
        <caption>{results.listings.length < results.matched_listings && `${results.listings.length} of `}
          {results.matched_listings} {results.matched_listings === 1 ? 'match' : 'matches'} · Lowest rent first</caption>
        <thead><tr><th>Listing</th><th>Rent/mo</th><th>Upfront</th></tr></thead>
        <tbody>{results.listings.map(flat => <tr key={flat.listing}>
          <td><a className="beta-link" href={flat.listing.slice(site.length)}>{flat.district} · {flat.area_m2} m²</a></td>
          <td>{flat.monthly_rent_eur == null ? 'Unknown' : formatPrice(flat.monthly_rent_eur)}</td>
          <td>{flat.contribution_eur == null ? 'Unknown' : formatPrice(flat.contribution_eur)}</td>
        </tr>)}</tbody>
      </table>}
    </div>
    <p>Ask your assistant</p>
    <blockquote>“Find {transfers ? 'private co-op transfers' : 'co-ops from housing providers'} in {district || 'Vienna'}{rent && ` for up to ${formatPrice(Number(rent))} a month`}. Compare upfront contributions and show me the links.”</blockquote>
  </figure>;
}

export function McpConnect({ member, profilePro }: { member: boolean; profilePro: boolean }) {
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
          <h3>Search all matches and compare markets</h3>
          <p>{client !== 'URL' && <>Set <strong>IMMO_WIEN_MCP_KEY</strong> in your client’s environment. </>}
            {profilePro ? <a href="/mcp/account" className="beta-link">Manage your MCP key</a>
              : 'We email your MCP key after payment. Keep the management key private.'}</p>
          <blockquote>“Use market_insights to compare asking prices and time online in 1020 over the last year.”</blockquote>
        </> : <>
          <p>See up to {FREE_MCP_RESULTS} current listings per search. Try <strong>search_coops</strong> here or in your assistant without an account or API key.</p>
          <FreeSearch />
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
            ? 'Use your Pro MCP key as the bearer token.' : 'Choose no authentication, then try the prompt.'}</p>
          : <p>Merge this into your {client} configuration and reload the client.{' '}
            <a className="beta-link" href={clients[client].docs}>Streamable HTTP setup guide</a></p>}
      </div>
    </div>
  </section>;
}
