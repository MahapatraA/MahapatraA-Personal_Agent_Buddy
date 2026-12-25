import { describe, expect, it } from 'vitest';
import { env } from '../src/config/env';
import express from 'express';
import request from 'supertest';
import { errorHandler } from '../src/middleware/error.middleware';

describe('errorHandler', () => {
  it('omits client error stacks in production', async () => {
    const previous = env.isProduction;
    env.isProduction = true;
    try {
      const app = express();
      app.get('/bad', () => { throw Object.assign(new Error('Invalid input'), { status: 400 }); });
      app.use(errorHandler);
      const response = await request(app).get('/bad');
      expect(response.status).toBe(400);
      expect(response.body.error.stack).toBeUndefined();
    } finally { env.isProduction = previous; }
  });

  it('returns a JSON error response for unexpected errors', async () => {
    const app = express();

    app.get('/boom', () => {
      throw new Error('Unexpected failure');
    });

    app.use(errorHandler);

    const response = await request(app).get('/boom');

    expect(response.status).toBe(500);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.body).toEqual(
      expect.objectContaining({
        error: expect.objectContaining({
          status: 500,
          message: 'Internal server error'
        })
      })
    );
  });
});
