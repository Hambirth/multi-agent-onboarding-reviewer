import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { onboardingCaseSchema } from '@onboarding/shared';
import { createApp } from '../src/app.js';
import { sampleCases } from '../src/database/sample-cases.js';
import { seedDatabase } from '../src/database/seed.js';
import { openDatabase } from '../src/database/sqlite.js';

describe('Onboarding case API', () => {
  let database: DatabaseSync;
  let server: Server;
  let origin: string;

  beforeEach(async () => {
    database = openDatabase(':memory:');
    seedDatabase(database);
    server = createApp(database).listen(0, '127.0.0.1');
    await once(server, 'listening');
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterEach(async () => {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    database.close();
  });

  function post(body: string): Promise<Response> {
    return fetch(`${origin}/api/cases`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
  }

  it('lists all five synthetic scenarios', async () => {
    const response = await fetch(`${origin}/api/cases`);
    expect(response.status).toBe(200);
    const cases = onboardingCaseSchema.array().length(5).parse(await response.json());
    const [complete, incomplete, inconsistent, pep, sanctions] = cases;

    expect(complete.documents.map(({ kind }) => kind)).toEqual(['IDENTITY', 'PROOF_OF_ADDRESS', 'SOURCE_OF_FUNDS']);
    expect(complete.syntheticScreening).toEqual({ pep: 'NO_INDICATOR', sanctions: 'NO_MATCH' });
    expect(incomplete.documents).toHaveLength(1);
    expect(inconsistent.customer.fullName).not.toBe(inconsistent.identity.fullName);
    expect(pep.syntheticScreening.pep).toBe('INDICATOR');
    expect(sanctions.syntheticScreening.sanctions).toBe('POTENTIAL_MATCH');
  });

  it('retrieves an individual case and returns 404 for an unknown ID', async () => {
    const response = await fetch(`${origin}/api/cases/00000000-0000-4000-8000-000000000001`);
    expect(response.status).toBe(200);
    expect(onboardingCaseSchema.parse(await response.json()).customer).toEqual(sampleCases[0].customer);
    expect((await fetch(`${origin}/api/cases/unknown`)).status).toBe(404);
  });

  it('creates and retrieves a case with server-generated metadata', async () => {
    const input = {
      ...sampleCases[0],
      customer: { ...sampleCases[0].customer, fullName: "Riley O'Example" },
    };
    const response = await post(JSON.stringify(input));
    expect(response.status).toBe(201);
    const created = onboardingCaseSchema.parse(await response.json());
    const location = response.headers.get('location');
    expect(location).toBe(`/api/cases/${created.id}`);
    expect(created.customer).toEqual(input.customer);
    expect(created.createdAt).toBe(created.updatedAt);
    expect(await (await fetch(new URL(location!, origin))).json()).toEqual(created);
  });

  it('rejects an impossible date, server-controlled fields, and malformed JSON without inserting rows', async () => {
    const sample = sampleCases[0];
    const invalidDate = await post(JSON.stringify({
      ...sample, identity: { ...sample.identity, dateOfBirth: '2001-02-29' },
    }));
    expect(invalidDate.status).toBe(400);
    expect(await invalidDate.json()).toMatchObject({
      issues: [{ path: ['identity', 'dateOfBirth'] }],
    });
    expect((await post(JSON.stringify({ ...sample, id: 'caller-controlled' }))).status).toBe(400);

    const malformed = await post('{');
    expect(malformed.status).toBe(400);
    expect(await malformed.json()).toEqual({ error: 'Malformed JSON' });

    const response = await fetch(`${origin}/api/cases`);
    expect(await response.json()).toHaveLength(5);
  });
});
