import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import type { Db } from '../db.js';
import type { StaffRole, TipPoolStatus, TipSource } from '../types.js';
import { tipPoolRoutes } from './tipPools.js';

const RESTAURANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa0001';
const OTHER_RESTAURANT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaa9999';
const PERIOD_ID = 'dddddddd-dddd-4ddd-8ddd-dddddddd0002';
const POOL_ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeee0002';
const MANAGER_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccc0001';
const SERVER_A = 'cccccccc-cccc-4ccc-8ccc-cccccccc0002';
const SERVER_B = 'cccccccc-cccc-4ccc-8ccc-cccccccc0003';
const HOST_A = 'cccccccc-cccc-4ccc-8ccc-cccccccc0005';
const INACTIVE_STAFF = 'cccccccc-cccc-4ccc-8ccc-cccccccc0099';

type PoolState = {
  id: string;
  restaurant_id: string;
  service_period_id: string;
  status: TipPoolStatus;
  total_cents: number;
  notes: string | null;
  closed_at: Date | null;
  created_at: Date;
  service_date: string;
  period_label: string;
};

type ContributionState = {
  id: string;
  tip_pool_id: string;
  staff_id: string;
  amount_cents: number;
  source: TipSource;
  created_at: Date;
};

type PayoutState = {
  id: string;
  tip_pool_id: string;
  staff_id: string;
  points: number;
  amount_cents: number;
};

type StaffState = {
  id: string;
  restaurant_id: string;
  display_name: string;
  role: StaffRole;
  active: boolean;
};

type ShiftState = {
  service_period_id: string;
  restaurant_id: string;
  staff_id: string;
  role_on_shift: StaffRole;
  status: 'scheduled' | 'open' | 'closed' | 'no_show';
};

type DbSnapshot = {
  pools: Map<string, PoolState>;
  contributions: ContributionState[];
  payouts: PayoutState[];
};

type QueryLogEntry = {
  clientId: number | null;
  inTx: boolean;
  sql: string;
  params: unknown[];
};

type FakeDbOptions = {
  initialTotalCents?: number;
  initialStatus?: TipPoolStatus;
  onQuery?: (ctx: {
    clientId: number | null;
    inTx: boolean;
    sql: string;
    params: unknown[];
  }) => Promise<void> | void;
  forceZeroRowUpdate?: boolean;
  failOnInsertTable?: 'tip_contributions' | 'tip_payouts';
};

function createDeferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function cloneSnapshot(snapshot: DbSnapshot): DbSnapshot {
  const pools = new Map<string, PoolState>();
  for (const [key, pool] of snapshot.pools.entries()) {
    pools.set(key, { ...pool });
  }
  return {
    pools,
    contributions: snapshot.contributions.map((c) => ({ ...c })),
    payouts: snapshot.payouts.map((p) => ({ ...p })),
  };
}

function normalizeSql(sql: string): string {
  return sql.replace(/\s+/g, ' ').trim();
}

/**
 * In-memory PostgreSQL double implementing transaction isolation, row-level
 * SELECT ... FOR UPDATE locking on `tip_pools`, and `AND status = 'open'` guards.
 */
class FakeTipPoolDb {
  committed: DbSnapshot;
  staff: Map<string, StaffState>;
  shifts: ShiftState[];
  queryLog: QueryLogEntry[] = [];
  activeClients = 0;

  private nextClientId = 1;
  private nextRowId = 1;
  private rowLocks = new Map<string, { holder: number; waiters: Array<() => void> }>();
  private opts: FakeDbOptions;

