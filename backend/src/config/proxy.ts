import { isIP } from 'node:net';

/** Trust only the configured reverse proxy address, never arbitrary forwarding headers. */
export function trustedProxy(source: NodeJS.ProcessEnv = process.env): false | string {
  const ip = source.TRUST_PROXY_IP;
  if (!ip) return false;
  if (!isIP(ip)) throw new Error('TRUST_PROXY_IP must be a single IP address.');
  return ip;
}
