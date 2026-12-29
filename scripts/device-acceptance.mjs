// Local maintainer evidence only; not a cryptographic attestation or a device test.
import { readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = fileURLToPath(new URL('../', import.meta.url));
export const RECORD = resolve(ROOT, '.tmp/buddy-device-acceptance.json');
export const SCHEMA = 'buddy-r3-v1';
export const FEATURES = ['gmail', 'web', 'push', 'briefing', 'calendar', 'jobs', 'voice', 'lockedVoice', 'lockedCalls', 'callerId'];
// null group = required for every release candidate.
export const CASES = [
  ['01', null, 'Backend HTTPS, database, worker readiness and fixture live smoke'],
  ['02', null, 'Text chat, titles, reconnect, restart and authentication'],
  ['03', null, 'Memory/action settings, approvals and account isolation'],
  ['04', 'gmail', 'Secondary-only Gmail OAuth and natural-language summary'],
  ['05', 'web', 'Fresh public web lookup with evidence/source links'],
  ['06', 'push', 'Local notification and actual remote FCM receipt foreground/background/locked'],
  ['07', 'briefing', 'Two briefing times in device timezone, actual alarm, answer, spoken briefing and follow-up'],
  ['08', 'calendar', 'Manual and spoken Calendar event preview, confirmation, timezone and Google event'],
  ['09', 'calendar', 'Actual local event alarm while locked/offline; cancel and delete'],
  ['10', 'jobs', 'Fresh job role/location lookup, real links and scheduled monitor'],
  ['11', 'jobs', 'Synthetic resume tailoring, draft review and no unapproved submission'],
  ['12', 'voice', 'Dictate, speak and send, multi-turn voice, playback and Stop'],
  ['13', 'voice', 'In-chat wake, unrelated speech and navigation cancellation'],
  ['14', 'lockedVoice', 'Basic wake-only locked alert, then unlock-first fallback'],
  ['15', 'lockedVoice', 'Single-utterance wake-prefixed public question plus standalone wake; no-prefix ignored'],
  ['16', 'lockedVoice', 'Screen-off/charging, explicitly armed eight-hour overnight session, battery mode, repeated turns, rearm, timeout and Stop'],
  ['17', 'lockedVoice', 'Permission revocation, session expiry, sign-out, reboot, unplug and no unintended rearm'],
  ['18', 'lockedCalls', 'Exact saved contact, spoken confirmation and native outgoing call while locked'],
  ['19', 'lockedCalls', 'Cancel, expired confirmation, ambiguous contacts, unknown name, unsafe dialing rejected without actual emergency call'],
  ['20', 'lockedCalls', 'Call microphone pause, verified idle and automatic rearm without new lease'],
  ['21', 'lockedCalls', 'Call pause: Stop, expiry, SIM chooser cancellation, network/reset failure and second incoming call'],
  ['22', 'callerId', 'Caller ID role, consenting fixture call/announcement or explicitly disabled fallback'],
  ['23', null, 'With permissions denied, manual chat and original Phone app remain usable'],
  ['24', null, 'Disconnect providers, revoke account, sign out; no stale alarms, pushes or capture'],
  ['25', null, 'Verify production APK excludes replacement-dialer UI and no job auto-submission is advertised'],
  ['26', null, 'Production signing identity, clean upgrade and maintainer review of privacy/configuration'],
  ['27', 'lockedVoice+calendar', 'Locked single-utterance Calendar preview and voice confirmation; actual local alarm; denial/cancel causes no write'],
  ['28', 'lockedVoice+web', 'Locked single-utterance web search, scoped sources and disabled-tool rejection'],
  ['29', 'lockedVoice', 'Locked standalone alarms without Calendar: draft, exact confirmation, ringing after network loss, snooze/dismiss, cancel and permission denial'],
  ['30', 'gmail', 'Historical range longer than one year, consolidated recent/history scans over 25 messages, 60-message extended scheduled digest with separate consent, partial continuation and account binding'],
  ['31', 'briefing', 'Same answered briefing conversation: private local topics, numbered/remaining email and action highlights, optional AI, optional memory and reviewed Calendar/standalone alarm proposals; resume speaking after approval'],
  ['32', 'lockedVoice', 'Repeated native mic interruption and bounded recovery within original consent; no replayed action or unexpected rearm after disarm'], 
];
const sha40 = value => typeof value === 'string' && /^[0-9a-f]{40}$/.test(value);
const sha64 = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const validNote = value => typeof value === 'string' && value.trim().length >= 8 && value.length <= 240 && !/[\r\n]/.test(value);
const ownKeys = (obj, keys) => obj !== null && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).length === keys.length && keys.every(key => Object.hasOwn(obj, key));

