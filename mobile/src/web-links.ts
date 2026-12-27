// HTTPS public-domain links ONLY. Never fetched by Buddy; browser opening requires a tap.
export function publicWebUrl(value: string): string | null {
  if (value.length > 1000 || !/^https:\/\//i.test(value) || /[\s\\\p{Cc}\p{Cf}]/u.test(value)) return null;
  try {
    const url = new URL(value);
    const host = url.hostname.toLowerCase();
    if (url.protocol !== 'https:' || url.username || url.password || url.port ||
        !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(host) ||
        /(?:^|\.)(?:localhost|local|internal|lan|test|example|invalid|onion|home|corp|arpa)$/.test(host) ||
        host.split('.').some(part => part.startsWith('xn--'))) return null;
    url.hash = '';
    return url.href.length <= 1000 ? url.href : null;
  } catch { return null; }
}
