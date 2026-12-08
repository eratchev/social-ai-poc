import { describe, it, expect } from 'vitest';
import { isAllowedCloudinaryUrl } from './cloudinary-url';

const CLOUD = 'my-cloud';

describe('isAllowedCloudinaryUrl', () => {
  it('accepts an https delivery URL for the configured cloud', () => {
    expect(
      isAllowedCloudinaryUrl('https://res.cloudinary.com/my-cloud/image/upload/v1/a/b.jpg', CLOUD)
    ).toBe(true);
  });

  it.each([
    ['another cloud', 'https://res.cloudinary.com/other-cloud/image/upload/a.jpg'],
    ['cloud name prefix only', 'https://res.cloudinary.com/my-cloud-evil/image/upload/a.jpg'],
    ['plain http', 'http://res.cloudinary.com/my-cloud/image/upload/a.jpg'],
    ['foreign host', 'https://example.com/my-cloud/image/upload/a.jpg'],
    ['lookalike host', 'https://res.cloudinary.com.evil.com/my-cloud/a.jpg'],
    ['credentials in URL', 'https://user:pass@res.cloudinary.com/my-cloud/a.jpg'],
    ['explicit port', 'https://res.cloudinary.com:8443/my-cloud/a.jpg'],
    ['internal address', 'http://169.254.169.254/latest/meta-data/'],
    ['not a URL', 'not a url'],
    ['empty string', ''],
  ])('rejects %s', (_label, url) => {
    expect(isAllowedCloudinaryUrl(url, CLOUD)).toBe(false);
  });

  it('rejects everything when the cloud name is not configured', () => {
    expect(
      isAllowedCloudinaryUrl('https://res.cloudinary.com/my-cloud/image/upload/a.jpg', undefined)
    ).toBe(false);
  });
});
