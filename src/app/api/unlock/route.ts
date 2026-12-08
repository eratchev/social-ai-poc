import { createHash, timingSafeEqual } from 'crypto';
import { NextResponse } from 'next/server';
import {
  SITE_ACCESS_COOKIE,
  SITE_ACCESS_MAX_AGE_SECONDS,
  createSiteAccessToken,
  getSiteAccessSecret,
} from '@/lib/site-access';

export const runtime = 'nodejs';

// Hash both sides first so the comparison is constant-time regardless of length.
function passwordMatches(candidate: string, expected: string): boolean {
  const a = createHash('sha256').update(candidate).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export async function POST(req: Request) {
  const url = new URL(req.url);
  const rawNext = url.searchParams.get('next') || '/';
  // Only allow relative paths — reject absolute URLs and protocol-relative URLs
  const next = rawNext.startsWith('/') && !rawNext.startsWith('//') ? rawNext : '/';
  const form = await req.formData();
  const password = String(form.get('password') || '');

  const expected = process.env.UNLOCK_PASSWORD;
  const secret = getSiteAccessSecret();
  if (!expected || !secret) {
    return new NextResponse('Server not configured', { status: 500 });
  }

  if (!passwordMatches(password, expected)) {
    return new NextResponse('Unauthorized', { status: 401 });
  }

  const res = NextResponse.redirect(new URL(next, url.origin));
  res.cookies.set(SITE_ACCESS_COOKIE, await createSiteAccessToken(secret), {
    httpOnly: true,
    secure: true,
    sameSite: 'lax',
    path: '/',
    maxAge: SITE_ACCESS_MAX_AGE_SECONDS,
  });
  return res;
}
