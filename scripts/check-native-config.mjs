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
  if (!['CALL_PHONE', 'READ_PHONE_STATE'].every(name => permissions.includes('android.permission.' + name))) throw Error('Missing opted-in locked outgoing call permissions.');
  if (['ANSWER_PHONE_CALLS', 'READ_CALL_LOG', 'WRITE_CALL_LOG'].some(name => permissions.includes('android.permission.' + name))) throw Error('Unexpected incoming-call or call log permission.');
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
  const gradle = readFileSync(new URL('../mobile/modules/buddy-telephony/android/build.gradle', import.meta.url), 'utf8');
  const callSource = readFileSync(new URL('../mobile/modules/buddy-telephony/android/src/main/java/com/mahapatraa/buddy/telephony/BuddyInCallService.kt', import.meta.url), 'utf8');
  if (!/release\s*\{\s*buildConfigField 'boolean', 'BUDDY_DIALER_PREVIEW', dialerCandidate\.toString\(\)/.test(gradle) ||
      !/providers\.gradleProperty\('buddyDialerPreview'\)\.orNull == 'true'/.test(gradle) ||
      !gradle.includes("sourceSets.debug.manifest.srcFile 'src/dialerPreview/AndroidManifest.xml'") ||
      !/providers\.gradleProperty\('buddyDialerCandidate'\)\.orNull == 'true'/.test(gradle) ||
      !gradle.includes("sourceSets.release.manifest.srcFile 'src/dialerPreview/AndroidManifest.xml'") ||
      !callSource.includes('get() = BuildConfig.BUDDY_DIALER_PREVIEW')) throw Error('Native dialer preview and release candidate must be explicitly opt-in.');
  const preview = (await AndroidConfig.Manifest.readAndroidManifestAsync(fileURLToPath(new URL('../mobile/modules/buddy-telephony/android/src/dialerPreview/AndroidManifest.xml', import.meta.url)))).manifest;
  const previewApp = preview.application?.[0];
  const previewService = previewApp?.service?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.telephony.BuddyInCallService');
  if (previewService?.$?.['android:enabled'] !== 'true' || previewService?.$?.['android:exported'] !== 'true' ||
      previewService?.$?.['android:permission'] !== 'android.permission.BIND_INCALL_SERVICE' ||
      !previewService?.['meta-data']?.some(item => item.$?.['android:name'] === 'android.telecom.IN_CALL_SERVICE_UI' && item.$?.['android:value'] === 'true') ||
      !previewService?.['intent-filter']?.some(filter => filter.action?.some(action => action.$?.['android:name'] === 'android.telecom.InCallService'))) throw Error('Debug dialer service declaration invalid.');
  const dial = previewApp?.activity?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.telephony.BuddyDialerActivity');
  if (dial?.$?.['android:exported'] !== 'true' || !dial?.['intent-filter']?.some(filter => filter.action?.some(action => action.$?.['android:name'] === 'android.intent.action.DIAL') && !filter.data) ||
      !dial?.['intent-filter']?.some(filter => filter.action?.some(action => action.$?.['android:name'] === 'android.intent.action.DIAL') && filter.data?.some(item => item.$?.['android:scheme'] === 'tel'))) throw Error('Debug dialer must handle ACTION_DIAL with and without tel URI.');
  for (const [component, name] of [[previewApp?.activity, 'BuddyCallActivity'], [previewApp?.receiver, 'BuddyCallActionReceiver']]) {
    if (!component?.some(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.telephony.' + name && item.$?.['android:exported'] === 'false')) throw Error('Debug call surface must be private.');
  }
  const previewPermissions = (preview['uses-permission'] ?? []).map(item => item.$?.['android:name']).sort();
  if (JSON.stringify(previewPermissions) !== JSON.stringify(['CALL_PHONE', 'POST_NOTIFICATIONS', 'READ_PHONE_STATE', 'USE_FULL_SCREEN_INTENT'].map(name => 'android.permission.' + name).sort())) throw Error('Unexpected debug phone permissions.');

  if (moduleManifest.manifest['uses-permission']?.length) throw Error('Unexpected permissions in local telephony module.');
  const assistant = JSON.parse(autolink.stdout).modules?.find(module => module.packageName === 'buddy-assistant');
  if (!assistant?.projects?.some(project => project.modules?.some(module => module.classifier === 'com.mahapatraa.buddy.assistant.BuddyAssistantModule'))) throw Error('Missing local Android assistant module.');
  const assistantManifest = (await AndroidConfig.Manifest.readAndroidManifestAsync(fileURLToPath(new URL('../mobile/modules/buddy-assistant/android/src/main/AndroidManifest.xml', import.meta.url)))).manifest;
  const assistantApp = assistantManifest.application?.[0];
  const entry = assistantApp?.activity?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.assistant.BuddyAssistActivity');
  const tileEntry = assistantApp?.activity?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.assistant.BuddyTileEntryActivity');
  const tile = assistantApp?.service?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.assistant.BuddyAssistantTile');
  const alarm = assistantApp?.activity?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.assistant.BuddyBriefingAlarmActivity');
  const alarmReceiver = assistantApp?.receiver?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.assistant.BuddyBriefingAlarmReceiver');
  const eventAlarm = assistantApp?.activity?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.assistant.BuddyEventAlarmActivity');
  const eventReceiver = assistantApp?.receiver?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.assistant.BuddyEventAlarmReceiver');
  const eventReceiverActions = (eventReceiver?.['intent-filter'] ?? []).flatMap(filter => (filter.action ?? []).map(action => action.$?.['android:name'])).sort();
  // Opt-in alarms and the bounded wake microphone service; no exported wake entry.
  const wakeService = assistantApp?.service?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.assistant.BuddyHandsFreeWakeService');
  const wakeEntry = assistantApp?.activity?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.assistant.BuddyWakeEntryActivity');
  const privateVoice = assistantApp?.activity?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.assistant.BuddyPrivateVoiceEntryActivity');
  const voice = assistantApp?.service?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.assistant.BuddyVoiceInteractionService');
  const session = assistantApp?.service?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.assistant.BuddyVoiceInteractionSessionService');
  const watch = assistantApp?.service?.find(item => item.$?.['android:name'] === 'com.mahapatraa.buddy.assistant.BuddyCalendarAlarmWatchJob');
  const assistantPermissions = (assistantManifest['uses-permission'] ?? []).map(item => item.$?.['android:name']).sort();
  const expectedAlarmPermissions = ['POST_NOTIFICATIONS', 'RECEIVE_BOOT_COMPLETED', 'SCHEDULE_EXACT_ALARM', 'USE_FULL_SCREEN_INTENT', 'RECORD_AUDIO', 'FOREGROUND_SERVICE', 'FOREGROUND_SERVICE_MICROPHONE', 'WAKE_LOCK', 'INTERNET', 'ACCESS_NETWORK_STATE'].map(name => 'android.permission.' + name).sort();
  const receiverActions = (alarmReceiver?.['intent-filter'] ?? []).flatMap(filter => (filter.action ?? []).map(action => action.$?.['android:name'])).sort();
  const expectedReceiverActions = ['android.intent.action.BOOT_COMPLETED', 'android.intent.action.MY_PACKAGE_REPLACED', 'android.intent.action.TIME_SET', 'android.intent.action.TIMEZONE_CHANGED', 'android.app.action.SCHEDULE_EXACT_ALARM_PERMISSION_STATE_CHANGED'].sort();
  if (JSON.stringify(assistantPermissions) !== JSON.stringify(expectedAlarmPermissions) ||
      alarm?.$?.['android:exported'] !== 'false' || alarm?.['intent-filter']?.length ||
      alarmReceiver?.$?.['android:exported'] !== 'false' ||
      JSON.stringify(receiverActions) !== JSON.stringify(expectedReceiverActions) ||
      eventAlarm?.$?.['android:exported'] !== 'false' || eventAlarm?.['intent-filter']?.length ||
      eventReceiver?.$?.['android:exported'] !== 'false' || JSON.stringify(eventReceiverActions) !== JSON.stringify(expectedReceiverActions) ||
      privateVoice?.$?.['android:exported'] !== 'false' || privateVoice?.['intent-filter']?.length ||
      privateVoice?.$?.['android:showWhenLocked'] === 'true' ||
      assistantApp?.activity?.length !== 6 || assistantApp?.receiver?.length !== 2) throw Error('Unexpected briefing alarm permissions or public components.');
  if (entry?.$?.['android:exported'] !== 'true' || !entry['intent-filter']?.some(filter => filter.action?.some(action => action.$?.['android:name'] === 'android.intent.action.ASSIST')) ||
      tileEntry?.$?.['android:exported'] !== 'false' || tile?.$?.['android:exported'] !== 'true' ||
      tile?.$?.['android:permission'] !== 'android.permission.BIND_QUICK_SETTINGS_TILE' ||
      !tile?.['intent-filter']?.some(filter => filter.action?.some(action => action.$?.['android:name'] === 'android.service.quicksettings.action.QS_TILE')) ||
      wakeService?.$?.['android:exported'] !== 'false' || wakeService?.$?.['android:foregroundServiceType'] !== 'microphone' ||
      wakeService?.['intent-filter']?.length || wakeEntry?.$?.['android:exported'] !== 'false' || wakeEntry?.['intent-filter']?.length ||
      assistantApp?.service?.length !== 5) throw Error('Unexpected assistant components or background permissions.');
  // The one network job is system-bound, credential-protected and never a foreground microphone service.
  if (watch?.$?.['android:exported'] !== 'true' || watch?.$?.['android:permission'] !== 'android.permission.BIND_JOB_SERVICE' ||
      watch?.$?.['android:directBootAware'] === 'true' || watch?.$?.['android:foregroundServiceType'] || watch?.['intent-filter']?.length)
    throw Error('Unexpected Calendar background job exposure.');
  // Voice services remain system-bound.
  // Keep the old API fallback and prevent an accidental mic foreground type.
  for (const component of [voice, session]) {
    if (component?.$?.['android:exported'] !== 'true' ||
        component?.$?.['android:permission'] !== 'android.permission.BIND_VOICE_INTERACTION' ||
        component?.$?.['android:enabled'] !== '@bool/buddy_system_voice_supported' ||
        component?.$?.['android:foregroundServiceType']) throw Error('Unexpected voice interaction service permissions.');
  }
  const voiceActions = (voice?.['intent-filter'] ?? []).flatMap(filter => (filter.action ?? []).map(action => action.$?.['android:name']));
  if (JSON.stringify(voiceActions) !== JSON.stringify(['android.service.voice.VoiceInteractionService']) ||
      session?.['intent-filter']?.length ||
      !voice?.['meta-data']?.some(item => item.$?.['android:name'] === 'android.voice_interaction' && item.$?.['android:resource'] === '@xml/buddy_voice_interaction'))
    throw Error('Unexpected Android voice interaction binding configuration.');
  const voiceRes = new URL('../mobile/modules/buddy-assistant/android/src/main/res/', import.meta.url);
  if (!readFileSync(new URL('values/buddy_voice_support.xml', voiceRes), 'utf8').includes('name="buddy_system_voice_supported">false</bool>') ||
      !readFileSync(new URL('values-v31/buddy_voice_support.xml', voiceRes), 'utf8').includes('name="buddy_system_voice_supported">true</bool>') ||
      !readFileSync(new URL('xml/buddy_voice_interaction.xml', voiceRes), 'utf8').includes('android:sessionService="com.mahapatraa.buddy.assistant.BuddyVoiceInteractionSessionService"'))
    throw Error('Unexpected voice interaction API support or session metadata.');
  console.log('Native config metadata, protected screening service, disabled release dialer, opt-in debug declarations, private briefing and Calendar alarms and Android autolinking checks passed (not a native build or device test).');
} catch (error) {
  console.error(error.message); process.exitCode = 1;
}
