import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MIN_POINTS, computePayouts, defaultAllocationsFromShifts, defaultPointsForRole } from './tips.ts';

describe('computePayouts', () => {
  it('splits the Friday demo pool (24750 cents, 3 servers + host 0.5) with no leftover cents', () => {
    const luca = 'cccccccc-cccc-4ccc-8ccc-cccccccc0002';
    const priya = 'cccccccc-cccc-4ccc-8ccc-cccccccc0003';
    const diego = 'cccccccc-cccc-4ccc-8ccc-cccccccc0004';
    const noor = 'cccccccc-cccc-4ccc-8ccc-cccccccc0005';

    const payouts = computePayouts(24750, [
      { staffId: luca, points: 1 },
      { staffId: priya, points: 1 },
      { staffId: diego, points: 1 },
      { staffId: noor, points: 0.5 },
    ]);

    const byId = Object.fromEntries(payouts.map((p) => [p.staffId, p.amountCents]));
    assert.equal(payouts.reduce((sum, p) => sum + p.amountCents, 0), 24750);
    assert.equal(byId[luca], 7072);
    assert.equal(byId[priya], 7071);
    assert.equal(byId[diego], 7071);
    assert.equal(byId[noor], 3536);
  });

  it('returns zeros when the pool is empty', () => {
    const payouts = computePayouts(0, [{ staffId: 'a', points: 1 }]);
    assert.deepEqual(payouts, [{ staffId: 'a', points: 1, amountCents: 0 }]);
  });

  it('gives leftover cents to the largest remainder', () => {
    const payouts = computePayouts(100, [
      { staffId: 'host', points: 1 },
      { staffId: 'server', points: 2 },
    ]);
    assert.equal(payouts.reduce((sum, p) => sum + p.amountCents, 0), 100);
    const server = payouts.find((p) => p.staffId === 'server');
    const host = payouts.find((p) => p.staffId === 'host');
    assert.equal(server?.amountCents, 67);
    assert.equal(host?.amountCents, 33);
  });

  it('rejects empty allocations and points below MIN_POINTS (0.01)', () => {
    assert.equal(MIN_POINTS, 0.01);
    assert.throws(() => computePayouts(10, []), /at least one allocation/);
    for (const badPoints of [0, -1, 0.001, 0.004, 0.009, Number.NaN, Number.POSITIVE_INFINITY]) {
      assert.throws(
        () => computePayouts(10, [{ staffId: 'a', points: badPoints }]),
        /points must be >= 0\.01/,
        `expected points=${badPoints} to be rejected`,
      );
    }
  });

  it('accepts minimum points (0.01) and normalizes points to 2 decimal places', () => {
    const payouts = computePayouts(100, [
      { staffId: 'a', points: 0.01 },
      { staffId: 'b', points: 0.01 },
    ]);
    assert.deepEqual(payouts, [
      { staffId: 'a', points: 0.01, amountCents: 50 },
      { staffId: 'b', points: 0.01, amountCents: 50 },
    ]);

    const rounded = computePayouts(100, [{ staffId: 'a', points: 1.234 }]);
    assert.deepEqual(rounded, [{ staffId: 'a', points: 1.23, amountCents: 100 }]);
  });
});

describe('defaultPointsForRole', () => {
  it('uses FOH points and zero for BOH/manager', () => {
    assert.equal(defaultPointsForRole('server'), 1);
    assert.equal(defaultPointsForRole('bartender'), 0.8);
    assert.equal(defaultPointsForRole('host'), 0.5);
    assert.equal(defaultPointsForRole('cook'), 0);
    assert.equal(defaultPointsForRole('manager'), 0);
  });
});

describe('defaultAllocationsFromShifts', () => {
  it('aggregates multi-role shifts per staffId using the highest FOH role points', () => {
    const allocations = defaultAllocationsFromShifts([
      { staffId: 'staff-1', roleOnShift: 'host' },
      { staffId: 'staff-1', roleOnShift: 'server' },
      { staffId: 'staff-2', roleOnShift: 'bartender' },
      { staffId: 'staff-2', roleOnShift: 'host' },
      { staffId: 'staff-3', roleOnShift: 'cook' },
      { staffId: 'staff-3', roleOnShift: 'bartender' },
      { staffId: 'staff-4', roleOnShift: 'cook' },
      { staffId: 'staff-4', roleOnShift: 'manager' },
    ]);

    assert.deepEqual(allocations, [
      { staffId: 'staff-1', points: 1 },
      { staffId: 'staff-2', points: 0.8 },
      { staffId: 'staff-3', points: 0.8 },
    ]);

    const payouts = computePayouts(2600, allocations);
    assert.equal(payouts.length, 3);
    assert.equal(payouts.reduce((sum, p) => sum + p.amountCents, 0), 2600);
  });
});
