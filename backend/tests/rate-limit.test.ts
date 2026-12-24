import express from 'express';
import request from 'supertest';
import { describe, it, expect } from 'vitest';
import { rateLimit } from '../src/middleware/rate-limit.middleware';

describe('rateLimit', () => {
  it('rejects excess requests and allows them after the window', async () => {
    let now = 1000;
    const app = express();
    app.use(rateLimit({ max: 2, windowMs: 1000, key: req => req.path, now: () => now }));
    app.use((_req, res) => { res.sendStatus(200); });
    expect((await request(app).get('/a')).status).toBe(200);
    expect((await request(app).get('/a')).status).toBe(200);
    const blocked = await request(app).get('/a');
    expect(blocked.status).toBe(429);
    expect(blocked.headers['retry-after']).toBe('1');
    expect((await request(app).get('/b')).status).toBe(200);
    now += 1000;
    expect((await request(app).get('/a')).status).toBe(200);
  });
  it('bounds storage and fails closed when saturated', async () => {
    const app = express();
    app.use(rateLimit({ max: 10, windowMs: 1000, maxKeys: 1, key: req => req.path }));
    app.use((_req, res) => { res.sendStatus(200); });
    expect((await request(app).get('/a')).status).toBe(200);
    expect((await request(app).get('/b')).status).toBe(429);
  });
});
