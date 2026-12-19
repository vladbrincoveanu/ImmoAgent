// Run from dashboard/. Stripe CLI keeps custody of its own credentials.
import { execFileSync, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { MongoClient } from 'mongodb';
import { fileURLToPath } from 'node:url';

const google = process.argv.includes('--google');
const port = google ? '3110' : '3109';
const host = google ? 'localhost:3110' : '127.0.0.1:3109';
const uri = 'mongodb://127.0.0.1:27139/immo?replicaSet=shortlist';
const env = {HOME:process.env.HOME,PATH:process.env.PATH,TMPDIR:process.env.TMPDIR};
const auth = {GOOGLE_CLIENT_ID:'',GOOGLE_CLIENT_SECRET:''};
if (google) {
  if (existsSync('.env.local')) process.loadEnvFile('.env.local');
  for (const key of ['GOOGLE_CLIENT_ID','GOOGLE_CLIENT_SECRET','SITE_OPERATOR_NAME','SITE_OPERATOR_ADDRESS']) {
    const value = process.env[key]?.trim();
    if (!value) {
      console.error('Missing '+key+'. Configure a Google web client for http://localhost:3110/api/auth/google.');
      process.exit(1);
    }
    auth[key] = value;
  }
  if (process.env.SITE_OPERATOR_DETAILS) auth.SITE_OPERATOR_DETAILS = process.env.SITE_OPERATOR_DETAILS;
  console.log('Google sign-in enabled. Test profile sign-in is disabled.');
}
function stripe(...args) {
  return JSON.parse(execFileSync('stripe',[...args,'--color','off'],{
    env,encoding:'utf8',timeout:20000,stdio:['ignore','pipe','pipe'],
  }));
}
const db = new MongoClient(uri,{serverSelectionTimeoutMS:3000});
try {
  const count = await db.db().collection('listings').countDocuments({is_genossenschaft:true});
  if (!count) throw Error();
  console.log('Local co-op listings',count);
} catch {
  console.error('Start the local shortlist replica set and load listings first.');
  process.exitCode = 1;
} finally { await db.close(); }
if (process.exitCode) process.exit(1);
try {
  const profile = stripe('whoami','--format','json');
  if (profile.mode !== 'test' || !profile.authorized || profile.display_name !== 'ImmoScouter sandbox' ||
      stripe('balance','retrieve').livemode !== false) throw Error();
} catch {
  console.error('Select the ImmoScouter sandbox in the Stripe CLI.');
  process.exit(1);
}

const listener = spawn('stripe',['listen','--color','off','--skip-update','--events-from','@self',
  '--events','checkout.session.completed,checkout.session.expired,checkout.session.async_payment_succeeded',
  '--forward-to','http://'+host+'/api/shortlist/webhook'],{env,stdio:['ignore','pipe','pipe']});
let app;
function stop() {
  listener.kill('SIGINT');
  app?.kill('SIGTERM');
}
process.once('SIGINT',stop);
process.once('SIGTERM',stop);
const timeout = setTimeout(()=>{ console.error('Stripe listener timed out'); process.exitCode=1; stop(); },25000);
listener.once('exit',()=>{
  clearTimeout(timeout);
  if (!app || !app.killed) console.error('Stripe listener stopped');
  app?.kill('SIGTERM');
});
let output = '';
for (const stream of [listener.stdout,listener.stderr]) stream.on('data',chunk=>{
  if (app) return;
  output = (output+chunk).slice(-4096);
  const key = /whsec_[a-zA-Z0-9]+(?=\s|\x1b)/.exec(output);
  if (!key) return;
  output = '';
  clearTimeout(timeout);
  console.log('Connected to Stripe sandbox. Starting http://'+host+'/shortlist');
  app = spawn(process.execPath,[fileURLToPath(new URL('../node_modules/next/dist/bin/next',import.meta.url)),
    'start','--hostname','127.0.0.1','--port',port],{
    stdio:'inherit',env:{...env,NEXT_TELEMETRY_DISABLED:'1',MONGODB_URI:uri,SHORTLISTS:'test',
      SHORTLIST_LOCAL:google ? 'google' : '1',SHORTLIST_WEBHOOK_SECRET:key[0],
      STRIPE_SECRET_KEY:'',STRIPE_WEBHOOK_SECRET:'',SHORTLIST_STRIPE_SECRET_KEY:'',...auth},
  });
  app.once('exit',code=>{ listener.kill('SIGINT'); if (code) process.exitCode=code; });
});
