// Reapply the app-level debug overlay on every Expo prebuild. The app manifest
// otherwise deliberately blocks CALL_PHONE, even when the library preview is enabled.
const { withAppBuildGradle } = require('expo/config-plugins');

const APPLY = "apply from: new File(rootProject.projectDir, '../plugins/dialer-preview.gradle')";
function installPreviewGradle(contents) {
  if (contents.includes(APPLY)) return contents;
  return contents.trimEnd() + '\n\n// Buddy debug-only phone preview manifest\n' + APPLY + '\n';
}
module.exports = function withDialerPreview(config) {
  return withAppBuildGradle(config, mod => {
    if (mod.modResults.language !== 'groovy') throw Error('Buddy dialer preview requires the Expo Groovy app Gradle template.');
    mod.modResults.contents = installPreviewGradle(mod.modResults.contents);
    return mod;
  });
};
module.exports.installPreviewGradle = installPreviewGradle;
