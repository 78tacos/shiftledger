import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Shift } from '../types';
import { buildPointDraft, defaultPointsForRole, loadTipPoolPeriod } from './tipPool.ts';

function makeShift(overrides: Partial<Shift> & Pick<Shift, 'id' | 'staffId' | 'displayName'>): Shift {
  return {
    restaurantId: 'rest-1',
    staffRole: 'server',
    servicePeriodId: 'period-dinner',
    serviceDate: '2026-05-01',
    periodLabel: 'dinner',
    roleOnShift: 'server',
    status: 'open',
    scheduledStart: '2026-05-01T21:00:00Z',
    scheduledEnd: '2026-05-02T03:00:00Z',
    clockInAt: '2026-05-01T21:00:00Z',
    clockOutAt: null,
    notes: null,
    ...overrides,
  };
}

describe('web tipPool buildPointDraft', () => {
  it('excludes scheduled, no_show, other service periods, and BOH/manager roles', () => {
    const shifts: Shift[] = [
      makeShift({ id: 's1', staffId: 'u1', displayName: 'Luca', roleOnShift: 'server', status: 'open' }),
      makeShift({ id: 's2', staffId: 'u2', displayName: 'Priya', roleOnShift: 'server', status: 'scheduled' }),
      makeShift({ id: 's3', staffId: 'u3', displayName: 'Diego', roleOnShift: 'server', status: 'no_show' }),
      makeShift({ id: 's4', staffId: 'u4', displayName: 'Noor', roleOnShift: 'host', status: 'closed' }),
      makeShift({ id: 's5', staffId: 'u5', displayName: 'Tomas', staffRole: 'cook', roleOnShift: 'cook', status: 'open' }),
      makeShift({
        id: 's6',
        staffId: 'u6',
        displayName: 'Lunch Server',
        servicePeriodId: 'period-lunch',
        roleOnShift: 'server',
        status: 'closed',
      }),
    ];

    const draft = buildPointDraft(shifts, 'period-dinner');
    assert.deepEqual(draft, [
      { staffId: 'u1', name: 'Luca', role: 'server', points: 1 },
      { staffId: 'u4', name: 'Noor', role: 'host', points: 0.5 },
    ]);
  });

  it('uses roleOnShift so a cook or manager covering an FOH shift is included', () => {
    const shifts: Shift[] = [
      makeShift({
        id: 's1',
        staffId: 'u-cook',
        displayName: 'Tomas',
        staffRole: 'cook',
        roleOnShift: 'bartender',
        status: 'open',
      }),
      makeShift({
        id: 's2',
        staffId: 'u-mgr',
        displayName: 'Maya',
        staffRole: 'manager',
        roleOnShift: 'server',
        status: 'closed',
      }),
    ];

    const draft = buildPointDraft(shifts, 'period-dinner');
    assert.deepEqual(draft, [
      { staffId: 'u-mgr', name: 'Maya', role: 'server', points: 1 },
      { staffId: 'u-cook', name: 'Tomas', role: 'bartender', points: 0.8 },
    ]);
  });

  it('deduplicates multi-role shifts in the same period using the highest FOH role points', () => {
    const shifts: Shift[] = [
      makeShift({ id: 's1', staffId: 'u1', displayName: 'Luca', roleOnShift: 'host', status: 'closed' }),
      makeShift({ id: 's2', staffId: 'u1', displayName: 'Luca', roleOnShift: 'server', status: 'open' }),
      makeShift({ id: 's3', staffId: 'u2', displayName: 'Noor', roleOnShift: 'bartender', status: 'open' }),
      makeShift({ id: 's4', staffId: 'u2', displayName: 'Noor', roleOnShift: 'host', status: 'closed' }),
    ];

    const draft = buildPointDraft(shifts, 'period-dinner');
    assert.deepEqual(draft, [
      { staffId: 'u1', name: 'Luca', role: 'server', points: 1 },
      { staffId: 'u2', name: 'Noor', role: 'bartender', points: 0.8 },
    ]);
  });

  it('matches role defaults', () => {
    assert.equal(defaultPointsForRole('server'), 1);
    assert.equal(defaultPointsForRole('bartender'), 0.8);
    assert.equal(defaultPointsForRole('host'), 0.5);
    assert.equal(defaultPointsForRole('cook'), 0);
    assert.equal(defaultPointsForRole('manager'), 0);
  });
});

describe('web tipPool loadTipPoolPeriod', () => {
  const samplePool = { pool: { id: 'pool-1', status: 'open' }, contributions: [], payouts: [] };

  it('returns both pool and shifts when both requests succeed', async () => {
    const shift = makeShift({ id: 's1', staffId: 'u1', displayName: 'Luca' });
    const res = await loadTipPoolPeriod(
      async () => samplePool,
      async () => ({ shifts: [shift] }),
    );
    assert.deepEqual(res, {
      bundle: samplePool,
      shifts: [shift],
      poolError: null,
      shiftsError: null,
    });
  });

  it('preserves the tip pool when the shifts request fails', async () => {
    const res = await loadTipPoolPeriod(
      async () => samplePool,
      async () => {
        throw new Error('Shifts service unavailable');
      },
    );
    assert.equal(res.bundle, samplePool);
    assert.deepEqual(res.shifts, []);
    assert.equal(res.poolError, null);
    assert.equal(res.shiftsError, 'Shifts service unavailable');
  });

  it('reports poolError and clears bundle when the pool request fails', async () => {
    const shift = makeShift({ id: 's1', staffId: 'u1', displayName: 'Luca' });
    const res = await loadTipPoolPeriod(
      async () => {
        throw new Error('Pool not found');
      },
      async () => ({ shifts: [shift] }),
    );
    assert.equal(res.bundle, null);
    assert.deepEqual(res.shifts, []);
    assert.equal(res.poolError, 'Pool not found');
    assert.equal(res.shiftsError, null);
  });
});