  constructor(opts: FakeDbOptions = {}) {
    this.opts = opts;
    const initialTotal = opts.initialTotalCents ?? 0;
    const initialStatus = opts.initialStatus ?? 'open';
    const initialContributions: ContributionState[] =
      initialTotal > 0
        ? [
            {
              id: 'seed-contrib-1',
              tip_pool_id: POOL_ID,
              staff_id: SERVER_A,
              amount_cents: initialTotal,
              source: 'cash',
              created_at: new Date('2026-05-01T20:00:00Z'),
            },
          ]
        : [];

    this.committed = {
      pools: new Map([
        [
          POOL_ID,
          {
            id: POOL_ID,
            restaurant_id: RESTAURANT_ID,
            service_period_id: PERIOD_ID,
            status: initialStatus,
            total_cents: initialTotal,
            notes: null,
            closed_at: initialStatus === 'closed' ? new Date('2026-05-01T23:00:00Z') : null,
            created_at: new Date('2026-05-01T16:00:00Z'),
            service_date: '2026-05-01',
            period_label: 'dinner',
          },
        ],
      ]),
      contributions: initialContributions,
      payouts: [],
    };

    this.staff = new Map([
      [
        MANAGER_ID,
        {
          id: MANAGER_ID,
          restaurant_id: RESTAURANT_ID,
          display_name: 'Maya Chen',
          role: 'manager',
          active: true,
        },
      ],
      [
        SERVER_A,
        {
          id: SERVER_A,
          restaurant_id: RESTAURANT_ID,
          display_name: 'Luca Navarro',
          role: 'server',
          active: true,
        },
      ],
      [
        SERVER_B,
        {
          id: SERVER_B,
          restaurant_id: RESTAURANT_ID,
          display_name: 'Priya Shah',
          role: 'server',
          active: true,
        },
      ],
      [
        HOST_A,
        {
          id: HOST_A,
          restaurant_id: RESTAURANT_ID,
          display_name: 'Noor Haddad',
          role: 'host',
          active: true,
        },
      ],
      [
        INACTIVE_STAFF,
        {
          id: INACTIVE_STAFF,
          restaurant_id: RESTAURANT_ID,
          display_name: 'Former Staff',
          role: 'server',
          active: false,
        },
      ],
    ]);

    this.shifts = [
      {
        service_period_id: PERIOD_ID,
        restaurant_id: RESTAURANT_ID,
        staff_id: SERVER_A,
        role_on_shift: 'server',
        status: 'open',
      },
      {
        service_period_id: PERIOD_ID,
        restaurant_id: RESTAURANT_ID,
        staff_id: SERVER_B,
        role_on_shift: 'server',
        status: 'closed',
      },
      {
        service_period_id: PERIOD_ID,
        restaurant_id: RESTAURANT_ID,
        staff_id: HOST_A,
        role_on_shift: 'host',
        status: 'open',
      },
      {
        service_period_id: PERIOD_ID,
        restaurant_id: RESTAURANT_ID,
        staff_id: MANAGER_ID,
        role_on_shift: 'manager',
        status: 'open',
      },
    ];
  }

  private async acquireRowLock(poolId: string, clientId: number): Promise<void> {
    while (true) {
      const existing = this.rowLocks.get(poolId);
      if (!existing) {
        this.rowLocks.set(poolId, { holder: clientId, waiters: [] });
        return;
      }
      if (existing.holder === clientId) {
        return;
      }
      await new Promise<void>((resolve) => {
        existing.waiters.push(resolve);
      });
    }
  }

  private releaseLocksForClient(clientId: number): void {
    for (const [poolId, lock] of this.rowLocks.entries()) {
      if (lock.holder === clientId) {
        this.rowLocks.delete(poolId);
        const next = lock.waiters.shift();
        if (next) {
          // Wake all waiters so the first re-checks and acquires the lock.
          next();
          for (const w of lock.waiters) {
            w();
          }
        }
      }
    }
  }

  async query(sql: string, params: unknown[] = []) {
    return this.executeQuery(sql, params, null, false, this.committed);
  }

  async connect() {
    const clientId = this.nextClientId++;
    this.activeClients += 1;
    let inTx = false;
    let txState: DbSnapshot | null = null;
    let released = false;

    const client = {
      query: async (sql: string, params: unknown[] = []) => {
        if (released) {
          throw new Error('Client already released');
        }
        const normalized = normalizeSql(sql);
        this.queryLog.push({ clientId, inTx, sql: normalized, params });
        if (this.opts.onQuery) {
          await this.opts.onQuery({ clientId, inTx, sql: normalized, params });
        }

        if (normalized === 'BEGIN') {
          inTx = true;
          txState = cloneSnapshot(this.committed);
          return { rows: [], rowCount: 0 };
        }
        if (normalized === 'COMMIT') {
          if (txState) {
            this.committed = txState;
          }
          inTx = false;
          txState = null;
          this.releaseLocksForClient(clientId);
          return { rows: [], rowCount: 0 };
        }
        if (normalized === 'ROLLBACK') {
          inTx = false;
          txState = null;
          this.releaseLocksForClient(clientId);
          return { rows: [], rowCount: 0 };
        }

        // If locking a tip_pools row inside a transaction, wait for the row lock
        // and refresh our view of that row from latest committed state (READ COMMITTED).
        if (
          inTx &&
          /^SELECT .* FROM tip_pools WHERE id = \$1 AND restaurant_id = \$2 FOR UPDATE$/i.test(
            normalized,
          )
        ) {
          const poolId = String(params[0]);
          const restaurantId = String(params[1]);
          await this.acquireRowLock(poolId, clientId);
          const latestPool = this.committed.pools.get(poolId);
          if (txState) {
            if (latestPool) {
              txState.pools.set(poolId, { ...latestPool });
            } else {
              txState.pools.delete(poolId);
            }
            // Refresh committed contributions/payouts for READ COMMITTED semantics
            txState.contributions = this.committed.contributions.map((c) => ({ ...c }));
            txState.payouts = this.committed.payouts.map((p) => ({ ...p }));
          }
          const matched =
            latestPool && latestPool.restaurant_id === restaurantId ? [{ ...latestPool }] : [];
          return { rows: matched, rowCount: matched.length };
        }

        return this.executeQuery(sql, params, clientId, inTx, txState ?? this.committed);
      },
      release: () => {
        if (!released) {
          released = true;
          this.activeClients -= 1;
          this.releaseLocksForClient(clientId);
        }
      },
    };
    return client;
  }

