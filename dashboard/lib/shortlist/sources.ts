import type { Ad, Check } from './search';

// Never request arbitrary ad links. Only these individual housing pages are supported.
// The NHG project exposes multiple units, so only use it to identify reservations.
const pages: Record<string, RegExp> = {
  'www.gesiba.at': /^\/immobilien\/wohnungen\/(?:[\w-]+\/[\w-]+-\d{15}|detail\?objektnummer=\d{15})$/,
  'www.nhg.at': /^\/Projekte\/Details\/\?id=\d+$/,
  'www.bauhilfe.at': /^\/wp\/archive\/wohnungen\/[\w-]+\/?$/,
  'www.arwag.at': /^\/immobilien\/[\w-]+\/?$/,
  'familienwohnbau.at': /^\/de\/immobilie\/[\w-]+\/?$/,
  'www.lebenswert-wohnen.at': /^\/objekt\/\d+\/?$/,
  'www.oesw.at': /^\/immobilienangebot\/objektdetail\/mhimmo\/anzeigen\/Wohnung\.html\?tx_mhimmo_pi1%5BerpId%5D=[\w-]+&cHash=\w+$/,
};
function supported(link: string) {
  try {
    const url = new URL(link);
    if (url.protocol === 'https:' && !url.port && !url.username && !url.password && !url.hash &&
        Object.hasOwn(pages, url.hostname) && pages[url.hostname].test(url.pathname + url.search)) return url;
  } catch { /* Missing or malformed source URL. */ }
}

const price = (amount: number) => (amount / 100).toLocaleString('de-AT', {
  minimumFractionDigits: 2, maximumFractionDigits: 2,
}).replace(/[\s\u202f]/g, '.');
function amount(value: string | undefined) {
  if (!value) return null;
  if (value.toLowerCase() === 'keine') return 0;
  return Number(value.replace(/[.,]/g, ''));
}

// Earlier receipts stored full URLs. ÖSW rotates cHash without changing the unit.
export function unitId(value: string) {
  if (value.startsWith('https://www.oesw.at/')) {
    const id = new URL(value).searchParams.get('tx_mhimmo_pi1[erpId]');
    if (id) return 'OESW-' + id;
  }
  return value.replace(/\/$/,'');
}

