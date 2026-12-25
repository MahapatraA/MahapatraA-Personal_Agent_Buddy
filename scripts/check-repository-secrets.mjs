// A small, deterministic guard for accidental commits, not a full secrets scanner.
import { execFileSync } from 'node:child_process';
import { readFileSync, lstatSync } from 'node:fs';
import { basename, resolve, relative } from 'node:path';

const root = execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
const files = execFileSync('git', ['ls-files', '-z'], { cwd: root }).toString().split('\0').filter(Boolean);
const suspiciousNames = /^(?:\.env(?:\..*)?|google-services\.json|GoogleService-Info\.plist|.*\.(?:pem|key|p12|pfx|jks|keystore))$/i;
const signatures = [
  /-----BEGIN (?:RSA |EC |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})\b/,
  /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/,
  /\bAIza[A-Za-z0-9_-]{35}\b/,
  /\bsk-(?:proj-)?[A-Za-z0-9_-]{32,}\b/
];
const found = [];
for (const file of files) {
  const name = basename(file);
  if (suspiciousNames.test(name) && name !== '.env.example') { found.push(file); continue; }
  const path = resolve(root, file);
  if (file === 'scripts/check-repository-secrets.mjs' || relative(root, path).startsWith('..')) continue;
  let data;
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size > 5_000_000) continue;
    data = readFileSync(path);
  } catch { continue; }
  if (data.includes(0)) continue;
  if (signatures.some(pattern => pattern.test(data.toString('utf8')))) found.push(file);
}
if (found.length) {
  console.error('Possible secret material in tracked files (values suppressed):');
  for (const file of found) console.error(JSON.stringify(file));
  process.exitCode = 1;
} else console.log('Tracked-file secret guard passed.');
