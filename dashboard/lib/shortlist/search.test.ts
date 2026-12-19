import type { Db } from 'mongodb';
import { inspect } from './sources';
import { comparison, previewText, querySchema, summarize, type Ad, type Home } from './search';
import { coverage, previewData, snapshot, terms } from './orders';
import { hash } from '@/lib/mcp/access';

const unit = '123456789012345';
const link = 'https://www.gesiba.at/immobilien/wohnungen/example/flat-'+unit;
const ad: Ad = {district:'1220', source:'builder', provider:'GESIBA', rooms:2, area:42.54, link,
  rent:63018,contribution:666291};
const html = '<p> Miete 630,18 € Finanzierungsbeitrag 6.662,91 € Investitionsablöse 9.817,00 € Kaution keine</p>' +
  '<p>inkl. Heizung nein inkl. Warmwasser nein inkl. Betriebskosten ja</p><a href="?id='+unit+'">Plan</a>';
const home = inspect(ad,html,link) as Home;
const q = querySchema.parse({max_monthly_rent_eur:1000,max_upfront_eur:10000,district:'1220',budget_scope:'contribution'});
const now = new Date();

test('ÖSW link refreshes preserve one unit, its charges and access from an older receipt',async()=>{
  const base = 'https://www.oesw.at/immobilienangebot/objektdetail/mhimmo/anzeigen/Wohnung.html?tx_mhimmo_pi1%5BerpId%5D=flat-4&cHash=';
  const page = 'Kosten: € 6.662,91 Kosten pro Monat: € 630,18 Warmwasser (netto) € 23,50 Heizung (netto) € 71,10';
  const pair = ['a','b'].map(id=>inspect({...ad,link:base+id},page,base+id) as Home);
  expect(pair[0].link).not.toEqual(pair[1].link);
  expect(summarize(q,[],pair,now).homes).toHaveLength(1);
  expect(comparison(now,pair)).toContain('€71.10');
  const legacy = {...pair[0],unit:pair[0].link};
  const receipt = {homes:[legacy],keys:[hash(legacy.unit)],checked:now};
  const find = jest.fn().mockReturnValue({sort:()=>({toArray:async()=>[receipt]})});
  const db = {collection:()=>({find})} as unknown as Db;
  const preview = previewData(summarize(q,[],[...offers.slice(0,3),pair[1]],now));
  const access = await coverage(db,'owner',preview);
  expect(find.mock.calls[0][0]).not.toHaveProperty('keys');
  expect(access).toMatchObject({complete:true,missing:[]});
  expect(access.homes).toHaveLength(4);
});

test('a provider unit and its alternate ad produce one free listing with a visible extra-cost warning',()=>{
  const alias = 'https://www.gesiba.at/immobilien/wohnungen/detail?objektnummer='+unit;
  const other = inspect({...ad,link:alias},html,alias);
  expect(home).toMatchObject({extra:981700,deposit:0,unit:'GESIBA-'+unit});
  const result = summarize(q,[ad,ad],[home,other],now);
  expect(result.info).toMatchObject({confirmed_matches:1,duplicate_ads:1});
  expect(result.homes).toHaveLength(1);
  const preview = previewData(result);
  expect(preview.keys).toEqual([]);
  expect(previewText(preview)).toContain('€16,479.91');
  expect(previewText(preview)).toContain(link);
  expect(comparison(now,result.homes)).toContain('€9,817');
  expect(JSON.stringify(snapshot(result))).not.toContain(unit);
  expect(snapshot(summarize(q,[ad,ad],[other,home],new Date()))).toEqual(snapshot(result));
});

test('reservation, another unit, unknown rent, missing source and changed price are excluded',()=>{
  expect(inspect(ad,html+' reserviert ',link)).toBe('reserved');
  expect(inspect(ad,html.replace(unit,'1'),link)).toBe('unverified');
  expect(inspect({...ad,rent:null},html,link)).toBe('unverified');
  expect(inspect(ad,html,'https://www.gesiba.at.example.org/')).toBe('unverified');
  expect(inspect(ad,html.replace('630,18','631,18'),link)).toBe('unverified');
  expect(summarize(q,[],['reserved','unverified'],now).homes).toEqual([]);
});

test('a contribution cannot prove total cash due, and a failed provider check closes checkout',()=>{
  const total = summarize({...q,budget_scope:'total_move_in'},[ad],[home],now);
  expect(total.info.unresolved_total).toBe(1);
  expect(total.info.confirmed_matches).toBe(0);
  expect(total.homes).toEqual([]);
  expect(previewData(total)).toMatchObject({free:[],keys:[]});
  const partial = summarize(q,[],[...offers,'failed'],now);
  expect(previewData(partial)).toMatchObject({free:partial.homes.slice(0,3),keys:[]});
});

const offers = [4,1,3,2].map(n=>({...home,unit:String(n),link:link+'-'+n,rent:60000+n}));

test.each([1,2,3])('%i verified homes are fully visible without a purchase',count=>{
  const result = summarize(q,[],offers.slice(0,count),now);
  expect(previewData(result)).toMatchObject({free:result.homes,keys:[]});
});

test('the cheapest three are free, only the remaining distinct listings can be sold',()=>{
  const result = summarize(q,[],[...offers,offers[1]],now);
  const preview = previewData(result);
  expect(preview.free.map(h=>h.unit)).toEqual(['1','2','3']);
  expect(preview.keys).toEqual([hash('4')]);
  for (const h of preview.free) expect(previewText(preview)).toContain(h.link);
  expect(JSON.stringify(preview)).not.toContain(offers[0].link);
  expect(previewText(preview)).not.toContain(offers[0].link);
});

test('approval covers the exact result and price',()=>{
  const result = summarize(q,[],offers,now);
  expect(result.info.confirmed_matches).toBe(4);
  expect(result.homes.map(h=>h.unit)).toEqual(['1','2','3','4']);
  const before = snapshot(result);
  const review = terms(before,before.keys,false);
  expect(terms(before,before.keys,true)).not.toEqual(review);
  expect(terms(before,before.keys.slice(1),false)).not.toEqual(review);
  expect(snapshot({...result,homes:result.homes.map(h=>({...h,extra:100}))})).not.toEqual(before);
});

test('rejects ambiguous prices, malformed districts and unknown client controls',()=>{
  for (const change of [{district:'1240'},{max_monthly_rent_eur:0},{max_upfront_eur:-1},
    {max_upfront_eur:5.123},{budget_scope:undefined},{price:0}])
    expect(querySchema.safeParse({...q,...change}).success).toBe(false);
});
