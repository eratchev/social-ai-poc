// Signed site-access cookie shared by the unlock route, middleware and server pages.
// Uses Web Crypto only, because middleware runs on the Edge runtime.
//
// Token format: `<expiresAtEpochSeconds>.<hex HMAC-SHA256(expiresAt)>`

export const SITE_ACCESS_COOKIE = 'site_access';
export const SITE_ACCESS_MAX_AGE_SECONDS = 60 * 60 * 24 * 7; // 7 days

/** Server-only secret used to sign the cookie. Unset means nobody gets in. */
export function getSiteAccessSecret(): string | undefined {
  return process.env.SITE_ACCESS_SECRET || undefined;
}

const encoder = new TextEncoder();

function importKey(secret: string): Promise<CryptoKey> {
  return crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  );
}

function toHex(buf: ArrayBuffer): string {
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

function fromHex(hex: string): Uint8Array<ArrayBuffer> | null {
  if (hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/.test(hex)) return null;
  const out = new Uint8Array(hex.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(hex.slice(i * 2, i * 2 + 2), 16);
  return out;
}

export async function createSiteAccessToken(secret: string, now = Date.now()): Promise<string> {
  if (!secret) throw new Error('SITE_ACCESS_SECRET is not configured');
  const expiresAt = String(Math.floor(now / 1000) + SITE_ACCESS_MAX_AGE_SECONDS);
  const sig = await crypto.subtle.sign('HMAC', await importKey(secret), encoder.encode(expiresAt));
  return `${expiresAt}.${toHex(sig)}`;
}

export async function verifySiteAccessToken(
  token: string | undefined,
  secret: string | undefined,
  now = Date.now()
): Promise<boolean> {
  if (!token || !secret) return false;

  const [expiresAt, sigHex, ...rest] = token.split('.');
  if (rest.length > 0 || !/^\d+$/.test(expiresAt ?? '')) return false;

  const sig = fromHex(sigHex ?? '');
  if (!sig) return false;

  // subtle.verify compares in constant time
  const valid = await crypto.subtle.verify(
    'HMAC',
    await importKey(secret),
    sig,
    encoder.encode(expiresAt)
  );
  return valid && Number(expiresAt) * 1000 > now;
}
