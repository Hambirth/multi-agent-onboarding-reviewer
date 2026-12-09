import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import { healthResponseSchema } from '@onboarding/shared';
import { createApp } from '../src/app.js';
import { openDatabase } from '../src/database/sqlite.js';

describe('GET /api/health', () => {
  it.each([
    { databaseOpen: true, code: 200, status: 'ok' },
    { databaseOpen: false, code: 503, status: 'unavailable' },
  ])('returns $code when the SQLite connection is $status', async ({ databaseOpen, code, status }) => {
    const database = openDatabase(':memory:');
    if (!databaseOpen) database.close();

    const server = createApp(database).listen(0, '127.0.0.1');

    try {
      await once(server, 'listening');
      const { port } = server.address() as AddressInfo;
      const response = await fetch(`http://127.0.0.1:${port}/api/health`);
      expect(response.status).toBe(code);
      expect(healthResponseSchema.parse(await response.json())).toEqual({ status });
    } finally {
      await new Promise<void>((resolve, reject) => {
        server.close((error) => error ? reject(error) : resolve());
      });
      if (databaseOpen) database.close();
    }
  });
});
