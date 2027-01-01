import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import { NextRequest, NextResponse } from 'next/server';
import { getDb } from '@/lib/mongodb';
import { error, hash, privateHeaders } from '@/lib/mcp/access';
import { accountOrigin, accountRequest, cookieOptions, signIn } from '@/lib/user';
import { connectConsole, finishConsole, statePrefix } from '@/lib/search-console-auth';
import { loginAvailable } from '@/lib/operator';
import { enabled, isId, previewPath } from '@/lib/shortlist/config';

const flowCookie = process.env.VERCEL_ENV === 'production' ? '__Host-immo_google' : 'immo_google';
const minutes = 10;
const headers = { ...privateHeaders, 'Referrer-Policy': 'no-referrer' };

function client(req: NextRequest) {
  return new OAuth2Client({
    clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET,
    redirectUri: accountOrigin(req) + '/api/auth/google',
    issuers: ['accounts.google.com', 'https://accounts.google.com'],
  });
}

function back(req: NextRequest, failure = '', ref?: string) {
  const url = new URL(enabled() && isId(ref) ? previewPath(ref) : '/account', accountOrigin(req));
  if (failure) url.searchParams.set('error', failure);
  const res = NextResponse.redirect(url, { status: 303, headers });
  res.cookies.set(flowCookie, '', cookieOptions(req, 0));
  return res;
}

export async function POST(req: NextRequest) {
  if (!accountRequest(req)) return error(403, 'Invalid origin');
  const db = getDb();
  if (!loginAvailable(req.headers.get('host')) || !db) return back(req, 'unavailable');
  if (req.nextUrl.searchParams.has('search-console')) return connectConsole(req, db, client(req));
  const oauth = client(req);
  const { codeVerifier, codeChallenge } = await oauth.generateCodeVerifierAsync();
  const ref = req.nextUrl.searchParams.get('shortlist');
  const weekly = (await req.formData().catch(() => null))?.get('weekly') === 'on';
  const flow = [Date.now(), codeVerifier, enabled() && isId(ref) ? ref : '', weekly ? 'weekly' : ''].join('.');
  const url = new URL(oauth.generateAuthUrl({
    scope: ['openid', 'email', 'profile'], prompt: 'select_account',
    state: hash('state/' + flow), code_challenge_method: CodeChallengeMethod.S256, code_challenge: codeChallenge,
  }));
  url.searchParams.set('nonce', hash('nonce/' + flow));
  const res = NextResponse.redirect(url, { status: 303, headers });
  res.cookies.set(flowCookie, flow, cookieOptions(req, minutes * 60));
  return res;
}

export async function GET(req: NextRequest) {
  const db = getDb();
  if (!db || !loginAvailable(req.headers.get('host'))) return back(req, 'unavailable');
  const query = req.nextUrl.searchParams;
  if (query.get('state')?.startsWith(statePrefix)) return finishConsole(req, db, client(req));
  const flow = req.cookies.get(flowCookie)?.value;
  const code = query.get('code');
  if (!flow || query.get('state') !== hash('state/' + flow)) return back(req, 'signin');
  const [issued, codeVerifier, ref, weekly] = flow.split('.');
  const age = Date.now() - Number(issued);
  if (!codeVerifier || !Number.isFinite(age) || age < 0 || age > minutes * 60000) return back(req, 'signin');
  if (query.get('error') === 'access_denied') return back(req, 'cancelled');
  if (!code || query.has('error')) return back(req, 'signin');
  try {
    const oauth = client(req);
    const { tokens } = await oauth.getToken({ code, codeVerifier });
    if (!tokens.id_token) return back(req, 'signin');
    const ticket = await oauth.verifyIdToken({ idToken: tokens.id_token, audience: process.env.GOOGLE_CLIENT_ID });
    const claims = ticket.getPayload();
    if (!claims?.sub || !claims.email || claims.email_verified !== true ||
        claims.nonce !== hash('nonce/' + flow) || claims.exp * 1000 <= Date.now()) return back(req, 'signin');

    const res = back(req, '', ref);
    await signIn(db, req, res, { sub: claims.sub, email: claims.email,
      name: claims.name?.trim().slice(0, 80) || claims.email.split('@')[0] }, weekly === 'weekly');
    return res;
  } catch {
    // OAuth errors may contain the authorization code or tokens.
    return back(req, 'signin');
  }
}
