/** Chat GIFs may only point at the GIF providers' CDNs (no arbitrary URLs / tracking pixels). */
const ALLOWED_SUFFIXES = ['giphy.com', 'tenor.com', 'klipy.com', 'klipy.co'];

export function isAllowedGifUrl(value: string): boolean {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:') return false;
    const host = url.hostname.toLowerCase();
    return ALLOWED_SUFFIXES.some((s) => host === s || host.endsWith(`.${s}`));
  } catch {
    return false;
  }
}
