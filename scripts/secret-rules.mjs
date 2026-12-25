// Heuristic screening only: no claim that these patterns detect every credential.
import { basename } from 'node:path';

const signatures = {
  'private-key': /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED |DSA )?PRIVATE KEY-----/,
  'github-token': /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/,
  'aws-access-key': /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  'google-api-key': /\bAIza[A-Za-z0-9_-]{35}\b/,
  'google-oauth-secret': /\bGOCSPX-[A-Za-z0-9_-]{20,}\b/,
  'google-refresh-token': /\b1\/\/[A-Za-z0-9_-]{35,}\b/,
  'model-api-key': /\bsk-(?:proj-|ant-api\d+-)?[A-Za-z0-9_-]{32,}\b/,
  'slack-token': /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
  'stripe-live-key': /\b(?:sk|rk)_live_[A-Za-z0-9]{16,}\b/,
  'bearer-jwt': /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{20,}\b/
};
export const maxBlobBytes = 5_000_000;

export function filenameRules(path) {
  const name = basename(path);
  if (/^(?:\.env(?:\..*)?)$/i.test(name) && name !== '.env.example') return ['credential-filename'];
  if (/^(?:google-services\.json|GoogleService-Info\.plist|.*(?:service-account|firebase-adminsdk).*\.json|.*\.(?:pem|key|p8|p12|pfx|jks|keystore|mobileprovision))$/i.test(name)) return ['credential-filename'];
  return [];
}

export function contentRules(data) {
  if (data.length > maxBlobBytes) return ['unreviewed-oversize'];
  if (data.includes(0)) return ['unreviewed-binary'];
  const text = data.toString('utf8');
  if (text.includes('\uFFFD')) return ['unreviewed-non-utf8'];
  return Object.entries(signatures).filter(([, pattern]) => pattern.test(text)).map(([rule]) => rule);
}
