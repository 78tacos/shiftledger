import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import Fastify, { type FastifyRequest } from 'fastify';
import type { Db } from '../db.js';
import type { ShiftStatus, StaffRole } from '../types.js';
import { shiftRoutes } from './shifts.js';

const RESTAURANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001';
const OTHER_RESTAURANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa9999';
const PERIOD_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd0002';
const MANAGER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc0001';
const SERVER_A = 'cccccccc-cccc-4ccc-8ccc-cccccccc0002';
const SERVER_B = 'cccccccc-cccc-4ccc-8ccc-cccccccc0003';
const SHIFT_ID = 'ffffffff-ffff-4fff-8fff-ffffffff0203';

type ShiftRecord = {
  id: string;
  restaurant_id: string;
  staff_id: string;
  display_name: string;
  staff_role: StaffRole;
  service_period_id: string | null;
  service_date: string | null;
  period_label: string | null;
  role_on_shift: StaffRole;
  status: ShiftStatus;
  scheduled_start: Date;
  scheduled_end: Date;
  clock_in_at: Date | null;
  clock_out_at: Date | null;
  notes: string | null;
};

type FakeShiftDbOptions = {
  initialStatus?: ShiftStatus;
  initialClockInAt?: Date | null;
  initialClockOutAt?: Date | null;
  onQuery?: (ctx: { sql: string; params: unknown[] }) => Promise<void> | void;
};

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

/**
 * In-memory PostgreSQL double modeling atomic conditional UPDATE ... RETURNING
 * statements on `shifts` so concurrent clock-in/clock-out races can be tested deterministically.
 */
class FakeShiftDb {
  shifts: Map<string, ShiftRecord>;
  queryLog: Array<{ sql: string; params: unknown[] }> = [];
  private nowTick = 0;
  private opts: FakeShiftDbOptions;

  constructor(opts: FakeShiftDbOptions = {}) {
    this.opts = opts;
    const status = opts.initialStatus ?? 'scheduled';
    const clockInAt =
      opts.initialClockInAt !== undefined
        ? opts.initialClockInAt
        : status === 'open' || status === 'closed'
          ? new Date('2026-05-01T20:00:00.000Z')
          : null;
    const clockOutAt =
      opts.initialClockOutAt !== undefined
        ? opts.initialClockOutAt
        : status === 'closed'
          ? new Date('2026-05-01T23:00:00.000Z')
          : null;

    this.shifts = new Map([
      [
        SHIFT_ID,
        {
          id: SHIFT_ID,
          restaurant_id: RESTAURANT_ID,
          staff_id: SERVER_A,
          display_name: 'Luca Navarro',
          staff_role: 'server',
          service_period_id: PERIOD_ID,
          service_date: '2026-05-01',
          period_label: 'dinner',
          role_on_shift: 'server',
          status,
          scheduled_start: new Date('2026-05-01T21:00:00.000Z'),
          scheduled_end: new Date('2026-05-02T03:30:00.000Z'),
          clock_in_at: clockInAt,
          clock_out_at: clockOutAt,
          notes: null,
        },
      ],
    ]);
  }

  private nextTimestamp(): Date {
    this.nowTick += 1;
    return new Date(Date.parse('2026-05-01T21:05:00.000Z') + this.nowTick * 1000);
  }

