// Firebase configuration is optional; never commit project credentials/config files.
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');
function validateAndroid(file, packageName) {
  try {
    const data = JSON.parse(readFileSync(resolve(__dirname, file), 'utf8'));
    if (data.type === 'service_account' || Object.hasOwn(data, 'private_key') ||
        typeof data.project_info?.project_id !== 'string' || !data.project_info.project_id.trim() ||
        !Array.isArray(data.client) || !data.client.some(client => client.client_info?.android_client_info?.package_name === packageName &&
          typeof client.client_info?.mobilesdk_app_id === 'string' && client.client_info.mobilesdk_app_id)) throw Error();
  } catch {
    // Never echo file contents, paths or provider credentials.
    throw Error('BUDDY_FCM_ANDROID_FILE must point to a valid Android Firebase client config matching the Buddy package. Do not use a service account key.');
  }
}
module.exports = ({ config }) => {
  const androidFile = process.env.BUDDY_FCM_ANDROID_FILE;
  const iosFile = process.env.BUDDY_FCM_IOS_FILE;
  if (!androidFile && !iosFile) return config;
  if (androidFile) validateAndroid(androidFile, config.android?.package);
  const apnsEnvironment = process.env.BUDDY_FCM_APNS_ENV || 'development';
  if (!['development', 'production'].includes(apnsEnvironment)) throw new Error('Invalid BUDDY_FCM_APNS_ENV.');
  return {
    ...config,
    android: { ...config.android, ...(androidFile ? { googleServicesFile: androidFile, permissions: [...(config.android?.permissions ?? []), 'android.permission.POST_NOTIFICATIONS'] } : {}) },
    ios: { ...config.ios, ...(iosFile ? { googleServicesFile: iosFile, entitlements: { ...config.ios?.entitlements, 'aps-environment': apnsEnvironment } } : {}) },
    plugins: [...(config.plugins ?? []), '@react-native-firebase/app',
      '@react-native-firebase/messaging', ['expo-build-properties', { ios: { useFrameworks: 'dynamic' } }]]
  };
};
