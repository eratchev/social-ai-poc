// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { middleware } from './middleware';
import type { NextRequest } from 'next/server';
import { createSiteAccessToken } from './lib/site-access';

const SECRET = 'middleware-test-secret';

vi.mock('next/server', async () => {
  const actual = await vi.importActual('next/server');
  return {
    ...actual,
    NextResponse: {
      next: vi.fn(() => ({ type: 'next' })),
      redirect: vi.fn((url) => ({ type: 'redirect', url })),
    },
  };
});

describe('middleware', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    process.env.SITE_ACCESS_SECRET = SECRET;
  });

  afterEach(() => {
    delete process.env.SITE_ACCESS_SECRET;
  });

  function createRequest(pathname: string, cookieValue?: string): NextRequest {
    const url = `http://localhost${pathname}`;
    const headers = new Headers();
    if (cookieValue) {
      headers.set('cookie', `site_access=${cookieValue}`);
    }
    return {
      nextUrl: {
        pathname,
        search: '',
        clone: () => ({
          pathname,
          search: '',
          searchParams: {
            set: vi.fn(),
          },
        }),
      },
      cookies: {
        get: (name: string) => {
          if (name === 'site_access' && cookieValue) {
            return { value: cookieValue };
          }
          return undefined;
        },
      },
    } as any;
  }

  it('should allow access to public paths', async () => {
    const req = createRequest('/unlock');
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('next');
  });

  it('should allow access to unlock API', async () => {
    const req = createRequest('/api/unlock');
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('next');
  });

  it('should allow access to favicon', async () => {
    const req = createRequest('/favicon.ico');
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('next');
  });

  it('should allow access to shared story pages', async () => {
    const req = createRequest('/s/test-slug');
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('next');
  });

  it('should allow access to shared story API', async () => {
    const req = createRequest('/api/story/by-slug/test-slug');
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('next');
  });

  it('should skip _next paths', async () => {
    const req = createRequest('/_next/static/chunk.js');
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('next');
  });

  it('should skip static paths', async () => {
    const req = createRequest('/static/image.jpg');
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('next');
  });

  it('should allow access with a validly signed cookie', async () => {
    const req = createRequest('/protected', await createSiteAccessToken(SECRET));
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('next');
  });

  it('should reject the forgeable legacy "granted" cookie', async () => {
    const req = createRequest('/protected', 'granted');
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('redirect');
  });

  it('should reject a cookie signed with a different secret', async () => {
    const req = createRequest('/protected', await createSiteAccessToken('attacker-secret'));
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('redirect');
  });

  it('should fail closed when SITE_ACCESS_SECRET is unset', async () => {
    const token = await createSiteAccessToken(SECRET);
    delete process.env.SITE_ACCESS_SECRET;
    const req = createRequest('/protected', token);
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('redirect');
  });

  it('should redirect to unlock when not granted', async () => {
    const req = createRequest('/protected');
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('redirect');
  });

  it('should redirect with next parameter', async () => {
    const req = createRequest('/protected?param=value');
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('redirect');
  });

  it('should not allow access with wrong cookie value', async () => {
    const req = createRequest('/protected', 'wrong');
    const result = (await middleware(req)) as any;
    expect(result.type).toBe('redirect');
  });
});