  private async executeQuery(
    sql: string,
    params: unknown[],
    clientId: number | null,
    inTx: boolean,
    state: DbSnapshot,
  ) {
    const normalized = normalizeSql(sql);
    if (clientId === null) {
      this.queryLog.push({ clientId, inTx, sql: normalized, params });
      if (this.opts.onQuery) {
        await this.opts.onQuery({ clientId, inTx, sql: normalized, params });
      }
    }

    // SELECT pool with service_periods join (post-commit reload)
    if (/^SELECT .* FROM tip_pools tp JOIN service_periods sp/i.test(normalized)) {
      const poolId = String(params[0]);
      const restaurantId = params.length >= 2 ? String(params[1]) : null;
      const pool = state.pools.get(poolId);
      const rows =
        pool && (restaurantId === null || pool.restaurant_id === restaurantId) ? [{ ...pool }] : [];
      return { rows, rowCount: rows.length };
    }

    // SELECT staff (single active member for contribution)
    if (/^SELECT id FROM staff WHERE id = \$1 AND restaurant_id = \$2 AND active = true$/i.test(normalized)) {
      const staffId = String(params[0]);
      const restaurantId = String(params[1]);
      const member = this.staff.get(staffId);
      const rows =
        member && member.restaurant_id === restaurantId && member.active ? [{ id: member.id }] : [];
      return { rows, rowCount: rows.length };
    }

    // SELECT staff batch (tenant membership check for close allocations)
    if (/^SELECT id FROM staff WHERE id = ANY\(\$1::uuid\[\]\) AND restaurant_id = \$2$/i.test(normalized)) {
      const staffIds = Array.isArray(params[0]) ? params[0].map(String) : [];
      const restaurantId = String(params[1]);
      const uniqueIds = new Set(staffIds);
      const rows = [...uniqueIds]
        .map((id) => this.staff.get(id))
        .filter((m): m is StaffState => Boolean(m && m.restaurant_id === restaurantId))
        .map((m) => ({ id: m.id }));
      return { rows, rowCount: rows.length };
    }

    // SELECT DISTINCT shifts for default allocations
    if (/^SELECT DISTINCT sh\.staff_id, sh\.role_on_shift FROM shifts sh/i.test(normalized)) {
      const periodId = String(params[0]);
      const restaurantId = String(params[1]);
      const rows = this.shifts
        .filter(
          (sh) =>
            sh.service_period_id === periodId &&
            sh.restaurant_id === restaurantId &&
            (sh.status === 'open' || sh.status === 'closed'),
        )
        .map((sh) => ({ staff_id: sh.staff_id, role_on_shift: sh.role_on_shift }));
      return { rows, rowCount: rows.length };
    }

    // UPDATE tip_pools total_cents (contribution)
    if (/^UPDATE tip_pools SET total_cents = total_cents \+ \$2 WHERE/i.test(normalized)) {
      const poolId = String(params[0]);
      const amount = Number(params[1]);
      const restaurantId = params.length >= 3 ? String(params[2]) : null;
      const guardsOpen = /AND status = 'open'/i.test(normalized);
      const pool = state.pools.get(poolId);
      if (
        this.opts.forceZeroRowUpdate ||
        !pool ||
        (restaurantId !== null && pool.restaurant_id !== restaurantId) ||
        (guardsOpen && pool.status !== 'open')
      ) {
        return { rows: [], rowCount: 0 };
      }
      pool.total_cents += amount;
      return { rows: [], rowCount: 1 };
    }

    // UPDATE tip_pools close
    if (/^UPDATE tip_pools SET status = 'closed', closed_at = now\(\) WHERE/i.test(normalized)) {
      const poolId = String(params[0]);
      const restaurantId = params.length >= 2 ? String(params[1]) : null;
      const guardsOpen = /AND status = 'open'/i.test(normalized);
      const pool = state.pools.get(poolId);
      if (
        this.opts.forceZeroRowUpdate ||
        !pool ||
        (restaurantId !== null && pool.restaurant_id !== restaurantId) ||
        (guardsOpen && pool.status !== 'open')
      ) {
        return { rows: [], rowCount: 0 };
      }
      pool.status = 'closed';
      pool.closed_at = new Date();
      return { rows: [], rowCount: 1 };
    }

    // INSERT INTO tip_contributions
    if (/^INSERT INTO tip_contributions/i.test(normalized)) {
      if (this.opts.failOnInsertTable === 'tip_contributions') {
        throw new Error('simulated tip_contributions insert failure');
      }
      state.contributions.push({
        id: `contrib-${this.nextRowId++}`,
        tip_pool_id: String(params[0]),
        staff_id: String(params[1]),
        amount_cents: Number(params[2]),
        source: params[3] as TipSource,
        created_at: new Date(),
      });
      return { rows: [], rowCount: 1 };
    }

    // DELETE FROM tip_payouts
    if (/^DELETE FROM tip_payouts WHERE tip_pool_id = \$1$/i.test(normalized)) {
      const poolId = String(params[0]);
      const before = state.payouts.length;
      state.payouts = state.payouts.filter((p) => p.tip_pool_id !== poolId);
      return { rows: [], rowCount: before - state.payouts.length };
    }

    // INSERT INTO tip_payouts
    if (/^INSERT INTO tip_payouts/i.test(normalized)) {
      if (this.opts.failOnInsertTable === 'tip_payouts') {
        throw new Error('simulated tip_payouts insert failure');
      }
      const tipPoolId = String(params[0]);
      const staffId = String(params[1]);
      const points = Number(Number(params[2]).toFixed(2));
      if (!(points > 0)) {
        throw new Error('new row for relation "tip_payouts" violates check constraint "tip_payouts_points_check"');
      }
      if (state.payouts.some((p) => p.tip_pool_id === tipPoolId && p.staff_id === staffId)) {
        throw new Error('duplicate key value violates unique constraint "tip_payouts_tip_pool_id_staff_id_key"');
      }
      state.payouts.push({
        id: `payout-${this.nextRowId++}`,
        tip_pool_id: tipPoolId,
        staff_id: staffId,
        points,
        amount_cents: Number(params[3]),
      });
      return { rows: [], rowCount: 1 };
    }

    // SELECT contributions bundle
    if (/^SELECT c\.id, c\.staff_id, s\.display_name, c\.amount_cents, c\.source, c\.created_at FROM tip_contributions/i.test(normalized)) {
      const poolId = String(params[0]);
      const rows = state.contributions
        .filter((c) => c.tip_pool_id === poolId)
        .map((c) => ({
          id: c.id,
          staff_id: c.staff_id,
          display_name: this.staff.get(c.staff_id)?.display_name ?? 'Unknown',
          amount_cents: c.amount_cents,
          source: c.source,
          created_at: c.created_at,
        }));
      return { rows, rowCount: rows.length };
    }

    // SELECT payouts bundle
    if (/^SELECT p\.id, p\.staff_id, s\.display_name, p\.points::text, p\.amount_cents FROM tip_payouts/i.test(normalized)) {
      const poolId = String(params[0]);
      const rows = state.payouts
        .filter((p) => p.tip_pool_id === poolId)
        .map((p) => ({
          id: p.id,
          staff_id: p.staff_id,
          display_name: this.staff.get(p.staff_id)?.display_name ?? 'Unknown',
          points: p.points.toFixed(2),
          amount_cents: p.amount_cents,
        }))
        .sort((a, b) => a.display_name.localeCompare(b.display_name));
      return { rows, rowCount: rows.length };
    }

    throw new Error(`Unhandled SQL in FakeTipPoolDb: ${normalized}`);
  }

