import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { trustedProxy } from '../../src/config/proxy';
import { validateProductionDatabaseUrl } from '../../src/config/database-url';

describe('deployment boundaries', () => {
  it('trusts only a configured literal proxy IP, defaulting to no proxy', () => {
    expect(trustedProxy({})).toBe(false);
    expect(trustedProxy({ TRUST_PROXY_IP: '172.29.231.2' })).toBe('172.29.231.2');
    for (const value of ['true', '1', '0.0.0.0/0', '127.0.0.1,::1', 'proxy.example']) {
      expect(() => trustedProxy({ TRUST_PROXY_IP: value })).toThrow(/TRUST_PROXY_IP/);
    }
  });
  it('ignores forged forwarded addresses from untrusted peers', async () => {
    const app = express();
    app.set('trust proxy', trustedProxy({ TRUST_PROXY_IP: '172.29.231.2' }));
    app.get('/', (req, res) => { res.json({ ip: req.ip }); });
    expect((await request(app).get('/').set('X-Forwarded-For', '198.51.100.2')).body.ip).not.toBe('198.51.100.2');
    app.set('trust proxy', trustedProxy({ TRUST_PROXY_IP: '127.0.0.1' }));
    expect((await request(app).get('/').set('X-Forwarded-For', '198.51.100.2')).body.ip).toBe('198.51.100.2');
  });
  it('enforces the same remote TLS requirements for migrations and the app', () => {
    const remote = 'postgresql://db.example.org/buddy';
    expect(() => validateProductionDatabaseUrl(remote, {})).toThrow(/verified TLS/);
    expect(() => validateProductionDatabaseUrl(remote + '?sslmode=require', {})).toThrow(/verified TLS/);
    expect(() => validateProductionDatabaseUrl(remote + '?sslmode=verify-full', { NODE_TLS_REJECT_UNAUTHORIZED: '0' })).toThrow(/TLS verification/);
    expect(() => validateProductionDatabaseUrl(remote + '?sslmode=verify-full', {})).not.toThrow();
  });
});
