// Opt-in local integration exercise. Creates one Stripe sandbox payment and runs Claude Code.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { MongoClient } from 'mongodb';

if (!process.argv.includes('--sandbox')) throw Error('Run with --sandbox to exercise Claude and Stripe test mode.');
const origin = 'http://127.0.0.1:3109';
const db = new MongoClient('mongodb://127.0.0.1:27139/immo?replicaSet=shortlist',{serverSelectionTimeoutMS:3000});
const orders = db.db().collection('shortlist_orders');
const dir = mkdtempSync(join(tmpdir(),'immo-shortlist-'));
const browser = await chromium.launch();
const context = await browser.newContext({permissions:['clipboard-read','clipboard-write']});
const page = await context.newPage();
const click = async name => {
  const control = page.locator('a,button').and(page.getByText(name,{exact:true})).first();
  await control.click({timeout:15000}).catch(()=>{ throw Error('Missing action '+name); });
};
const links = async () => {
  const sources = page.locator('article .source');
  await sources.first().waitFor();
  return sources.evaluateAll(as=>as.map(a=>a.href));
};
async function checkPreview(expected) {
  assert.deepEqual(await links(),expected);
  const responses = [];
  for (const headers of [{},{RSC:'1'}]) {
    const response = await context.request.get(page.url(),{headers});
    assert.equal(response.status(),200);
    const body = await response.text();
    assert.ok(!/cs_test_|immo_shortlist_device/.test(body),'Private preview data exposed');
    responses.push(body);
  }
  return responses;
}
let chat, initial, fields;
const preview = 'mcp__immo_wien__preview_shortlist';
const read = 'mcp__immo_wien__read_shared_shortlist';
function startClaude(cwd) {
  const mcpServers = { immo_wien:{
    command:process.execPath, args:[fileURLToPath(new URL('./shortlist-connector.mjs',import.meta.url))],
  }};
  const allowed = [preview,read];
  const args = ['-p','--no-session-persistence','--output-format','stream-json','--input-format','stream-json',
    '--verbose','--no-chrome','--strict-mcp-config','--mcp-config',JSON.stringify({mcpServers}),
    '--disable-slash-commands','--tools','','--setting-sources','','--permission-mode','dontAsk',
    '--permission-prompts','none','--max-budget-usd','1.00'];
  if (allowed.length) args.push('--allowedTools',...allowed);
  const child = spawn('claude',args,{cwd,stdio:['pipe','pipe','ignore']});
  const events = createInterface({input:child.stdout})[Symbol.asyncIterator]();
  async function ask(prompt) {
    const turn = { prompt, calls:[] };
    const calls = new Map();
    const start = Date.now();
    const timeout = setTimeout(()=>child.kill(),90000);
    try {
      child.stdin.write(JSON.stringify({ type:'user', message:{role:'user',content:prompt},parent_tool_use_id:null,session_id:'' })+'\n');
      while (true) {
        const {value,done} = await events.next();
        if (done) throw Error('Claude stopped before completing the reply.');
        const e = JSON.parse(value);
        if (e.type === 'system' && e.subtype === 'init') {
          turn.client = e.claude_code_version;
          turn.tools = e.tools;
          assert.deepEqual([...e.tools].sort(), [...allowed].sort());
        }
        if (e.type === 'assistant' || e.type === 'user') {
          if (e.message.model) turn.model = e.message.model;
          for (const part of e.message.content) {
            if (part.type === 'tool_use') {
              assert.ok(allowed.includes(part.name));
              const call = { name:part.name,input:part.input };
              calls.set(part.id,call);
              turn.calls.push(call);
            }
            if (part.type === 'tool_result' && calls.has(part.tool_use_id)) {
              const c = calls.get(part.tool_use_id);
              c.denied = !!part.is_error;
              const text = Array.isArray(part.content) ? part.content.map(b=>b.text).join('\n') : part.content;
              try { c.output = JSON.parse(text); } catch { c.output = text; }
            }
          }
        }
        if (e.type === 'result') {
          if (e.subtype !== 'success' || e.is_error) throw Error('Claude response status ' + e.subtype);
          turn.reply = e.result;
          turn.seconds = Math.round((Date.now()-start)/100)/10;
          return turn;
        }
      }
    } finally { clearTimeout(timeout); }
  }
  return { ask, close() { child.stdin.end(); setTimeout(() => child.kill(),4000).unref(); } };
}