export function makeRecord({ commit, apkSha256, version, api, date = new Date().toISOString() }) {
  if (!sha40(commit) || !sha64(apkSha256) || !/^1\.0\.0$/.test(version) || !Number.isInteger(api) || api < 1 || api > 999 ||
      typeof date !== 'string' || !Number.isFinite(Date.parse(date))) throw Error('Invalid physical preflight metadata.');
  return {
    schema: SCHEMA, candidate: { commit, apkSha256, version, api, verifiedAt: date },
    // These are maintainer attestations: the APK check cannot prove source or backend provenance.
    reviewer: { builtFromCandidate: false, backendFromCandidate: false, fixtureOnly: false, reviewedRelease: false },
    features: Object.fromEntries(FEATURES.map(key => [key, true])),
    results: Object.fromEntries(CASES.map(([id]) => [id, { state: 'NOT_RUN', note: '' }]))
  };
}
export function validateRecord(record, expected) {
  const errors = [];
  const need = (ok, error) => { if (!ok) errors.push(error); };
  if (!ownKeys(record, ['schema', 'candidate', 'reviewer', 'features', 'results']) || record.schema !== SCHEMA)
    return ['Missing or unsupported acceptance record. Create a fresh record through installed APK preflight.'];
  const c = record.candidate;
  if (!ownKeys(c, ['commit', 'apkSha256', 'version', 'api', 'verifiedAt'])) return ['Invalid candidate metadata.'];
  need(sha40(c.commit) && c.commit === expected.commit, 'Candidate commit differs from current checkout.');
  need(sha64(c.apkSha256) && c.apkSha256 === expected.apkSha256, 'Candidate APK digest differs from reviewed APK.');
  need(c.version === expected.version && c.version === '1.0.0', 'Candidate Android version differs.');
  need(Number.isInteger(c.api) && c.api > 0 && c.api <= 999 && typeof c.verifiedAt === 'string' &&
    Number.isFinite(Date.parse(c.verifiedAt)) && Date.parse(c.verifiedAt) <= (expected.now ?? Date.now()), 'Invalid physical preflight metadata.');
  const reviewer = ['builtFromCandidate', 'backendFromCandidate', 'fixtureOnly', 'reviewedRelease'];
  need(ownKeys(record.reviewer, reviewer) && reviewer.every(k => record.reviewer[k] === true), 'Maintainer attestations incomplete.');
  if (!ownKeys(record.features, FEATURES) || FEATURES.some(k => typeof record.features[k] !== 'boolean')) return [...errors, 'Feature selections must be explicit booleans.'];
  const f = record.features;
  need(!f.lockedVoice || f.voice, 'Locked voice requires ordinary voice acceptance.');
  need(!f.lockedCalls || f.lockedVoice, 'Locked calls require locked voice acceptance.');
  if (!ownKeys(record.results, CASES.map(([id]) => id))) return [...errors, 'Missing or unknown test rows.'];
  for (const [id, group] of CASES) {
    const enabled = !group || group.split('+').every(key => f[key]);
    const row = record.results[id];
    if (!ownKeys(row, ['state', 'note'])) { errors.push('Row ' + id + ': invalid format.'); continue; }
    // Optional-disabled features must be N/A with an observed fallback, not FAIL/BLOCKED or an invented PASS.
    if (row.state !== (enabled ? 'PASS' : 'N/A') || !validNote(row.note))
      errors.push('Row ' + id + ': expected ' + (enabled ? 'PASS with observed result' : 'N/A with tested fallback'));
  }
  return errors;
}
export function checkoutCommit(root = ROOT) {
  const git = args => {
    const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', timeout: 10_000, windowsHide: true });
    if (r.status !== 0 || r.error) throw Error('Could not read repository state.');
    return r.stdout.trim();
  };
  const commit = git(['rev-parse', 'HEAD']);
  if (!sha40(commit) || git(['status', '--porcelain', '--untracked-files=normal']))
    throw Error('Use a clean candidate checkout. Review/stash your changes privately before testing.');
  return commit;
}
export function saveRecord(record, path = RECORD) {
  mkdirSync(dirname(path), { recursive: true });
  try { writeFileSync(path, JSON.stringify(record, null, 2) + '\n', { flag: 'wx', mode: 0o600 }); }
  catch { throw Error('Acceptance record already exists or cannot be saved. Archive the old record locally; never overwrite evidence.'); }
}
async function hashFile(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
async function main(argv) {
  if (argv.length !== 3 || argv[0] !== 'check' || argv[1] !== '--apk') throw Error('Usage: node scripts/device-acceptance.mjs check --apk <path>');
  const commit = checkoutCommit();
  const expected = { commit, apkSha256: await hashFile(resolve(argv[2])), version: JSON.parse(readFileSync(resolve(ROOT, 'mobile/app.json'), 'utf8')).expo.version };
  let record;
  try { record = JSON.parse(readFileSync(RECORD, 'utf8')); } catch { throw Error('No valid local evidence record. Run installed APK preflight with --record first.'); }
  const errors = validateRecord(record, expected);
  if (errors.length) throw Error(errors.join('\n'));
  console.log('PASS: local R3 acceptance checklist matches this checkout and APK. Maintainer observations are not independently verified.');
  console.log('One device only. No stable release, publication, or default-dialer activation is authorized by this check.');
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => { console.error(error?.code ? 'Local evidence or APK operation failed.' : error.message); process.exitCode = 1; });
}