export function inspect(ad: Ad, html: string, finalLink: string): Check {
  const { rent, contribution } = ad;
  const url = supported(finalLink);
  if (!url || rent == null || contribution == null || supported(ad.link)?.origin !== url.origin) return 'unverified';
  const text = html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,' ')
    .replace(/<[^>]*>/g,' ').replace(/&nbsp;|&#160;/g,' ').replace(/&euro;|&#8364;/g,'€')
    .replace(/\u00ad|&shy;/g,'').replace(/\s+/g,' ');
  const r = price(rent), c = price(contribution);
  const base = { ...ad, rent, contribution, unit: unitId(url.href), link: url.href, extra: null, deposit: null,
    utilities: 'Check operating costs, heating and hot water.', availableFrom: null };
  if (url.hostname === 'www.nhg.at') {
    return text.includes('monatliche Kosten: € ' + r + ' | Finanzierung: € ' + c + ' ') &&
      text.split('monatliche Kosten: € ' + r + ' | Finanzierung: € ' + c + ' ')[1]?.match(/^[^|]{1,90} reserviert\b/i)
      ? 'reserved' : 'unverified';
  }
  if (/\b(?:reserviert|bereits vergeben|nicht mehr verfügbar)\b/i.test(text)) return 'reserved';
  if (url.hostname === 'www.gesiba.at') {
    const unit = /(\d{15})$/.exec(url.href)?.[1];
    if (!unit || !ad.link.endsWith(unit) || !text.includes('Finanzierungsbeitrag ' + c + ' €') ||
        !text.includes(' Miete ' + r + ' €') || !html.includes('id=' + unit)) return 'unverified';
    const extra = amount(/Investitionsablöse (keine|[\d.]+,\d{2})\b/i.exec(text)?.[1]);
    const deposit = amount(/Kaution (keine|[\d.]+,\d{2})\b/i.exec(text)?.[1]);
    return { ...base, unit: 'GESIBA-' + unit, extra, deposit,
      availableFrom: /Verfügbar ab (\d{2}\.\d{2}\.\d{4})/.exec(text)?.[1] ?? null,
      utilities: text.includes('inkl. Heizung nein inkl. Warmwasser nein inkl. Betriebskosten ja') ?
        'Operating costs included. Heating and hot water extra.' : base.utilities };
  }
  const labels: Record<string, [string,string]> = {
    'www.arwag.at': ['Gesamtbelastung brutto € ' + r, 'Finanzierungsbeitrag € ' + c],
    'www.bauhilfe.at': ['monatliche Belastung: € ' + r, 'Eigenmittel: € ' + c],
    'familienwohnbau.at': ['Gesamtmiete: ' + r + ' €', 'Finanzierungsbeitrag: ' + c + ' €'],
    'www.oesw.at': ['Kosten pro Monat: € ' + r, 'Kosten: € ' + c],
    'www.lebenswert-wohnen.at': ['Bruttomiete inkl. USt.: € ' + r, 'Finanzierungsbeitrag: € ' + c],
  };
  if (!labels[url.hostname]?.every(label => text.includes(label))) return 'unverified';
  const deposit = amount(/\bKaution:? (?:€ )?(keine|[\d.]+,\d{2})\b/i.exec(text)?.[1]);
  const extra = amount(/\bInvestitionsablöse:? (?:€ )?(keine|[\d.]+,\d{2})\b/i.exec(text)?.[1]);
  const notes: string[] = [];
  if (text.includes('exklusive Heizung, Warmwasser und Stromkosten'))
    notes.push('Heating, hot water and electricity are extra.');
  if (text.includes('Betriebskosten, Verwaltung, Rücklage inkl. USt.'))
    notes.push('Operating costs, administration and reserves are listed with VAT.');
  for (const [,label,value] of text.matchAll(/\b(Heizung|Warmwasser) \(netto\) € ([\d.]+,\d{2})\b/g)) {
    notes.push((label === 'Heizung' ? 'Heating' : 'Hot water')+' €'+(amount(value)!/100).toFixed(2)+' net. Check inclusion.');
  }
  const months = /\bKaution (\d+) Bruttomonatsmieten/.exec(text)?.[1];
  if (months) notes.push('Deposit of '+months+' months’ gross rent.');
  if (text.includes('möglichen Ablöse') && text.includes('Vormieter'))
    notes.push('Ask the outgoing tenant about a possible transfer payment.');
  return { ...base, deposit, extra, utilities:notes.join(' ') || base.utilities };
}

async function download(url: URL) {
  const signal = AbortSignal.timeout(6000);
  let current = url;
  for (let redirects = 0; redirects < 3; redirects++) {
    const response = await fetch(current, { cache: 'no-store', redirect: 'manual', signal });
    const location = response.headers.get('location');
    if (response.status >= 300 && response.status < 400 && location) {
      await response.body?.cancel();
      const next = supported(new URL(location,current).href);
      if (!next || next.origin !== url.origin) return null;
      current = next;
      continue;
    }
    if (response.status === 404 || response.status === 410) return null;
    if (!response.ok || !response.body) throw new Error('Provider unavailable');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let length = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      length += value.length;
      if (length > 1_000_000) { await reader.cancel(); throw new Error('Unexpected provider response'); }
      chunks.push(value);
    }
    return { html: Buffer.concat(chunks).toString('utf8'), link: current.href };
  }
  return null;
}

export async function checkProviders(ads: Ad[]): Promise<Check[]> {
  const work = new Map<string, Ad[]>();
  const results: Check[] = [];
  for (const ad of ads) {
    if (ad.source !== 'builder' || !supported(ad.link)) { results.push('unverified'); continue; }
    const group = work.get(ad.link) ?? [];
    group.push(ad);
    work.set(ad.link,group);
  }
  const queue = [...work.entries()];
  if (queue.length > 40) return ads.map(() => 'failed');
  async function worker() {
    for (let item = queue.shift(); item; item = queue.shift()) {
      const [link, rows] = item;
      try {
        const page = await download(new URL(link));
        for (const row of rows) results.push(page ? inspect(row,page.html,page.link) : 'unverified');
      } catch {
        for (const _ of rows) results.push('failed');
      }
    }
  }
  await Promise.all(Array.from({ length: 4 },worker));
  return results;
}