  async query(sql: string, params: unknown[] = []) {
    const normalized = normalizeSql(sql);
    this.queryLog.push({ sql: normalized, params });
    if (this.opts.onQuery) {
      await this.opts.onQuery({ sql: normalized, params });
    }

    // SELECT single shift by id + restaurant_id
    if (/^SELECT .* FROM shifts sh JOIN staff st .* WHERE sh\.id = \$1 AND sh\.restaurant_id = \$2$/i.test(normalized)) {
      const id = String(params[0]);
      const restaurantId = String(params[1]);
      const row = this.shifts.get(id);
      const rows = row && row.restaurant_id === restaurantId ? [{ ...row }] : [];
      return { rows, rowCount: rows.length };
    }

    // Atomic clock-in CTE UPDATE
    if (/^WITH upd AS \( UPDATE shifts SET status = 'open', clock_in_at = COALESCE\(clock_in_at, now\(\)\) WHERE/i.test(normalized)) {
      const id = String(params[0]);
      const restaurantId = String(params[1]);
      const row = this.shifts.get(id);
      const guardsRestaurant = /AND restaurant_id = \$2/i.test(normalized);
      const guardsStatus = /AND status IN \('scheduled', 'no_show'\)/i.test(normalized);
      const guardsClockOutNull = /AND clock_out_at IS NULL/i.test(normalized);

      if (
        !row ||
        (guardsRestaurant && row.restaurant_id !== restaurantId) ||
        (guardsStatus && row.status !== 'scheduled' && row.status !== 'no_show') ||
        (guardsClockOutNull && row.clock_out_at !== null)
      ) {
        return { rows: [], rowCount: 0 };
      }
      row.status = 'open';
      row.clock_in_at = row.clock_in_at ?? this.nextTimestamp();
      return { rows: [{ ...row }], rowCount: 1 };
    }

    // Atomic clock-out CTE UPDATE
    if (/^WITH upd AS \( UPDATE shifts SET status = 'closed', clock_out_at = now\(\) WHERE/i.test(normalized)) {
      const id = String(params[0]);
      const restaurantId = String(params[1]);
      const row = this.shifts.get(id);
      const guardsRestaurant = /AND restaurant_id = \$2/i.test(normalized);
      const guardsOpen = /AND status = 'open'/i.test(normalized);
      const guardsClockInNotNull = /AND clock_in_at IS NOT NULL/i.test(normalized);
      const guardsClockOutNull = /AND clock_out_at IS NULL/i.test(normalized);

      if (
        !row ||
        (guardsRestaurant && row.restaurant_id !== restaurantId) ||
        (guardsOpen && row.status !== 'open') ||
        (guardsClockInNotNull && row.clock_in_at === null) ||
        (guardsClockOutNull && row.clock_out_at !== null)
      ) {
        return { rows: [], rowCount: 0 };
      }
      row.status = 'closed';
      row.clock_out_at = this.nextTimestamp();
      return { rows: [{ ...row }], rowCount: 1 };
    }

    throw new Error(`Unhandled SQL in FakeShiftDb: ${normalized}`);
  }

  asDb(): Db {
    return this as unknown as Db;
  }
}

async function buildApp(
  db: FakeShiftDb,
  user: {
    sub: string;
    staffId: string;
    restaurantId: string;
    role: StaffRole;
  } = {
    sub: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0001',
    staffId: MANAGER_ID,
    restaurantId: RESTAURANT_ID,
    role: 'manager',
  },
) {
  const app = Fastify({ logger: false });
  app.decorate('authenticate', async (request: FastifyRequest) => {
    request.user = user;
  });
  await app.register(shiftRoutes, { db: db.asDb() });
  return app;
}

describe('shiftRoutes atomic clock-in and clock-out safety', () => {
  it('uses atomic conditional predicates for clock-in and clock-out', async () => {
    const db = new FakeShiftDb({ initialStatus: 'scheduled' });
    const app = await buildApp(db);

    const inRes = await app.inject({
      method: 'POST',
      url: `/shifts/${SHIFT_ID}/clock-in`,
    });
    assert.equal(inRes.statusCode, 200);
    assert.equal(inRes.json().shift.status, 'open');
    assert.ok(inRes.json().shift.clockInAt);

    assert.ok(
      db.queryLog.some(
        (q) =>
          /UPDATE shifts SET status = 'open'/i.test(q.sql) &&
          /AND restaurant_id = \$2/i.test(q.sql) &&
          /AND status IN \('scheduled', 'no_show'\)/i.test(q.sql) &&
          /AND clock_out_at IS NULL/i.test(q.sql),
      ),
      'clock-in UPDATE must guard restaurant_id, status IN (scheduled, no_show), and clock_out_at IS NULL',
    );

    const outRes = await app.inject({
      method: 'POST',
      url: `/shifts/${SHIFT_ID}/clock-out`,
    });
    assert.equal(outRes.statusCode, 200);
    assert.equal(outRes.json().shift.status, 'closed');
    assert.ok(outRes.json().shift.clockOutAt);

    assert.ok(
      db.queryLog.some(
        (q) =>
          /UPDATE shifts SET status = 'closed', clock_out_at = now\(\)/i.test(q.sql) &&
          /AND restaurant_id = \$2/i.test(q.sql) &&
          /AND status = 'open'/i.test(q.sql) &&
          /AND clock_in_at IS NOT NULL/i.test(q.sql) &&
          /AND clock_out_at IS NULL/i.test(q.sql),
      ),
      'clock-out UPDATE must guard restaurant_id, status = open, clock_in_at IS NOT NULL, and clock_out_at IS NULL',
    );

    await app.close();
  });

  it('prevents concurrent clock-out requests from overwriting clock_out_at', async () => {
    const bothSelected = createDeferred();
    let selectCount = 0;

    const db = new FakeShiftDb({
      initialStatus: 'open',
      onQuery: async ({ sql }) => {
        if (/^SELECT .* FROM shifts sh/i.test(sql) && selectCount < 2) {
          selectCount += 1;
          if (selectCount === 2) {
            bothSelected.resolve();
          } else {
            await bothSelected.promise;
          }
        }
      },
    });
    const app = await buildApp(db);

    const [res1, res2] = await Promise.all([
      app.inject({ method: 'POST', url: `/shifts/${SHIFT_ID}/clock-out` }),
      app.inject({ method: 'POST', url: `/shifts/${SHIFT_ID}/clock-out` }),
    ]);

    const statuses = [res1.statusCode, res2.statusCode].sort();
    assert.deepEqual(statuses, [200, 409]);

    const winner = res1.statusCode === 200 ? res1 : res2;
    const loser = res1.statusCode === 409 ? res1 : res2;
    assert.deepEqual(loser.json(), { error: 'Already clocked out' });

    const persisted = db.shifts.get(SHIFT_ID);
    assert.equal(persisted?.status, 'closed');
    assert.equal(persisted?.clock_out_at?.toISOString(), winner.json().shift.clockOutAt);
    await app.close();
  });

  it('prevents concurrent clock-in requests from double-transitioning a scheduled shift', async () => {
    const bothSelected = createDeferred();
    let selectCount = 0;

    const db = new FakeShiftDb({
      initialStatus: 'no_show',
      onQuery: async ({ sql }) => {
        if (/^SELECT .* FROM shifts sh/i.test(sql) && selectCount < 2) {
          selectCount += 1;
          if (selectCount === 2) {
            bothSelected.resolve();
          } else {
            await bothSelected.promise;
          }
        }
      },
    });
    const app = await buildApp(db);

    const [res1, res2] = await Promise.all([
      app.inject({ method: 'POST', url: `/shifts/${SHIFT_ID}/clock-in` }),
      app.inject({ method: 'POST', url: `/shifts/${SHIFT_ID}/clock-in` }),
    ]);

    const statuses = [res1.statusCode, res2.statusCode].sort();
    assert.deepEqual(statuses, [200, 409]);

    const winner = res1.statusCode === 200 ? res1 : res2;
    const loser = res1.statusCode === 409 ? res1 : res2;
    assert.equal(loser.json().error, 'Already clocked in');
    assert.equal(loser.json().shift.clockInAt, winner.json().shift.clockInAt);
    assert.equal(db.shifts.get(SHIFT_ID)?.status, 'open');
    await app.close();
  });

  it('prevents a stale clock-in racing with clock-out from reopening a closed shift', async () => {
    const clockInSelected = createDeferred();
    const releaseClockIn = createDeferred();
    let pausedClockIn = false;

    const db = new FakeShiftDb({
      initialStatus: 'scheduled',
      onQuery: async ({ sql }) => {
        // Pause the first UPDATE (clock-in) right after it has passed the initial SELECT.
        if (!pausedClockIn && /UPDATE shifts SET status = 'open'/i.test(sql)) {
          pausedClockIn = true;
          clockInSelected.resolve();
          await releaseClockIn.promise;
        }
      },
    });
    const app = await buildApp(db);

    const staleClockInPromise = app.inject({
      method: 'POST',
      url: `/shifts/${SHIFT_ID}/clock-in`,
    });
    await clockInSelected.promise;

    // While stale clock-in is in flight between SELECT and UPDATE, another flow clocks in and out.
    const row = db.shifts.get(SHIFT_ID)!;
    const closedAt = new Date('2026-05-01T22:30:00.000Z');
    row.status = 'closed';
    row.clock_in_at = new Date('2026-05-01T21:00:00.000Z');
    row.clock_out_at = closedAt;

    releaseClockIn.resolve();
    const staleRes = await staleClockInPromise;

    assert.equal(staleRes.statusCode, 409);
    assert.deepEqual(staleRes.json(), { error: 'Shift is already closed' });
    assert.equal(row.status, 'closed');
    assert.equal(row.clock_out_at?.toISOString(), closedAt.toISOString());
    await app.close();
  });

  it('enforces restaurant scoping, role permissions, and fast-path state guards', async () => {
    const db = new FakeShiftDb({ initialStatus: 'scheduled' });

    const appWrongRestaurant = await buildApp(db, {
      sub: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb9999',
      staffId: MANAGER_ID,
      restaurantId: OTHER_RESTAURANT_ID,
      role: 'manager',
    });
    const res404 = await appWrongRestaurant.inject({
      method: 'POST',
      url: `/shifts/${SHIFT_ID}/clock-in`,
    });
    assert.equal(res404.statusCode, 404);
    await appWrongRestaurant.close();

    const appOtherServer = await buildApp(db, {
      sub: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0003',
      staffId: SERVER_B,
      restaurantId: RESTAURANT_ID,
      role: 'server',
    });
    const res403 = await appOtherServer.inject({
      method: 'POST',
      url: `/shifts/${SHIFT_ID}/clock-in`,
    });
    assert.equal(res403.statusCode, 403);
    await appOtherServer.close();

    const appSelf = await buildApp(db, {
      sub: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb0002',
      staffId: SERVER_A,
      restaurantId: RESTAURANT_ID,
      role: 'server',
    });
    // Cannot clock out before clocking in
    const earlyOut = await appSelf.inject({
      method: 'POST',
      url: `/shifts/${SHIFT_ID}/clock-out`,
    });
    assert.equal(earlyOut.statusCode, 409);
    assert.deepEqual(earlyOut.json(), { error: 'Clock in before clocking out' });

    // Clock in then reject second clock-in
    const okIn = await appSelf.inject({
      method: 'POST',
      url: `/shifts/${SHIFT_ID}/clock-in`,
    });
    assert.equal(okIn.statusCode, 200);
    const dupIn = await appSelf.inject({
      method: 'POST',
      url: `/shifts/${SHIFT_ID}/clock-in`,
    });
    assert.equal(dupIn.statusCode, 409);

    // Clock out then reject subsequent clock-in and clock-out
    const okOut = await appSelf.inject({
      method: 'POST',
      url: `/shifts/${SHIFT_ID}/clock-out`,
    });
    assert.equal(okOut.statusCode, 200);
    const dupOut = await appSelf.inject({
      method: 'POST',
      url: `/shifts/${SHIFT_ID}/clock-out`,
    });
    assert.equal(dupOut.statusCode, 409);
    const reopenIn = await appSelf.inject({
      method: 'POST',
      url: `/shifts/${SHIFT_ID}/clock-in`,
    });
    assert.equal(reopenIn.statusCode, 409);
    await appSelf.close();
  });
});
