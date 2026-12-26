import { createRequire } from 'node:module';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

const configure = createRequire(import.meta.url)('../app.config.js');
const pkg = 'com.mahapatraa.buddy';
const config = { android: { package: pkg }, plugins: [] };
describe('Android Firebase prebuild configuration', () => {
  it('validates the client package and fails safely before a long native build', () => {
    const dir = mkdtempSync(join(tmpdir(), 'buddy-fcm-fixture-'));
    const file = join(dir, 'fixture.json');
    try {
      vi.stubEnv('BUDDY_FCM_IOS_FILE', '');
      vi.stubEnv('BUDDY_FCM_ANDROID_FILE', '');
      expect(configure({ config })).toEqual(config);
      vi.stubEnv('BUDDY_FCM_ANDROID_FILE', file);
      expect(() => configure({ config })).toThrow('matching the Buddy package');
      writeFileSync(file, JSON.stringify({ type: 'service_account', private_key: 'synthetic-not-a-key' }));
      expect(() => configure({ config })).toThrow('Do not use a service account key');
      const fixture = { project_info: { project_id: 'synthetic-project' }, client: [{ client_info: { mobilesdk_app_id: 'synthetic-app-id', android_client_info: { package_name: 'invalid.package' } } }] };
      writeFileSync(file, JSON.stringify(fixture));
      expect(() => configure({ config })).toThrow('matching the Buddy package');
      fixture.client[0].client_info.android_client_info.package_name = pkg;
      writeFileSync(file, JSON.stringify(fixture));
      const resolved = configure({ config });
      expect(resolved.android.googleServicesFile).toBe(file);
      expect(resolved.android.permissions).toContain('android.permission.POST_NOTIFICATIONS');
      expect(resolved.plugins).toContain('@react-native-firebase/messaging');
      expect(JSON.stringify(resolved)).not.toContain('synthetic-app-id');
    } finally { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); }
  });
});
