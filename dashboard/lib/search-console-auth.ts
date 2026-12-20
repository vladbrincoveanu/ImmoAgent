import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { CodeChallengeMethod, OAuth2Client } from 'google-auth-library';
import type { Db } from 'mongodb';
import { NextRequest, NextResponse } from 'next/server';
import { error, hash, privateHeaders } from './mcp/access';
import { accountOrigin, adminMarker, cookieOptions } from './user';
import { readSelection } from './search-report';

export const statePrefix = 'search-console.';
const scope = 'https://www.googleapis.com/auth/webmasters.readonly';
const prefix = process.env.VERCEL_ENV === 'production' ? '__Secure-' : '';
const flowCookie = prefix + 'immo_gsc_flow';
const tokenCookie = prefix + 'immo_gsc';
const callback = '/api/auth/google';
const api = '/api/admin/search-console';
const headers = { ...privateHeaders, 'Referrer-Policy': 'no-referrer' };

function back(req: NextRequest, status: string, filters = '') {
  const url = new URL('/admin/demand', accountOrigin(req));
  url.search = filters;
  url.searchParams.set('console', status);
  url.hash = 'google-queries';
  const res = NextResponse.redirect(url, { status: 303, headers });
  res.cookies.set(flowCookie, '', { ...cookieOptions(req, 0), path: callback });
  return res;
}

// Derive a separate key per login. A copied cookie stops working when the
// session changes, even for the same admin. Never store a Google refresh token.
function key(marker: string) {
  return Buffer.from(hkdfSync('sha256', process.env.GOOGLE_CLIENT_SECRET!, marker, 'immo/search-console/v1', 32));
}

function saveToken(req: NextRequest, res: NextResponse, value: string, seconds: number) {
  res.cookies.set(tokenCookie, value, { ...cookieOptions(req, seconds), path: api, sameSite: 'strict' });
}

export function googleAccess(req: NextRequest, marker: string) {
  const value = req.cookies.get(tokenCookie)?.value;
  if (!value) return null;
  try {
    const data = Buffer.from(value, 'base64url');
    const cipher = createDecipheriv('aes-256-gcm', key(marker), data.subarray(0, 12));
    cipher.setAuthTag(data.subarray(-16));
    const payload = Buffer.concat([cipher.update(data.subarray(12, -16)), cipher.final()]);
    const { token, expires } = JSON.parse(payload.toString());
    return expires > Date.now() ? token as string : null;
  } catch {
    return null;
  }
}

// Reuse the registered redirect URI, keeping sign-in and reporting grants separate.
export async function connectConsole(req: NextRequest, db: Db, oauth: OAuth2Client) {
  const marker = await adminMarker(db, req.cookies);
  if (!marker) return error(403, 'Admin access required');
  const form = await req.formData().catch(() => null);
  if (!form) return error(400, 'Invalid form');
  if (form.get('profile') !== marker) return error(403, 'Session changed');
  const selection = readSelection(new URLSearchParams(String(form.get('filters') ?? '')));
  if (!selection) return error(400, 'Invalid filters');
  const filters = new URLSearchParams(selection).toString();
  if (form.get('action') === 'disconnect') {
    const res = back(req, 'closed', filters);
    saveToken(req, res, '', 0);
    return res;
  }
  const { codeVerifier, codeChallenge } = await oauth.generateCodeVerifierAsync();
  const flow = [Date.now(), codeVerifier, filters].join('.');
  const url = oauth.generateAuthUrl({
    scope: [scope], access_type: 'online', include_granted_scopes: false, prompt: 'select_account',
    state: statePrefix + hash(marker + '/' + flow),
    code_challenge_method: CodeChallengeMethod.S256, code_challenge: codeChallenge,
  });
  const res = NextResponse.redirect(url, { status: 303, headers });
  res.cookies.set(flowCookie, flow, { ...cookieOptions(req, 600), path: callback });
  return res;
}

export async function finishConsole(req: NextRequest, db: Db, oauth: OAuth2Client) {
  const marker = await adminMarker(db, req.cookies);
  const query = req.nextUrl.searchParams;
  const flow = req.cookies.get(flowCookie)?.value;
  if (!marker || !flow || query.get('state') !== statePrefix + hash(marker + '/' + flow)) return back(req, 'failed');
  const [issued, codeVerifier, filters] = flow.split('.');
  const age = Date.now() - Number(issued);
  if (!codeVerifier || !Number.isFinite(age) || age < 0 || age > 600_000) return back(req, 'failed');
  const code = query.get('code');
  if (query.get('error') === 'access_denied') return back(req, 'cancelled', filters);
  if (!code || query.has('error')) return back(req, 'failed', filters);
  try {
    const { tokens } = await oauth.getToken({ code, codeVerifier });
    const expires = Math.min(tokens.expiry_date ?? 0, Date.now() + 3600_000);
    const seconds = Math.floor((expires - Date.now()) / 1000);
    if (!tokens.access_token || seconds < 1 || (tokens.scope && !tokens.scope.split(' ').includes(scope))) {
      return back(req, 'failed', filters);
    }
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key(marker), iv);
    const payload = JSON.stringify({ token: tokens.access_token, expires });
    const value = Buffer.concat([iv, cipher.update(payload), cipher.final(), cipher.getAuthTag()]).toString('base64url');
    const res = back(req, 'connected', filters);
    saveToken(req, res, value, seconds);
    return res;
  } catch {
    // OAuth errors can contain credentials.
    return back(req, 'failed', filters);
  }
}
