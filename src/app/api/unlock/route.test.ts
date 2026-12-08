// @vitest-environment node
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { POST } from './route';
import { verifySiteAccessToken } from '@/lib/site-access';

const SECRET = 'unlock-test-secret';

// Helper to create a mock request with formData
function createMockRequest(url: string, formData: Record<string, string>) {
  const mockFormData = {
    get: (key: string) => formData[key] || null,
  } as FormData;

  const request = {
    url,
    formData: vi.fn().mockResolvedValue(mockFormData),
  } as unknown as Request;

  return request;
}

describe('/api/unlock', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.UNLOCK_PASSWORD;
    process.env.SITE_ACCESS_SECRET = SECRET;
  });

  afterEach(() => {
    delete process.env.SITE_ACCESS_SECRET;
  });

  it('should return 500 when SITE_ACCESS_SECRET is not set', async () => {
    process.env.UNLOCK_PASSWORD = 'correct-password';
    delete process.env.SITE_ACCESS_SECRET;
    const request = createMockRequest('http://localhost/api/unlock', {
      password: 'correct-password',
    });

    const response = await POST(request);
    expect(response.status).toBe(500);
    expect(response.headers.get('set-cookie')).toBeNull();
  });

  it('should return 401 when password differs only in length', async () => {
    process.env.UNLOCK_PASSWORD = 'correct-password';
    const request = createMockRequest('http://localhost/api/unlock', {
      password: 'correct-password-but-longer',
    });

    const response = await POST(request);
    expect(response.status).toBe(401);
  });

  it('should return 401 when password is missing', async () => {
    process.env.UNLOCK_PASSWORD = 'correct-password';
    const request = createMockRequest('http://localhost/api/unlock', {});

    const response = await POST(request);
    expect(response.status).toBe(401);
  });

  it('should return 500 when UNLOCK_PASSWORD is not set', async () => {
    const request = createMockRequest('http://localhost/api/unlock', {
      password: 'test',
    });

    const response = await POST(request);
    expect(response.status).toBe(500);
    const text = await response.text();
    expect(text).toBe('Server not configured');
  });

  it('should return 401 when password is incorrect', async () => {
    process.env.UNLOCK_PASSWORD = 'correct-password';
    const request = createMockRequest('http://localhost/api/unlock', {
      password: 'wrong-password',
    });

    const response = await POST(request);
    expect(response.status).toBe(401);
    const text = await response.text();
    expect(text).toBe('Unauthorized');
  });

  it('should set cookie and redirect when password is correct', async () => {
    process.env.UNLOCK_PASSWORD = 'correct-password';
    const request = createMockRequest('http://localhost/api/unlock?next=/dashboard', {
      password: 'correct-password',
    });

    const response = await POST(request);
    expect(response.status).toBe(307); // redirect
    const cookie = response.headers.get('set-cookie') ?? '';
    const token = cookie.match(/site_access=([^;]+)/)?.[1];
    expect(token).toBeDefined();
    expect(token).not.toBe('granted');
    expect(await verifySiteAccessToken(token, SECRET)).toBe(true);
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toMatch(/SameSite=(Lax|lax)/i);
  });

  it('should redirect to default path when next is not provided', async () => {
    process.env.UNLOCK_PASSWORD = 'correct-password';
    const request = createMockRequest('http://localhost/api/unlock', {
      password: 'correct-password',
    });

    const response = await POST(request);
    expect(response.status).toBe(307);
    const location = response.headers.get('location');
    expect(location).toContain('/');
  });

  it('should not redirect to an absolute external URL', async () => {
    process.env.UNLOCK_PASSWORD = 'correct-password';
    const request = createMockRequest(
      'http://localhost/api/unlock?next=https://evil.com/steal',
      { password: 'correct-password' }
    );

    const response = await POST(request);
    expect(response.status).toBe(307);
    const location = response.headers.get('location');
    expect(location).not.toContain('evil.com');
    expect(location).toBe('http://localhost/');
  });

  it('should not redirect to a protocol-relative external URL', async () => {
    process.env.UNLOCK_PASSWORD = 'correct-password';
    const request = createMockRequest(
      'http://localhost/api/unlock?next=//evil.com/steal',
      { password: 'correct-password' }
    );

    const response = await POST(request);
    expect(response.status).toBe(307);
    const location = response.headers.get('location');
    expect(location).not.toContain('evil.com');
    expect(location).toBe('http://localhost/');
  });
});

