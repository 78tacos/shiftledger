import assert from 'node:assert/strict';
import test from 'node:test';
import Fastify from 'fastify';
import { apiErrorHandler } from './errorHandler.js';
import { shiftRoutes } from './routes/shifts.js';
import { tipPoolRoutes } from './routes/tipPools.js';
import { sideworkRoutes } from './routes/sidework.js';
import type { Db } from './db.js';
import type { AuthUser } from './types.js';

function createTestApp(db: Db, user: AuthUser) {
  const app = Fastify({ logger: false });
  app.decorate('authenticate', async (request) => {
    request.user = user;
  });
  app.decorate('requireManager', async (request, reply) => {
    request.user = user;
    if (request.user.role !== 'manager') {
      return reply.code(403).send({ error: 'Managers only' });
    }
  });
  app.setErrorHandler(apiErrorHandler);
  return app;
}

const managerUser: AuthUser = {
  sub: '11111111-1111-4111-8111-111111111111',
  staffId: '22222222-2222-4222-8222-222222222222',
  restaurantId: '33333333-3333-4333-8333-333333333333',
  role: 'manager',
};

const unusedDb = {
  query: async () => {
    throw new Error('DB should not be queried for invalid params/query');
  },
  connect: async () => {
    throw new Error('DB should not be connected for invalid params/query');
  },
} as unknown as Db;

test('apiErrorHandler maps shift clock-out 23514 constraint specifically and generalizes other 23514 errors', async () => {
  const app = Fastify({ logger: false });
  app.setErrorHandler(apiErrorHandler);

  app.get('/clock-out-check', async () => {
    const err = Object.assign(new Error('new row for relation "shifts" violates check constraint "shifts_check1"'), {
      code: '23514',
      constraint: 'shifts_check1',
    });
    throw err;
  });

  app.get('/other-check', async () => {
    const err = Object.assign(new Error('new row for relation "tip_pools" violates check constraint "tip_pools_total_cents_check"'), {
      code: '23514',
      constraint: 'tip_pools_total_cents_check',
    });
    throw err;
  });

  app.get('/internal-boom', async () => {
    throw new Error('sensitive postgres connection string details');
  });

  const clockOutRes = await app.inject({ method: 'GET', url: '/clock-out-check' });
  assert.equal(clockOutRes.statusCode, 409);
  assert.match(clockOutRes.json().error, /clock time is invalid/i);

  const otherCheckRes = await app.inject({ method: 'GET', url: '/other-check' });
  assert.equal(otherCheckRes.statusCode, 409);
  assert.equal(otherCheckRes.json().error, 'Constraint violation');
  assert.doesNotMatch(otherCheckRes.json().error, /clock time/i);

  const boomRes = await app.inject({ method: 'GET', url: '/internal-boom' });
  assert.equal(boomRes.statusCode, 500);
  assert.equal(boomRes.json().error, 'Internal Server Error');
  assert.doesNotMatch(boomRes.body, /sensitive postgres/i);

  await app.close();
});

test('routes reject non-UUID :id / :periodId params and malformed /service-periods query with 400', async () => {
  const app = createTestApp(unusedDb, managerUser);
  await app.register(shiftRoutes, { db: unusedDb });
  await app.register(tipPoolRoutes, { db: unusedDb });
  await app.register(sideworkRoutes, { db: unusedDb });

  const cases: Array<{ method: 'GET' | 'POST' | 'PATCH'; url: string; payload?: unknown }> = [
    { method: 'POST', url: '/shifts/not-a-uuid/clock-in' },
    { method: 'POST', url: '/shifts/not-a-uuid/clock-out' },
    { method: 'GET', url: '/service-periods?from=bad-date' },
    { method: 'GET', url: '/service-periods?to=2025/01/01' },
    { method: 'GET', url: '/tip-pools/not-a-uuid' },
    { method: 'POST', url: '/tip-pools/not-a-uuid/contributions', payload: {} },
    { method: 'POST', url: '/tip-pools/not-a-uuid/close', payload: {} },
    { method: 'GET', url: '/shifts/not-a-uuid/sidework' },
    { method: 'PATCH', url: '/shift-sidework/not-a-uuid', payload: { done: true } },
  ];

  for (const c of cases) {
    const res = await app.inject({ method: c.method, url: c.url, payload: c.payload });
    assert.equal(res.statusCode, 400, `${c.method} ${c.url} should return 400, got ${res.statusCode}`);
    assert.equal(typeof res.json().error, 'string');
  }

  await app.close();
});
