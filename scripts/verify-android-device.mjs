// Read-only preflight for an assembled Buddy release APK and an explicitly
// connected Android device. No installation, permissions, logs, or account data.
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { resolve, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkoutCommit, makeRecord, saveRecord } from './device-acceptance.mjs';

const PACKAGE = 'com.mahapatraa.buddy';
const ASSISTANT = PACKAGE + '.assistant.';
const PHONE = PACKAGE + '.telephony.';
const requireThat = (condition, message) => { if (!condition) throw new Error(message); };
const forbiddenPermissions = ['ANSWER_PHONE_CALLS', 'READ_CALL_LOG', 'WRITE_CALL_LOG', 'USE_EXACT_ALARM'];
const requiredPermissions = ['CALL_PHONE', 'READ_PHONE_STATE', 'READ_CONTACTS', 'RECORD_AUDIO', 'POST_NOTIFICATIONS', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MICROPHONE', 'WAKE_LOCK', 'SCHEDULE_EXACT_ALARM', 'USE_FULL_SCREEN_INTENT'];

export function inspectBadging(raw, expectedVersion, { dialerCandidate = false } = {}) {
  const pkg = raw.match(/^package: name='([^']+)' versionCode='(\d+)' versionName='([^']+)'/m);
  requireThat(pkg?.[1] === PACKAGE && pkg[3] === expectedVersion && Number(pkg[2]) > 0, 'APK package/version does not match Buddy release metadata.');
  requireThat(!/^application-debuggable\b/m.test(raw), 'APK is debuggable; expected a release build.');
  requireThat(/^launchable-activity: name='[^']+'/m.test(raw), 'APK has no launchable activity.');
  const permissions = new Set([...raw.matchAll(/^uses-permission(?:-sdk-\d+)?: name='([^']+)'/gm)].map(m => m[1]));
  for (const permission of forbiddenPermissions) if (!(dialerCandidate && permission === 'READ_CALL_LOG')) requireThat(!permissions.has('android.permission.' + permission), 'APK exposes a forbidden release permission: ' + permission);
  if (dialerCandidate) requireThat(permissions.has('android.permission.READ_CALL_LOG'), 'Candidate missing gated call history permission.');
  for (const permission of requiredPermissions) requireThat(permissions.has('android.permission.' + permission), 'APK is missing a required Buddy permission: ' + permission);
  return { version: pkg[3], versionCode: pkg[2] };
}

// aapt2 xmltree displays the binary manifest with E: element and A: attribute
// lines. Only attributes before the first nested element belong to a component.
export function inspectManifest(raw, { dialerCandidate = false } = {}) {
  const components = new Map();
  let current;
  for (const line of raw.split(/\r?\n/)) {
    const element = line.match(/^\s*E:\s+(\S+)/);
    if (element) {
      if (current?.attrs.name) {
        requireThat(!components.has(current.attrs.name), 'Duplicate APK component.');
        components.set(current.attrs.name, current);
      }
      current = ['activity', 'service', 'receiver'].includes(element[1]) ? { type: element[1], attrs: {} } : undefined;
      continue;
    }
    const attr = line.match(/^\s*A:\s+\S*android:(\w+)(?:\([^)]*\))?=(.+)$/);
    if (!current || !attr) continue;
    const value = attr[2].trim();
    current.attrs[attr[1]] = value.startsWith('"') ? value.match(/^"([^"]*)"/)?.[1] : value;
  }
  if (current?.attrs.name) {
    requireThat(!components.has(current.attrs.name), 'Duplicate APK component.');
    components.set(current.attrs.name, current);
  }
  const falseValue = value => value === 'false' || /^(?:\(type 0x12\))?0x0+$/i.test(value ?? '');
  const trueValue = value => value === 'true' || /^(?:\(type 0x12\))?0x(?:f{8}|0*1)$/i.test(value ?? '');
  const component = (name, type) => {
    const found = components.get(name);
    requireThat(found?.type === type, 'APK missing native component: ' + name.split('.').at(-1));
    return found.attrs;
  };
  const privateComponent = (name, type) => {
    const attrs = component(name, type);
    requireThat(falseValue(attrs.exported), 'APK unexpectedly exports: ' + name.split('.').at(-1));
    return attrs;
  };
  const wake = privateComponent(ASSISTANT + 'BuddyHandsFreeWakeService', 'service');
  requireThat(wake.foregroundServiceType === 'microphone' || /^(?:\(type 0x[0-9a-f]+\))?0x0*80$/i.test(wake.foregroundServiceType ?? ''), 'APK wake service is not microphone-only.');
  for (const name of ['BuddyPrivateVoiceEntryActivity', 'BuddyWakeEntryActivity', 'BuddyBriefingAlarmActivity', 'BuddyEventAlarmActivity', 'BuddyTileEntryActivity']) privateComponent(ASSISTANT + name, 'activity');
  for (const name of ['BuddyBriefingAlarmReceiver', 'BuddyEventAlarmReceiver']) privateComponent(ASSISTANT + name, 'receiver');
  for (const name of ['BuddyVoiceInteractionService', 'BuddyVoiceInteractionSessionService']) {
    const voice = component(ASSISTANT + name, 'service');
    requireThat(trueValue(voice.exported) && voice.permission === 'android.permission.BIND_VOICE_INTERACTION', 'APK voice interaction service is not system protected.');
  }
  const watch = component(ASSISTANT + 'BuddyCalendarAlarmWatchJob', 'service');
  requireThat(trueValue(watch.exported) && watch.permission === 'android.permission.BIND_JOB_SERVICE' &&
    !trueValue(watch.directBootAware) && !watch.foregroundServiceType, 'APK Calendar background job is not system protected.');
  const screening = component(PHONE + 'BuddyCallScreeningService', 'service');
  requireThat(trueValue(screening.exported) && screening.permission === 'android.permission.BIND_SCREENING_SERVICE', 'APK screening service is not protected.');
  const phone = component(PHONE + 'BuddyInCallService', 'service');
  requireThat(phone.permission === 'android.permission.BIND_INCALL_SERVICE', 'APK in-call service is not protected.');
  if (dialerCandidate) {
    requireThat(trueValue(phone.enabled) && trueValue(phone.exported), 'Candidate has no enabled protected dialer service.');
    requireThat(trueValue(component(PHONE + 'BuddyDialerActivity', 'activity').exported), 'Candidate has no exported dial activity.');
    privateComponent(PHONE + 'BuddyCallActivity', 'activity');
    privateComponent(PHONE + 'BuddyCallActionReceiver', 'receiver');
  } else {
    requireThat(falseValue(phone.enabled) && falseValue(phone.exported), 'Ordinary APK enables replacement dialer.');
    for (const name of ['BuddyDialerActivity', 'BuddyCallActivity', 'BuddyCallActionReceiver']) requireThat(!components.has(PHONE + name), 'Ordinary APK contains phone candidate UI.');
  }
}

