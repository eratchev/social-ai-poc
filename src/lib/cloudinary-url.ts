const CLOUDINARY_HOST = 'res.cloudinary.com';

/**
 * True only for https delivery URLs on our own Cloudinary cloud.
 * Photo URLs are fetched server-side and forwarded to AI providers, so any
 * client-supplied URL must pass this check to rule out SSRF.
 */
export function isAllowedCloudinaryUrl(
  raw: string,
  cloudName: string | undefined = process.env.CLOUDINARY_CLOUD_NAME
): boolean {
  if (!cloudName) return false;

  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }

  return (
    url.protocol === 'https:' &&
    url.hostname === CLOUDINARY_HOST &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    url.pathname.startsWith(`/${cloudName}/`)
  );
}