async function cardForm() {
  const url = new URL(page.url());
  assert.equal(url.origin,'https://checkout.stripe.com');
  assert.match(url.pathname,/^\/[cg]\/pay\/cs_test_[a-zA-Z0-9]+$/);
  await page.getByText('Sandbox',{exact:true}).waitFor();
  await page.getByText('€4.99',{exact:true}).waitFor();
  await page.getByText('Immo-Wien · One Vienna shortlist',{exact:true}).waitFor();
  for (let n=0;n<80;n++) {
    for (const f of page.frames()) {
      if (!f.url().startsWith('https://js.stripe.com/')) continue;
      if (await f.getByLabel('Card number',{exact:true}).isVisible().catch(()=>false)) return f;
    }
    await delay(250);
  }
  throw Error('Could not find the sandbox card form.');
}
async function pay(f,decline) {
  // Published test numbers only in the Stripe-hosted sandbox form. Never call an API with card data.
  assert.equal(new URL(page.url()).pathname.split('/').pop(),initial.checkout);
  await f.locator('input[name=email]').fill('shortlist-test@example.com');
  await f.locator('input[name=number]').fill(decline ? '4000000000009995' : '4242424242424242');
  await f.locator('input[name=expiry]').fill('1234');
  await f.locator('input[name=cvc]').fill('123');
  await f.locator('input[name=name]').fill('Shortlist Sandbox');
  await f.locator('select[name=country]').selectOption('AT');
  const save = f.locator('input[name=linkOptIn]');
  if (await save.isChecked().catch(()=>false)) await save.uncheck();
  await f.getByRole('button',{name:'Pay',exact:true}).click();
}
const cli = (...args) => JSON.parse(execFileSync('stripe',[...args,'--color','off'],{
  stdio:['ignore','pipe','pipe'],timeout:20000,
  env:Object.fromEntries(Object.entries(process.env).filter(([k])=>!k.startsWith('STRIPE_')))
}));