export function selectDevice(raw) {
  const devices = raw.split(/\r?\n/).map(line => line.match(/^([^\s]+)\s+device(?:\s|$)/)).filter(Boolean);
  requireThat(devices.length === 1, 'Connect exactly one authorized Android device (adb devices). Offline/unauthorized devices do not count.');
  return devices[0][1];
}

export function installedApkPath(raw) {
  const lines = raw.trim().split(/\r?\n/);
  requireThat(lines.length === 1 && /^package:\/[^\r\n]+\.apk$/.test(lines[0]), 'Expected one installed Buddy APK; app is missing or installed as split APKs.');
  return lines[0].slice('package:'.length);
}

function command(exe, args, label, timeout = 45_000) {
  const result = spawnSync(exe, args, { encoding: 'utf8', timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true });
  requireThat(!result.error && result.status === 0, label + ' failed. Check SDK, device connection and APK; raw command output intentionally omitted.');
  return result.stdout;
}
export async function sha256(path) {
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest('hex');
}
export async function assertInstalledMatches(path, expectedDigest) {
  requireThat(await sha256(path) === expectedDigest, 'Installed APK differs from the selected APK. Install the intended build and retry; do not delete data to force an upgrade.');
}
function argsFrom(argv) {
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i];
    requireThat(['--apk', '--sdk', '--build-tools', '--apk-only', '--record', '--dialer-candidate'].includes(flag) && !Object.hasOwn(options, flag), 'Invalid or repeated argument.');
    if (flag === '--apk-only' || flag === '--record' || flag === '--dialer-candidate') options[flag] = true;
    else {
      const value = argv[++i];
      requireThat(value && !value.startsWith('--'), 'Missing argument value.');
      options[flag] = value;
    }
  }
  requireThat(options['--apk'], 'Usage: node scripts/verify-android-device.mjs --apk <path> [--sdk <path>] [--build-tools <version>] [--apk-only | --record]');
  requireThat(!(options['--record'] && options['--apk-only']), 'Recording requires actual installed-byte verification, not --apk-only.');
  requireThat(!(options['--record'] && options['--dialer-candidate']), 'Phone candidate cannot satisfy the ordinary release record.');
  return options;
}
function findTools(options) {
  const sdk = options['--sdk'] || process.env.ANDROID_HOME || process.env.ANDROID_SDK_ROOT ||
    (process.platform === 'win32' && process.env.LOCALAPPDATA ? join(process.env.LOCALAPPDATA, 'Android', 'Sdk') : '');
  requireThat(sdk && existsSync(join(sdk, 'build-tools')), 'Android SDK not found. Pass --sdk with the SDK directory.');
  const suffix = process.platform === 'win32' ? '.exe' : '';
  const base = join(sdk, 'build-tools');
  const usable = version => /^\d+\.\d+\.\d+$/.test(version) && existsSync(join(base, version, 'aapt2' + suffix)) && existsSync(join(base, version, 'lib', 'apksigner.jar'));
  const version = options['--build-tools'] || readdirSync(base).filter(usable).sort((a, b) => b.localeCompare(a, undefined, { numeric: true }))[0];
  requireThat(version && usable(version), 'Install Android build-tools with aapt2 and apksigner.');
  const java = process.env.JAVA_HOME ? join(process.env.JAVA_HOME, 'bin', 'java' + suffix) : 'java' + suffix;
  return { java, signer: join(base, version, 'lib', 'apksigner.jar'), aapt: join(base, version, 'aapt2' + suffix), adb: join(sdk, 'platform-tools', 'adb' + suffix) };
}