  asDb(): Db {
    return this as unknown as Db;
  }

  assertLedgerBalanced(poolId = POOL_ID) {
    const pool = this.committed.pools.get(poolId);
    assert.ok(pool, 'pool exists');
    const contributionSum = this.committed.contributions
      .filter((c) => c.tip_pool_id === poolId)
      .reduce((sum, c) => sum + c.amount_cents, 0);
    assert.equal(
      pool.total_cents,
      contributionSum,
      'tip_pools.total_cents must equal SUM(tip_contributions.amount_cents)',
    );
    if (pool.status === 'closed') {
      const payoutSum = this.committed.payouts
        .filter((p) => p.tip_pool_id === poolId)
        .reduce((sum, p) => sum + p.amount_cents, 0);
      assert.equal(
        payoutSum,
        pool.total_cents,
        'SUM(tip_payouts.amount_cents) must equal tip_pools.total_cents when closed',
      );
    }
    assert.equal(this.activeClients, 0, 'all DB clients must be released');
  }
}

async function buildApp(
  db: FakeTipPoolDb,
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
  app.decorate('requireManager', async (request: FastifyRequest, reply: FastifyReply) => {
    request.user = user;
    if (user.role !== 'manager') {
      return reply.code(403).send({ error: 'Managers only' });
    }
  });
  await app.register(tipPoolRoutes, { db: db.asDb() });
  return app;
}