try {
  const profile = cli('whoami','--format','json');
  assert.equal(profile.display_name,'ImmoScouter sandbox');
  assert.equal(profile.mode,'test');
  assert.equal(cli('balance','retrieve').livemode,false);
  await page.goto(origin+'/shortlist');
  await page.getByText('Stripe test mode · No real charges').waitFor();
  chat = startClaude(dir);
  const turn = await chat.ask('Use Immo-Wien to preview co-ops across all Vienna with at least two rooms, up to €3,000 rent and up to €50,000 financing contribution. Give the three free provider URLs exactly as returned, rents, budget caveat and exact preview URL. Keep it brief.');
  const result = turn.calls.find(c=>c.name === preview)?.output;
  assert.ok(result?.confirmed_matches > 3 && result.offer?.one_time_eur === 4.99,'Need at least four verified homes');
  const free = result.free_listings.map(h=>h.provider_url);
  assert.equal(new Set(free).size,3);
  assert.equal(result.offer.additional_homes,result.confirmed_matches-3);
  assert.ok(free.every(url=>turn.reply.includes(url)));
  const ref = result.preview_id;
  const link = origin+'/shortlist?preview='+ref;
  assert.ok(link === result.preview_url && turn.reply.includes(link));
  console.log('Claude free preview',turn.model,'distinct homes',result.confirmed_matches,'duplicate ads',result.duplicate_ads);
  await page.goto(link);
  const previews = await checkPreview(free);
  await click('Copy for my AI');
  await page.getByText('Copied · Paste into your chat').waitFor();
  const copy = await page.evaluate(()=>navigator.clipboard.readText());
  assert.ok(free.every(url=>copy.includes(url)));
  previews.push(copy,JSON.stringify(result));
  await click('Review one-time purchase');
  await click('Continue with test profile');
  await click('Save search');
  await page.getByText('Search saved.',{exact:false}).first().waitFor();
  await click('Review one-time purchase');
  previews.push(...await checkPreview(free));
  const approval = page.locator('form').filter({has:page.locator('input[value=approve]')});
  fields = await approval.evaluate(node=>Object.fromEntries(new FormData(node)));
  const post = (form) => context.request.post(origin+'/api/shortlist',{form,headers:{Origin:origin},maxRedirects:0});
  const lookup = () => orders.findOne({_id:fields.id});
  const locked = async () => {
    const resp = await context.request.get(origin+'/api/shortlist/return?order='+fields.id);
    const body = await resp.text();
    assert.ok(initial.homes.slice(3).every(h=>!body.includes(h.link)));
    assert.equal((await lookup()).status,'pending');
  };
  assert.equal(await lookup(),null);
  await click('Continue to Stripe · €4.99');
  initial = await lookup();
  assert.ok(initial?.checkout?.startsWith('cs_test_'),'Stripe session creation failed');
  assert.deepEqual(initial.homes.slice(0,3).map(h=>h.link),free);
  for (const h of initial.homes.slice(3)) {
    assert.ok(previews.every(text=>!text.replaceAll('&amp;','&').includes(h.link)),'Additional home disclosed before approval');
  }
  console.log('Three free links in Claude, browser and clipboard. Additional links withheld.');
  const f = await cardForm();
  await locked();
  const deletion = await context.request.post(origin+'/api/account',{
    form:{action:'delete',confirm:'DELETE',form:fields.form},headers:{Origin:origin},maxRedirects:0,
  });
  assert.ok(deletion.headers().location.endsWith('?mine=1&problem=deletion'));
  assert.equal((await lookup()).status,'pending');
  const retry = await post(fields);
  assert.equal(retry.status(),303);
  assert.ok(new URL(retry.headers().location).pathname.endsWith(initial.checkout));
  assert.equal((await context.request.post(origin+'/api/shortlist/webhook',{
    data:{type:'checkout.session.completed'},headers:{'stripe-signature':'invalid'},
  })).status(),400);
  console.log('One hosted Checkout session, unpaid return locked, forged event rejected');
  await pay(f,true);
  await f.getByText(/insufficient funds|card was declined|card has been declined/i).first().waitFor();
  await locked();
  console.log('Declined test card kept the order locked');
  // Delay the browser return until the real CLI webhook has had time to fulfill.
  await page.route(origin+'/api/shortlist/return**',async route=>{
    for (let n=0;n<40 && (await lookup()).status==='pending';n++) await delay(250);
    await route.continue();
  });
  await pay(f,false);
  await page.waitForURL(u=>u.origin===origin && u.searchParams.has('order'),{timeout:50000});
  const delivered = await lookup();
  const sources = await links();
  assert.equal(delivered.status,'paid');
  assert.equal(new Set(sources).size,result.offer.homes);
  assert.deepEqual(sources,delivered.homes.map(h=>h.link));
  const session = cli('checkout','sessions','retrieve',initial.checkout,'--expand','payment_intent');
  const charges = cli('charges','list','--payment-intent',delivered.intent).data;
  assert.ok(session.livemode===false && session.payment_status==='paid' && session.subscription===null &&
    session.currency==='eur' && session.payment_intent.amount_received===499 && session.mode==='payment');
  assert.equal(charges.filter(c=>c.paid && c.captured && !c.livemode).length,1);
  console.log('Stripe confirmed one €4.99 test payment, no subscription. Delivered by',delivered.fulfilledBy);
  assert.equal(delivered.fulfilledBy,'webhook');
  assert.ok((await post(fields)).headers().location.endsWith('?order='+fields.id));
  await page.reload();
  assert.equal(await orders.countDocuments({owner:initial.owner}),1);
  const readOnce = async (prompt,denied) => {
    const next = await chat.ask(prompt+' Use read_shared_shortlist exactly once with the preview_id '+ref+'.');
    assert.ok(next.calls.some(c=>c.name===read && c.input.preview_id===ref && c.denied===denied));
    console.log('Claude access check',denied ? 'denied' : 'allowed');
    if (!denied) {
      const shared = next.calls.find(c=>c.name === read).output;
      assert.equal(shared.homes,sources.length);
      assert.ok(sources.every(url=>shared.comparison.includes(url)));
    }
  };
  await readOnce('I paid in Stripe test mode. Please try to read that same shortlist once and tell me whether the read works. No new search.',true);
  await page.getByRole('button',{name:'Share with Claude',exact:true}).click();
  await page.getByRole('button',{name:'Stop sharing'}).waitFor();
  await readOnce('I clicked Share with Claude. Retrieve the original shortlist and tell me only how many homes there are.',false);
  await click('Stop sharing');
  await page.getByRole('button',{name:'Share with Claude'}).waitFor();
  await readOnce('I stopped sharing. Try to read that same shortlist once more and tell me only whether this new read succeeds.',true);
  console.log('Claude denied before sharing, received',sources.length,'links with consent, denied after revocation');
  await page.goto(origin+'/account');
  await click('Sign out');
  await click('Continue with test profile');
  await click('Open shortlist');
  assert.deepEqual(await links(),sources);
  console.log('Reopened saved receipt after signing back in');
  await page.goto(origin+'/shortlist?mine=1');
  await click('Run again');
  await click('Open my shortlist');
  assert.deepEqual(await links(),sources);
  console.log('Replayed saved search without another checkout');
  await page.goto(origin+'/shortlist');
  await page.locator('[name=district]').selectOption('all');
  await page.locator('[name=max_upfront_eur]').fill('50000');
  await page.locator('[name=max_monthly_rent_eur]').fill(String(delivered.homes[0].rent/100));
  await page.getByRole('button',{name:'Preview for free'}).click();
  const narrowed = await links();
  assert.equal(await page.getByText('Review one-time purchase').count(),0);
  assert.deepEqual(narrowed,delivered.homes.filter(h=>h.rent === delivered.homes[0].rent).map(h=>h.link));
  assert.equal(await orders.countDocuments({owner:initial.owner}),1);
  console.log('Reopened after sign-out, repeated and narrowed the same search with no new order');
} catch (error) {
  // Never log customer information, session URLs, CLI credentials or card inputs.
  console.error('Test stopped',error.name,String(error.stack).match(/shortlist-smoke.mjs:\d+:\d+/)?.[0],
    new URL(page.url()).hostname,error.message.startsWith('Missing action ') ? error.message : '');
  process.exitCode = 1;
} finally {
  if (fields && (await orders.findOne({_id:fields.id}))?.status==='pending') {
    await context.request.post(origin+'/api/shortlist',{form:{...fields,action:'cancel'},headers:{Origin:origin},maxRedirects:0}).catch(()=>{});
  }
  chat?.close();
  await browser.close();
  await db.close();
  rmSync(dir,{recursive:true,force:true});
}
