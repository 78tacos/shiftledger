import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isoDate, lastFriday } from '../src/lib/format.ts';

describe('restaurant calendar dates', () => {
  it('uses the restaurant date across a UTC day and year boundary', () => {
    const at = new Date('2027-01-01T03:30:00Z');
    assert.equal(isoDate('America/Chicago', at), '2026-12-31');
    assert.equal(isoDate('Asia/Tokyo', at), '2027-01-01');
  });

  it('does not skip a week when Friday UTC is still Thursday at the restaurant', () => {
    const at = new Date('2026-03-06T02:30:00Z');
    assert.equal(lastFriday('America/Chicago', at), '2026-02-27');
  });

  it('uses the previous Friday on the restaurant’s Friday', () => {
    const at = new Date('2026-03-07T02:30:00Z');
    assert.equal(lastFriday('America/Chicago', at), '2026-02-27');
  });

  it('walks calendar days through the spring clock change', () => {
    const at = new Date('2026-03-09T05:15:00Z');
    assert.equal(lastFriday('America/Chicago', at), '2026-03-06');
  });
});
