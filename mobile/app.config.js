// Firebase configuration is optional; never commit project credentials/config files.
module.exports = ({ config }) => {
  const androidFile = process.env.BUDDY_FCM_ANDROID_FILE;
  const iosFile = process.env.BUDDY_FCM_IOS_FILE;
  if (!androidFile && !iosFile) return config;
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