async function main(argv) {
  const options = argsFrom(argv);
  const commit = options['--record'] ? checkoutCommit() : null;
  const apk = resolve(options['--apk']);
  requireThat(existsSync(apk) && statSync(apk).isFile() && apk.toLowerCase().endsWith('.apk'), 'APK file not found.');
  const tools = findTools(options);
  const expected = JSON.parse(readFileSync(new URL('../mobile/app.json', import.meta.url), 'utf8')).expo.version;
  command(tools.java, ['-jar', tools.signer, 'verify', '--verbose', apk], 'APK signature verification');
  const meta = inspectBadging(command(tools.aapt, ['dump', 'badging', apk], 'APK badging'), expected, { dialerCandidate: !!options['--dialer-candidate'] });
  inspectManifest(command(tools.aapt, ['dump', 'xmltree', '--file', 'AndroidManifest.xml', apk], 'APK manifest'), { dialerCandidate: !!options['--dialer-candidate'] });
  if (options['--dialer-candidate']) console.log('Controlled phone candidate only; not ordinary V1 release evidence.');
  const digest = await sha256(apk);
  console.log('PASS: APK signature, package/version, release manifest and native component safety.');
  console.log('Version: ' + meta.version + ' (code ' + meta.versionCode + ')');
  console.log('APK SHA-256: ' + digest);
  if (options['--apk-only']) {
    console.log('APK-only preflight; no physical device or live provider tested.');
    return;
  }
  requireThat(existsSync(tools.adb), 'Android platform-tools (adb) not found.');
  const serial = selectDevice(command(tools.adb, ['devices'], 'Device discovery'));
  const adb = (args, label, timeout) => command(tools.adb, ['-s', serial, ...args], label, timeout);
  const api = adb(['shell', 'getprop', 'ro.build.version.sdk'], 'Android API level').trim();
  requireThat(/^\d{1,3}$/.test(api), 'Android API level could not be determined.');
  requireThat(adb(['shell', 'getprop', 'ro.kernel.qemu'], 'Device class').trim() !== '1' &&
    adb(['shell', 'getprop', 'ro.boot.qemu'], 'Device class').trim() !== '1', 'Emulator detected; physical-device gate remains pending.');
  const installed = installedApkPath(adb(['shell', 'pm', 'path', PACKAGE], 'Installed package lookup'));
  const temp = mkdtempSync(join(tmpdir(), 'buddy-apk-'));
  try {
    const copy = join(temp, 'installed.apk');
    adb(['pull', installed, copy], 'Read installed Buddy APK', 180_000);
    await assertInstalledMatches(copy, digest);
    console.log('PASS: connected non-emulator device reports Android API ' + api + '; installed APK bytes match.');
  } finally { rmSync(temp, { recursive: true, force: true }); }
  if (commit) {
    requireThat(checkoutCommit() === commit && await sha256(apk) === digest, 'Candidate changed during preflight.');
    saveRecord(makeRecord({ commit, apkSha256: digest, version: meta.version, api: Number(api) }));
    console.log('Created ignored local record .tmp/buddy-device-acceptance.json; all functional rows are NOT_RUN.');
  }
  console.log('Preflight only. Complete V1_DEVICE_ACCEPTANCE.md for functional device/live integration evidence.');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    // Expected failures have curated messages; unexpected I/O errors may contain
    // private device paths, so avoid dumping error objects or command output.
    console.error('FAIL: ' + (error?.code ? 'Local tool or file operation failed.' : error.message));
    process.exitCode = 1;
  });
}
