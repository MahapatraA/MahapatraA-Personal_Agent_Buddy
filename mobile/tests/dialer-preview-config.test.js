import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const require = createRequire(import.meta.url);
const { installPreviewGradle } = require('../plugins/with-dialer-preview.js');

describe('dialer preview prebuild wiring', () => {
  it('installs the app Gradle hook exactly once and preserves other configuration', () => {
    const original = 'android { namespace "com.mahapatraa.buddy" }\n';
    const result = installPreviewGradle(original);
    expect(result).toContain(original.trimEnd());
    expect(result).toContain("apply from: new File(rootProject.projectDir, '../plugins/dialer-preview.gradle')");
    expect(installPreviewGradle(result)).toBe(result);
  });
  it('allows outgoing call permissions but keeps incoming and log blocks and explicitly scopes overlays to preview and candidate', () => {
    const app = require('../app.json').expo;
    expect(app.plugins).toContain('./plugins/with-dialer-preview');
    expect(app.android.blockedPermissions).toEqual(expect.arrayContaining([
      'android.permission.ANSWER_PHONE_CALLS',
      'android.permission.READ_CALL_LOG', 'android.permission.WRITE_CALL_LOG'
    ]));
    expect(app.android.permissions).toEqual(expect.arrayContaining(['android.permission.CALL_PHONE', 'android.permission.READ_PHONE_STATE']));
    expect(app.android.blockedPermissions).not.toContain('android.permission.CALL_PHONE');
    const gradle = readFileSync(new URL('../plugins/dialer-preview.gradle', import.meta.url), 'utf8');
    expect(gradle).toContain("providers.gradleProperty('buddyDialerPreview').orNull == 'true'");
    expect(gradle).toContain("permission.setAttributeNS(toolsNs, 'tools:node', 'replace')");
    expect(gradle).toContain('android.sourceSets.debug.manifest.srcFile(target)');
    expect(gradle).toContain("providers.gradleProperty('buddyDialerCandidate').orNull == 'true'");
    expect(gradle).toContain('android.sourceSets.release.manifest.srcFile(target)');
  });
  it('scopes the separate non-debuggable test candidate to an explicit true release property', () => {
    const gradle = readFileSync(new URL('../modules/buddy-telephony/android/build.gradle', import.meta.url), 'utf8');
    expect(gradle).toContain("providers.gradleProperty('buddyDialerCandidate').orNull == 'true'");
    expect(gradle).toMatch(/release\s*\{\s*buildConfigField 'boolean', 'BUDDY_DIALER_PREVIEW', dialerCandidate\.toString\(\)/);
    expect(gradle).toMatch(/if \(dialerCandidate\) \{\s*sourceSets.release.manifest.srcFile 'src\/dialerPreview\/AndroidManifest.xml'/);
  });
});
