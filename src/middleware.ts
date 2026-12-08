import { NextResponse } from 'next/server';
import type { NextRequest } from 'next/server';
import {
  SITE_ACCESS_COOKIE,
  getSiteAccessSecret,
  verifySiteAccessToken,
} from '@/lib/site-access';

const PUBLIC_PATHS = [
  '/unlock',
  '/api/unlock',
  '/api/health',
  '/favicon.ico',
  '/robots.txt',
  '/sitemap.xml',
];

// Prefix-based public routes
const PUBLIC_PREFIXES = [
  '/s/',                 // shared story pages
  '/api/story/by-slug/', // shared story API
];

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Skip static files
  if (pathname.startsWith('/_next') || pathname.startsWith('/static')) {
    return NextResponse.next();
  }

  // Skip exact public paths
  if (PUBLIC_PATHS.includes(pathname)) {
    return NextResponse.next();
  }

  // Skip public prefixes
  if (PUBLIC_PREFIXES.some((prefix) => pathname.startsWith(prefix))) {
    return NextResponse.next();
  }

  // Already unlocked? (HMAC-signed cookie; fails closed if the secret is unset)
  const token = req.cookies.get(SITE_ACCESS_COOKIE)?.value;
  if (await verifySiteAccessToken(token, getSiteAccessSecret())) {
    return NextResponse.next();
  }

  // Redirect to unlock page
  const url = req.nextUrl.clone();
  url.pathname = '/unlock';
  url.searchParams.set('next', pathname + req.nextUrl.search);
  return NextResponse.redirect(url);
}

export const config = {
  matcher: '/:path*',
};
