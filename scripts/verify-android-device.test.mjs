import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { inspectBadging, inspectManifest, selectDevice, installedApkPath, sha256, assertInstalledMatches } from './verify-android-device.mjs';

const permissions = ['CALL_PHONE', 'READ_PHONE_STATE', 'READ_CONTACTS', 'RECORD_AUDIO', 'POST_NOTIFICATIONS', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MICROPHONE', 'WAKE_LOCK', 'SCHEDULE_EXACT_ALARM', 'USE_FULL_SCREEN_INTENT'];
const badging = [
  "package: name='com.mahapatraa.buddy' versionCode='1' versionName='1.0.0'",
  "launchable-activity: name='com.mahapatraa.buddy.MainActivity'",
  ...permissions.map(p => "uses-permission: name='android.permission." + p + "'"),
].join('\n');
const assistant = 'com.mahapatraa.buddy.assistant.', phone = 'com.mahapatraa.buddy.telephony.';
const attribute = (name, value) => '      A: http://schemas.android.com/apk/res/android:' + name + '(0x01010000)=' + value;
const entry = (type, name, fields) => ['    E: ' + type + ' (line=123)', attribute('name', '"' + name + '" (Raw: "' + name + '")'), ...Object.entries(fields).map(([key, value]) => attribute(key, value))].join('\n');
const manifest = [
  'E: manifest (line=1)',
  '  E: application (line=9)',
  entry('service', assistant + 'BuddyCalendarAlarmWatchJob', { exported: 'true', permission: '"android.permission.BIND_JOB_SERVICE"' }),
  entry('service', assistant + 'BuddyHandsFreeWakeService', { exported: 'false', foregroundServiceType: '(type 0x11)0x80' }),
  ...['BuddyPrivateVoiceEntryActivity', 'BuddyWakeEntryActivity', 'BuddyBriefingAlarmActivity', 'BuddyEventAlarmActivity', 'BuddyTileEntryActivity'].map(name => entry('activity', assistant + name, { exported: '(type 0x12)0x0' })),
  ...['BuddyBriefingAlarmReceiver', 'BuddyEventAlarmReceiver'].map(name => entry('receiver', assistant + name, { exported: 'false' })),
  ...['BuddyVoiceInteractionService', 'BuddyVoiceInteractionSessionService'].map(name => entry('service', assistant + name, { exported: 'true', permission: '"android.permission.BIND_VOICE_INTERACTION"' })),
  entry('service', phone + 'BuddyCallScreeningService', { exported: '(type 0x12)0xffffffff', permission: '"android.permission.BIND_SCREENING_SERVICE"' }),
  '      E: intent-filter (line=124)',
  '        E: action (line=125)',
  attribute('name', '"android.telecom.CallScreeningService"'),
  entry('service', phone + 'BuddyInCallService', { enabled: 'false', exported: 'false', permission: '"android.permission.BIND_INCALL_SERVICE"' })
].join('\n');

test('valid release badging and actual binary manifest components pass', () => {
  assert.deepEqual(inspectBadging(badging, '1.0.0'), { version: '1.0.0', versionCode: '1' });
  assert.doesNotThrow(() => inspectManifest(manifest));
});
test('wrong version/package/debug permissions or incomplete build fail', () => {
  for (const invalid of [
    badging.replace('1.0.0', '0.9.0'),
    badging.replace('com.mahapatraa.buddy', 'com.other.app'),
    badging + '\napplication-debuggable',
    badging + "\nuses-permission: name='android.permission.ANSWER_PHONE_CALLS'",
    badging.replace("uses-permission: name='android.permission.FOREGROUND_SERVICE_MICROPHONE'", ''),
  ]) assert.throws(() => inspectBadging(invalid, '1.0.0'));
});
test('wake exported or wrong FGS type, missing alarm and enabled debug dialer fail', () => {
  for (const invalid of [
    manifest.replace('=false', '=true'),
    manifest.replace('0x80', '0x40'),
    manifest.replace('BuddyPrivateVoiceEntryActivity', 'OtherActivity'),
    manifest.replace('android.permission.BIND_VOICE_INTERACTION', 'android.permission.RECORD_AUDIO'),
    manifest.replace('android.permission.BIND_JOB_SERVICE', 'android.permission.RECORD_AUDIO'),
    manifest.replace('BuddyEventAlarmReceiver', 'OtherReceiver'),
    manifest.replace(attribute('enabled', 'false'), attribute('enabled', 'true')),
    manifest + '\n' + entry('activity', phone + 'BuddyDialerActivity', { exported: 'true' }),
  ]) assert.throws(() => inspectManifest(invalid));
});
test('phone candidate is separately verified and never passes the ordinary release check', () => {
  const candidate = manifest.replace(entry('service', phone + 'BuddyInCallService', { enabled: 'false', exported: 'false', permission: '"android.permission.BIND_INCALL_SERVICE"' }),
    entry('service', phone + 'BuddyInCallService', { enabled: 'true', exported: 'true', permission: '"android.permission.BIND_INCALL_SERVICE"' })) +
    '\n' + entry('activity', phone + 'BuddyDialerActivity', { exported: 'true' }) +
    '\n' + entry('activity', phone + 'BuddyCallActivity', { exported: 'false' }) +
    '\n' + entry('receiver', phone + 'BuddyCallActionReceiver', { exported: 'false' });
  assert.doesNotThrow(() => inspectManifest(candidate, { dialerCandidate: true }));
  assert.throws(() => inspectManifest(candidate));
  assert.throws(() => inspectManifest(manifest, { dialerCandidate: true }));
  assert.throws(() => inspectManifest(candidate.replace('BIND_INCALL_SERVICE', 'READ_CONTACTS'), { dialerCandidate: true }));
  assert.throws(() => inspectManifest(candidate.replace('BuddyCallActionReceiver', 'OtherReceiver'), { dialerCandidate: true }));
});
test('one authorized device only; reject multiple, missing and unauthorized', () => {
  assert.equal(selectDevice('List of devices attached\r\nfixture_device\tdevice\r\n'), 'fixture_device');
  for (const invalid of ['List of devices attached\n', 'fixture_device\tunauthorized\n', 'one\tdevice\ntwo\tdevice\n']) {
    assert.throws(() => selectDevice(invalid));
  }
});
test('single installed base APK only; no guessed paths or split APKs', () => {
  assert.equal(installedApkPath('package:/data/app/fixture/base.apk\r\n'), '/data/app/fixture/base.apk');
  for (const invalid of ['', 'package:/data/app/base.apk\npackage:/data/app/split_config.apk', 'not a path']) assert.throws(() => installedApkPath(invalid));
});

test('matching bytes pass and same-size changed APK fails', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'buddy-apk-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const original = join(dir, 'original.apk'), installed = join(dir, 'installed.apk');
  writeFileSync(original, 'fixture-a');
  writeFileSync(installed, 'fixture-a');
  const digest = await sha256(original);
  await assertInstalledMatches(installed, digest);
  writeFileSync(installed, 'fixture-b');
  await assert.rejects(assertInstalledMatches(installed, digest), /Installed APK differs/);
});

test('call log permission is permitted only for the explicitly verified phone candidate',()=>{
  const log=badging+"\nuses-permission: name='android.permission.READ_CALL_LOG'";
  assert.throws(()=>inspectBadging(log,'1.0.0'));
  assert.throws(()=>inspectBadging(badging,'1.0.0',{dialerCandidate:true}));
  assert.doesNotThrow(()=>inspectBadging(log,'1.0.0',{dialerCandidate:true}));
  assert.throws(()=>inspectBadging(log+"\nuses-permission: name='android.permission.WRITE_CALL_LOG'",'1.0.0',{dialerCandidate:true}));
});