describe('tipPoolRoutes transactional locking and TOCTOU safety', () => {
  it('locks tip_pools FOR UPDATE inside transaction and guards UPDATEs with status = open', async () => {
    const db = new FakeTipPoolDb({ initialTotalCents: 1000 });
    const app = await buildApp(db);

    const contribRes = await app.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/contributions`,
      payload: { staffId: SERVER_A, amountCents: 2500, source: 'card' },
    });
    assert.equal(contribRes.statusCode, 200);

    // No tip_pools SELECT should occur outside a transaction prior to BEGIN
    const contribPreTxReads = db.queryLog.filter(
      (q) => !q.inTx && /FROM tip_pools/i.test(q.sql) && q.clientId === null,
    );
    // Only the post-commit reload query happens outside tx; verify it comes after COMMIT
    const firstCommitIdx = db.queryLog.findIndex((q) => q.sql === 'COMMIT');
    assert.ok(firstCommitIdx > 0);
    for (const entry of contribPreTxReads) {
      assert.ok(
        db.queryLog.indexOf(entry) > firstCommitIdx,
        'contribution route must not read tip_pools before committing transaction',
      );
    }
    assert.ok(
      db.queryLog.some(
        (q) =>
          q.inTx &&
          /FROM tip_pools WHERE id = \$1 AND restaurant_id = \$2 FOR UPDATE/i.test(q.sql),
      ),
      'contribution route must lock tip_pools row with FOR UPDATE inside transaction',
    );
    assert.ok(
      db.queryLog.some(
        (q) =>
          q.inTx &&
          /UPDATE tip_pools SET total_cents = total_cents \+ \$2 WHERE .*AND status = 'open'/i.test(
            q.sql,
          ),
      ),
      'contribution UPDATE must guard with AND status = open',
    );

    const logLenBeforeClose = db.queryLog.length;
    const closeRes = await app.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/close`,
      payload: {},
    });
    assert.equal(closeRes.statusCode, 200);

    const closeLog = db.queryLog.slice(logLenBeforeClose);
    const closeCommitIdx = closeLog.findIndex((q) => q.sql === 'COMMIT');
    assert.ok(closeCommitIdx > 0);
    for (let i = 0; i < closeCommitIdx; i += 1) {
      if (/FROM tip_pools/i.test(closeLog[i].sql)) {
        assert.equal(closeLog[i].inTx, true, 'close route must read tip_pools inside transaction');
        assert.match(closeLog[i].sql, /FOR UPDATE$/i);
      }
    }
    assert.ok(
      closeLog.some(
        (q) =>
          q.inTx &&
          /UPDATE tip_pools SET status = 'closed', closed_at = now\(\) WHERE .*AND status = 'open'/i.test(
            q.sql,
          ),
      ),
      'close UPDATE must guard with AND status = open',
    );

    db.assertLedgerBalanced();
    await app.close();
  });

  it('serializes contribution-before-close so close computes payouts from updated total_cents', async () => {
    const contribLocked = createDeferred();
    const releaseContrib = createDeferred();
    let contribClientId: number | null = null;

    const db = new FakeTipPoolDb({
      initialTotalCents: 10000,
      onQuery: async ({ clientId, inTx, sql }) => {
        // Pause contribution right after it locks tip_pools and checks staff, before UPDATE
        if (inTx && /SELECT id FROM staff/i.test(sql) && contribClientId === null) {
          contribClientId = clientId;
          contribLocked.resolve();
          await releaseContrib.promise;
        }
      },
    });
    const app = await buildApp(db);

    const contribPromise = app.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/contributions`,
      payload: { staffId: SERVER_B, amountCents: 5000, source: 'cash' },
    });

    await contribLocked.promise;

    // Launch close while contribution holds the FOR UPDATE row lock
    const closePromise = app.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/close`,
      payload: {},
    });

    // Give close a tick to reach SELECT ... FOR UPDATE and block on the lock
    await new Promise((r) => setTimeout(r, 15));
    releaseContrib.resolve();

    const [contribRes, closeRes] = await Promise.all([contribPromise, closePromise]);
    assert.equal(contribRes.statusCode, 200);
    assert.equal(closeRes.statusCode, 200);

    const closedBody = closeRes.json();
    assert.equal(closedBody.pool.status, 'closed');
    assert.equal(closedBody.pool.totalCents, 15000);
    const payoutSum = closedBody.payouts.reduce(
      (sum: number, p: { amountCents: number }) => sum + p.amountCents,
      0,
    );
    assert.equal(payoutSum, 15000);
    db.assertLedgerBalanced();
    await app.close();
  });

  it('serializes close-before-contribution so late contribution gets 409 and does not desync ledger', async () => {
    const closeLocked = createDeferred();
    const releaseClose = createDeferred();
    let pausedClose = false;

    const db = new FakeTipPoolDb({
      initialTotalCents: 10000,
      onQuery: async ({ inTx, sql }) => {
        // Pause close after locking tip_pools and while querying shifts, before UPDATE
        if (inTx && /FROM shifts sh/i.test(sql) && !pausedClose) {
          pausedClose = true;
          closeLocked.resolve();
          await releaseClose.promise;
        }
      },
    });
    const app = await buildApp(db);

    const closePromise = app.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/close`,
      payload: {},
    });

    await closeLocked.promise;

    // Launch contribution while close holds the FOR UPDATE row lock
    const contribPromise = app.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/contributions`,
      payload: { staffId: SERVER_B, amountCents: 5000, source: 'card' },
    });

    await new Promise((r) => setTimeout(r, 15));
    releaseClose.resolve();

    const [closeRes, contribRes] = await Promise.all([closePromise, contribPromise]);
    assert.equal(closeRes.statusCode, 200);
    assert.equal(contribRes.statusCode, 409);
    assert.deepEqual(contribRes.json(), { error: 'Pool is closed' });

    assert.equal(db.committed.pools.get(POOL_ID)?.total_cents, 10000);
    assert.equal(db.committed.contributions.length, 1);
    db.assertLedgerBalanced();
    await app.close();
  });

  it('serializes concurrent close requests so only one succeeds and finalized payouts are preserved', async () => {
    const firstCloseLocked = createDeferred();
    const releaseFirstClose = createDeferred();
    let pausedFirst = false;

    const db = new FakeTipPoolDb({
      initialTotalCents: 10000,
      onQuery: async ({ inTx, sql }) => {
        if (inTx && /UPDATE tip_pools SET status = 'closed'/i.test(sql) && !pausedFirst) {
          pausedFirst = true;
          firstCloseLocked.resolve();
          await releaseFirstClose.promise;
        }
      },
    });
    const app = await buildApp(db);

    const close1 = app.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/close`,
      payload: {
        allocations: [{ staffId: SERVER_A, points: 1 }],
      },
    });

    await firstCloseLocked.promise;

    const close2 = app.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/close`,
      payload: {
        allocations: [{ staffId: SERVER_B, points: 1 }],
      },
    });

    await new Promise((r) => setTimeout(r, 15));
    releaseFirstClose.resolve();

    const [res1, res2] = await Promise.all([close1, close2]);
    assert.equal(res1.statusCode, 200);
    assert.equal(res2.statusCode, 409);
    assert.deepEqual(res2.json(), { error: 'Pool is already closed' });

    // Finalized payouts from close1 must remain intact
    assert.equal(db.committed.payouts.length, 1);
    assert.equal(db.committed.payouts[0].staff_id, SERVER_A);
    assert.equal(db.committed.payouts[0].amount_cents, 10000);
    db.assertLedgerBalanced();
    await app.close();
  });

  it('maintains ledger invariant under concurrent storm of contributions and closes', async () => {
    const db = new FakeTipPoolDb({ initialTotalCents: 1000 });
    const app = await buildApp(db);

    const requests = [
      app.inject({
        method: 'POST',
        url: `/tip-pools/${POOL_ID}/contributions`,
        payload: { staffId: SERVER_A, amountCents: 1100, source: 'cash' },
      }),
      app.inject({
        method: 'POST',
        url: `/tip-pools/${POOL_ID}/contributions`,
        payload: { staffId: SERVER_B, amountCents: 2200, source: 'card' },
      }),
      app.inject({
        method: 'POST',
        url: `/tip-pools/${POOL_ID}/close`,
        payload: {},
      }),
      app.inject({
        method: 'POST',
        url: `/tip-pools/${POOL_ID}/contributions`,
        payload: { staffId: HOST_A, amountCents: 3300, source: 'cash' },
      }),
      app.inject({
        method: 'POST',
        url: `/tip-pools/${POOL_ID}/close`,
        payload: {},
      }),
      app.inject({
        method: 'POST',
        url: `/tip-pools/${POOL_ID}/contributions`,
        payload: { staffId: SERVER_A, amountCents: 4400, source: 'other' },
      }),
    ];

    const responses = await Promise.all(requests);
    const closeResponses = [responses[2], responses[4]];
    const closeStatuses = closeResponses.map((r) => r.statusCode).sort();
    assert.deepEqual(closeStatuses, [200, 409]);

    const contribResponses = [responses[0], responses[1], responses[3], responses[5]];
    for (const r of contribResponses) {
      assert.ok(r.statusCode === 200 || r.statusCode === 409, `unexpected status ${r.statusCode}`);
    }

    assert.equal(db.committed.pools.get(POOL_ID)?.status, 'closed');
    db.assertLedgerBalanced();
    await app.close();
  });

  it('rolls back cleanly if guarded UPDATE affects 0 rows on contribution or close', async () => {
    const db = new FakeTipPoolDb({ initialTotalCents: 5000, forceZeroRowUpdate: true });
    const app = await buildApp(db);

    const contribRes = await app.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/contributions`,
      payload: { staffId: SERVER_A, amountCents: 1000, source: 'cash' },
    });
    assert.equal(contribRes.statusCode, 409);
    assert.deepEqual(contribRes.json(), { error: 'Pool is closed' });
    assert.equal(db.committed.contributions.length, 1);

    const closeRes = await app.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/close`,
      payload: {},
    });
    assert.equal(closeRes.statusCode, 409);
    assert.deepEqual(closeRes.json(), { error: 'Pool is already closed' });
    assert.equal(db.committed.payouts.length, 0);
    assert.equal(db.committed.pools.get(POOL_ID)?.status, 'open');
    db.assertLedgerBalanced();
    await app.close();
  });

  it('rolls back and releases clients on validation, not-found, and mid-transaction errors', async () => {
    // 1. Wrong restaurant -> 404
    const dbWrongRest = new FakeTipPoolDb({ initialTotalCents: 2000 });
    const appWrongRest = await buildApp(dbWrongRest, {
      sub: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbb9999',
      staffId: MANAGER_ID,
      restaurantId: OTHER_RESTAURANT_ID,
      role: 'manager',
    });
    const res404Contrib = await appWrongRest.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/contributions`,
      payload: { staffId: SERVER_A, amountCents: 500, source: 'cash' },
    });
    assert.equal(res404Contrib.statusCode, 404);
    const res404Close = await appWrongRest.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/close`,
      payload: {},
    });
    assert.equal(res404Close.statusCode, 404);
    assert.equal(dbWrongRest.activeClients, 0);
    await appWrongRest.close();

    // 2. Inactive staff -> 400 and rollback
    const dbInactive = new FakeTipPoolDb({ initialTotalCents: 2000 });
    const appInactive = await buildApp(dbInactive);
    const resInactive = await appInactive.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/contributions`,
      payload: { staffId: INACTIVE_STAFF, amountCents: 500, source: 'cash' },
    });
    assert.equal(resInactive.statusCode, 400);
    assert.deepEqual(resInactive.json(), { error: 'Staff not found' });
    dbInactive.assertLedgerBalanced();
    await appInactive.close();

    // 3. Duplicate staffId in close allocations -> 400 and rollback
    const dbDup = new FakeTipPoolDb({ initialTotalCents: 2000 });
    const appDup = await buildApp(dbDup);
    const resDup = await appDup.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/close`,
      payload: {
        allocations: [
          { staffId: SERVER_A, points: 1 },
          { staffId: SERVER_A, points: 1 },
        ],
      },
    });
    assert.equal(resDup.statusCode, 400);
    assert.equal(dbDup.committed.pools.get(POOL_ID)?.status, 'open');
    dbDup.assertLedgerBalanced();
    await appDup.close();

    // 4. Mid-transaction DB failure during INSERT INTO tip_contributions -> rolls back UPDATE
    const dbFailContrib = new FakeTipPoolDb({
      initialTotalCents: 2000,
      failOnInsertTable: 'tip_contributions',
    });
    const appFailContrib = await buildApp(dbFailContrib);
    const resFailContrib = await appFailContrib.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/contributions`,
      payload: { staffId: SERVER_A, amountCents: 500, source: 'cash' },
    });
    assert.equal(resFailContrib.statusCode, 500);
    assert.equal(dbFailContrib.committed.pools.get(POOL_ID)?.total_cents, 2000);
    dbFailContrib.assertLedgerBalanced();
    await appFailContrib.close();

    // 5. Mid-transaction DB failure during INSERT INTO tip_payouts -> rolls back close UPDATE
    const dbFailPayout = new FakeTipPoolDb({
      initialTotalCents: 2000,
      failOnInsertTable: 'tip_payouts',
    });
    const appFailPayout = await buildApp(dbFailPayout);
    const resFailPayout = await appFailPayout.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/close`,
      payload: {},
    });
    assert.equal(resFailPayout.statusCode, 500);
    assert.equal(dbFailPayout.committed.pools.get(POOL_ID)?.status, 'open');
    assert.equal(dbFailPayout.committed.payouts.length, 0);
    dbFailPayout.assertLedgerBalanced();
    await appFailPayout.close();
  });

  it('auto-closes cleanly when staff cover multiple FOH roles in the same service period', async () => {
    const db = new FakeTipPoolDb({ initialTotalCents: 28000 });
    db.shifts = [
      // SERVER_A worked both host (0.5) and server (1.0) -> should get 1.0 once
      {
        service_period_id: PERIOD_ID,
        restaurant_id: RESTAURANT_ID,
        staff_id: SERVER_A,
        role_on_shift: 'host',
        status: 'closed',
      },
      {
        service_period_id: PERIOD_ID,
        restaurant_id: RESTAURANT_ID,
        staff_id: SERVER_A,
        role_on_shift: 'server',
        status: 'open',
      },
      // HOST_A worked both bartender (0.8) and host (0.5) -> should get 0.8 once
      {
        service_period_id: PERIOD_ID,
        restaurant_id: RESTAURANT_ID,
        staff_id: HOST_A,
        role_on_shift: 'bartender',
        status: 'open',
      },
      {
        service_period_id: PERIOD_ID,
        restaurant_id: RESTAURANT_ID,
        staff_id: HOST_A,
        role_on_shift: 'host',
        status: 'closed',
      },
      // MANAGER_ID worked a server shift -> should get 1.0 based on role_on_shift
      {
        service_period_id: PERIOD_ID,
        restaurant_id: RESTAURANT_ID,
        staff_id: MANAGER_ID,
        role_on_shift: 'server',
        status: 'open',
      },
      // SERVER_B was only scheduled (never worked) -> excluded
      {
        service_period_id: PERIOD_ID,
        restaurant_id: RESTAURANT_ID,
        staff_id: SERVER_B,
        role_on_shift: 'server',
        status: 'scheduled',
      },
    ];
    const app = await buildApp(db);

    const res = await app.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/close`,
      payload: {},
    });
    assert.equal(res.statusCode, 200);

    const body = res.json();
    assert.equal(body.pool.status, 'closed');
    assert.equal(body.payouts.length, 3);
    const byStaff = new Map<string, { points: number; amountCents: number }>(
      body.payouts.map((p: { staffId: string; points: number; amountCents: number }) => [
        p.staffId,
        { points: p.points, amountCents: p.amountCents },
      ]),
    );
    assert.equal(byStaff.get(SERVER_A)?.points, 1);
    assert.equal(byStaff.get(HOST_A)?.points, 0.8);
    assert.equal(byStaff.get(MANAGER_ID)?.points, 1);
    assert.equal(byStaff.has(SERVER_B), false);
    assert.equal(byStaff.get(SERVER_A)?.amountCents, 10000);
    assert.equal(byStaff.get(MANAGER_ID)?.amountCents, 10000);
    assert.equal(byStaff.get(HOST_A)?.amountCents, 8000);
    db.assertLedgerBalanced();
    await app.close();
  });

  it('rejects sub-0.01 points before DB insertion and accepts 0.01 points', async () => {
    const db = new FakeTipPoolDb({ initialTotalCents: 1000 });
    const app = await buildApp(db);

    for (const badPoints of [0, 0.001, 0.004, 0.009, -0.5]) {
      const badRes = await app.inject({
        method: 'POST',
        url: `/tip-pools/${POOL_ID}/close`,
        payload: {
          allocations: [{ staffId: SERVER_A, points: badPoints }],
        },
      });
      assert.equal(badRes.statusCode, 400, `expected 400 for points=${badPoints}`);
      assert.equal(db.committed.pools.get(POOL_ID)?.status, 'open');
      assert.equal(db.committed.payouts.length, 0);
    }

    const okRes = await app.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/close`,
      payload: {
        allocations: [{ staffId: SERVER_A, points: 0.01 }],
      },
    });
    assert.equal(okRes.statusCode, 200);
    assert.equal(okRes.json().payouts[0].points, 0.01);
    assert.equal(okRes.json().payouts[0].amountCents, 1000);
    db.assertLedgerBalanced();
    await app.close();
  });

  it('rejects allocations containing staff from another restaurant or unknown ids', async () => {
    const otherStaffId = 'cccccccc-cccc-4ccc-8ccc-cccccccc9999';
    const db = new FakeTipPoolDb({ initialTotalCents: 2000 });
    db.staff.set(otherStaffId, {
      id: otherStaffId,
      restaurant_id: OTHER_RESTAURANT_ID,
      display_name: 'Other Tenant Staff',
      active: true,
    });
    const app = await buildApp(db);

    const res = await app.inject({
      method: 'POST',
      url: `/tip-pools/${POOL_ID}/close`,
      payload: {
        allocations: [
          { staffId: SERVER_A, points: 1 },
          { staffId: otherStaffId, points: 1 },
        ],
      },
    });
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.json(), { error: 'Staff not found' });
    assert.equal(db.committed.pools.get(POOL_ID)?.status, 'open');
    assert.equal(db.committed.payouts.length, 0);
    db.assertLedgerBalanced();
    await app.close();
  });
});
