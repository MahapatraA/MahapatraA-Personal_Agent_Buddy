// Inspect resolved Expo native metadata without building/signing or using Firebase credentials.
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
const mobile = fileURLToPath(new URL('../mobile/', import.meta.url));
const result = spawnSync(process.execPath, ['node_modules/expo/bin/cli', 'config', '--type', 'introspect', '--json'], {
  cwd: mobile, encoding: 'utf8', timeout: 60000, maxBuffer: 1_000_000,
  env: { ...process.env, CI: 'true', EXPO_NO_DOTENV: '1', EXPO_PUBLIC_API_URL: 'https://buddy.example', BUDDY_FCM_ANDROID_FILE: '', BUDDY_FCM_IOS_FILE: '' }
});
try {
  if (result.status !== 0) throw Error('Expo config introspection failed.');
  const mods = JSON.parse(result.stdout)._internal?.modResults;
  const ios = mods?.ios?.infoPlist;
  const android = mods?.android?.manifest?.manifest;
  const permissions = android?.['uses-permission']?.filter(p => p.$?.['tools:node'] !== 'remove').map(p => p.$?.['android:name']) ?? [];
  if (ios?.NSAppTransportSecurity?.NSAllowsArbitraryLoads !== false || Object.keys(ios.NSAppTransportSecurity.NSExceptionDomains ?? {}).length) throw Error('Unexpected iOS transport exceptions.');
  if (!ios.NSMicrophoneUsageDescription || !ios.NSSpeechRecognitionUsageDescription || !permissions.includes('android.permission.RECORD_AUDIO')) throw Error('Missing native voice permission metadata.');
  if (!permissions.includes('android.permission.READ_CONTACTS')) throw Error('Missing Android contact lookup permission.');
  if (['CALL_PHONE', 'ANSWER_PHONE_CALLS', 'READ_CALL_LOG', 'WRITE_CALL_LOG'].some(name => permissions.includes('android.permission.' + name))) throw Error('Unexpected direct call or call log permission.');
  if (android?.application?.[0]?.$?.['android:allowBackup'] !== 'false') throw Error('Android backups must be disabled.');
  const mainActivity = android?.application?.[0]?.activity?.find(activity => activity.$?.['android:name'] === '.MainActivity');
  if (mainActivity?.$?.['android:windowSoftInputMode'] !== 'adjustResize') throw Error('Android chat requires keyboard resize.');
  if (permissions.includes('android.permission.POST_NOTIFICATIONS') || mods?.ios?.entitlements?.['aps-environment']) throw Error('Unexpected push configuration in credential-free build.');
  const autolink = spawnSync(process.execPath, ['node_modules/expo/bin/autolinking', 'resolve', '--platform', 'android', '--json'], {
    cwd: mobile, encoding: 'utf8', timeout: 60000, maxBuffer: 1_000_000
  });
  if (autolink.status !== 0) throw Error('Android native module resolution failed.');
  const local = JSON.parse(autolink.stdout).modules?.find(module => module.packageName === 'buddy-telephony');
  if (!local?.projects?.some(project => project.modules?.some(module => module.classifier === 'com.mahapatraa.buddy.telephony.BuddyTelephonyModule'))) throw Error('Missing local Android telephony module.');
  const require = createRequire(new URL('../mobile/package.json', import.meta.url));
  const { AndroidConfig } = require('@expo/config-plugins');
  const moduleManifest = await AndroidConfig.Manifest.readAndroidManifestAsync(fileURLToPath(new URL('../mobile/modules/buddy-telephony/android/src/main/AndroidManifest.xml', import.meta.url)));
  const service = moduleManifest.manifest.application?.flatMap(app => app.service ?? []).find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.telephony.BuddyCallScreeningService');
  if (service?.$?.['android:permission'] !== 'android.permission.BIND_SCREENING_SERVICE' || service?.$?.['android:exported'] !== 'true' ||
      !service?.['intent-filter']?.some(filter => filter.action?.some(action => action.$?.['android:name'] === 'android.telecom.CallScreeningService'))) throw Error('Missing protected Android call screening service.');
  const inCall = moduleManifest.manifest.application?.flatMap(app => app.service ?? []).find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.telephony.BuddyInCallService');
  if (inCall?.$?.['android:permission'] !== 'android.permission.BIND_INCALL_SERVICE' ||
      inCall?.$?.['android:enabled'] !== 'false' || inCall?.$?.['android:exported'] !== 'false' ||
      inCall?.['intent-filter']?.length || inCall?.['meta-data']?.length) throw Error('Incomplete phone interface must not expose the InCallService.');
  if (!/internal const val DIALER_UI_READY = false\b/.test(readFileSync(new URL('../mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyInCallService.kt', import.meta.url), 'utf8'))) throw Error('Native dialer activation gate must stay off.');
  if (moduleManifest.manifest['uses-permission']?.length) throw Error('Unexpected permissions in local telephony module.');
  console.log('Native config metadata, protected screening service, disabled dialer service and Android autolinking checks passed (not a native build or device test).');
} catch (error) {
  console.error(error.message); process.exitCode = 1;
}
