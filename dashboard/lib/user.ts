import type { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import type { Db } from 'mongodb';

export const COOKIE_NAME = 'immo_user';


export function getOrCreateUserId(req: NextRequest): string {
  const existing = req.cookies.get(COOKIE_NAME)?.value;
  if (existing) return existing;
  return `u_${crypto.randomBytes(12).toString('hex')}`;
}

export function setUserCookie(res: NextResponse, userId: string): void {
  res.cookies.set(COOKIE_NAME, userId, { maxAge: 60 * 60 * 24 * 365, httpOnly: false, sameSite: 'lax' });
}

// Legacy status for older clients. It never grants MCP access.
export async function isPro(db: Db, userId: string): Promise<boolean> {
  const user = await db.collection('users').findOne({ _id: userId as never }, { projection: { is_pro: 1 } });
  return Boolean(user?.is_pro);
}
