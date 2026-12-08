// @vitest-environment node
import { describe, it, expect } from 'vitest';
import {
  createSiteAccessToken,
  verifySiteAccessToken,
  SITE_ACCESS_MAX_AGE_SECONDS,
} from './site-access';

const SECRET = 'test-secret-with-enough-entropy';
const NOW = 1_700_000_000_000;

describe('site access token', () => {
  it('verifies a token it created', async () => {
    const token = await createSiteAccessToken(SECRET, NOW);
    expect(await verifySiteAccessToken(token, SECRET, NOW)).toBe(true);
  });

  it('rejects the legacy forgeable "granted" value', async () => {
    expect(await verifySiteAccessToken('granted', SECRET, NOW)).toBe(false);
  });

  it('rejects a token signed with a different secret', async () => {
    const token = await createSiteAccessToken('other-secret', NOW);
    expect(await verifySiteAccessToken(token, SECRET, NOW)).toBe(false);
  });

  it('rejects a token whose expiry was tampered with', async () => {
    const token = await createSiteAccessToken(SECRET, NOW);
    const [exp, sig] = token.split('.');
    const forged = `${Number(exp) + 1_000_000}.${sig}`;
    expect(await verifySiteAccessToken(forged, SECRET, NOW)).toBe(false);
  });

  it('rejects an expired token', async () => {
    const token = await createSiteAccessToken(SECRET, NOW);
    const later = NOW + (SITE_ACCESS_MAX_AGE_SECONDS + 1) * 1000;
    expect(await verifySiteAccessToken(token, SECRET, later)).toBe(false);
  });

  it('fails closed when the secret is missing', async () => {
    const token = await createSiteAccessToken(SECRET, NOW);
    expect(await verifySiteAccessToken(token, undefined, NOW)).toBe(false);
    expect(await verifySiteAccessToken(token, '', NOW)).toBe(false);
  });

  it('refuses to create a token without a secret', async () => {
    await expect(createSiteAccessToken('', NOW)).rejects.toThrow();
  });

  it.each([undefined, '', '.', 'abc.def', '123.', '.abcd', '123.zz', '123.abc'])(
    'rejects malformed token %j',
    async (token) => {
      expect(await verifySiteAccessToken(token, SECRET, NOW)).toBe(false);
    }
  );
});
