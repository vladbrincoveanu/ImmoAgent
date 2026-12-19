'use client';

import { useState } from 'react';
import { site } from '@/lib/site';

const clients = {
  'Claude Code': { file: '.mcp.json', docs: 'https://code.claude.com/docs/en/mcp' },
  'VS Code': { file: '.vscode/mcp.json', docs: 'https://code.visualstudio.com/docs/agents/reference/mcp-configuration' },
  Codex: { file: '~/.codex/config.toml', docs: 'https://developers.openai.com/codex/mcp/' },
};
type Client = keyof typeof clients;
const demoPath = '/api/mcp/demo';
type Sample = { monthly_rent_eur: number; contribution_eur: number; area_m2: number };

function snippet(client: Client, pro: boolean) {
  const url = site + (pro ? '/api/mcp' : demoPath);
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

function SampleSearch() {
  const [results, setResults] = useState<Sample[]>([]);
  const [state, setState] = useState<'ready' | 'loading' | 'error'>('ready');
  async function search() {
    setResults([]);
    setState('loading');
    try {
      const response = await fetch(demoPath, {
        method: 'POST', credentials: 'omit',
        headers: { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: {
          name: 'search_coops', arguments: { districts: ['1020'], min_rooms: 3, max_monthly_rent_eur: 950 },
        } }),
      });
      if (!response.ok) throw new Error();
      const text = await response.text();
      // The stateless transport can return a single SSE event or JSON.
      const reply = JSON.parse(text.split('\n').find(line => line.startsWith('data:'))?.slice(5) ?? text);
      const data = reply.result?.structuredContent;
      if (!data?.sample || !Array.isArray(data.listings) || !data.listings.length) throw new Error();
      setResults(data.listings);
      setState('ready');
    } catch { setState('error'); }
  }

  return <figure className="mcp-sample">
    <figcaption>Try a co-op search</figcaption>
    <blockquote>“Find co-ops in 1020 with at least three rooms for up to €950 a month. Compare upfront costs.”</blockquote>
    <button type="button" className="beta-button" onClick={search} disabled={state === 'loading'}>
      {state === 'loading' ? 'Searching…' : 'Run sample search'}
    </button>
    <div aria-live="polite">
      {state === 'error' && <p>We couldn’t reach the demo. Try again.</p>}
      {results.length > 0 && <table>
        <caption>Fictional flats in 1020</caption>
        <thead><tr><th>Size</th><th>Rent/mo</th><th>Upfront</th></tr></thead>
        <tbody>{results.map(flat => <tr key={flat.area_m2}>
          <td>{flat.area_m2} m²</td><td>€{flat.monthly_rent_eur}</td>
          <td>€{flat.contribution_eur.toLocaleString('en-GB')}</td>
        </tr>)}</tbody>
      </table>}
    </div>
    <p>Use the same prompt in your assistant to check for the two sample flats.</p>
  </figure>;
}

export function McpConnect({ member, profilePro }: { member: boolean; profilePro: boolean }) {
  const [client, setClient] = useState<Client>('Claude Code');
  const [pro, setPro] = useState(member);
  const [copy, setCopy] = useState('');
  const code = snippet(client, pro);
  return <section id="connect" className="mcp-connect" aria-labelledby="connect-title">
    <header>
      <h2 id="connect-title">Connect your assistant</h2>
      <div role="group" aria-label="MCP access">
        {['Free demo', 'Pro'].map((label, i) => <button key={label} type="button" aria-pressed={pro === Boolean(i)}
          onClick={() => { setPro(Boolean(i)); setCopy(''); }}>{label}</button>)}
      </div>
    </header>
    <div className="mcp-columns">
      <div>
        {pro ? <>
          <h3>Search live listings</h3>
          <p>Set <strong>IMMO_WIEN_MCP_KEY</strong> in your client’s environment.
            {' '}{profilePro ? <a href="/mcp/account" className="beta-link">Manage your MCP key</a>
              : 'We email your MCP key after payment. Keep the management key private.'}</p>
          <blockquote>“Use market_insights to compare asking prices and time online in 1020 over the last year.”</blockquote>
        </> : <>
          <p>Search fictional co-ops for free. No key required. The demo only runs <strong>search_coops</strong>.</p>
          <SampleSearch />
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
              {copy || 'Copy configuration'}
            </button>
          </div>
          <pre><code>{code}</code></pre>
        </div>
        <p>Merge this into your {client} configuration and reload the client.{' '}
          <a className="beta-link" href={clients[client].docs}>Streamable HTTP setup guide</a></p>
      </div>
    </div>
  </section>;
}
