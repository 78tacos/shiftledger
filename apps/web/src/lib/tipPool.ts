import type { Shift, StaffRole } from '../types';

export type PointDraftRow = {
  staffId: string;
  name: string;
  role: StaffRole;
  points: number;
};

export function defaultPointsForRole(role: StaffRole): number {
  switch (role) {
    case 'server':
      return 1;
    case 'bartender':
      return 0.8;
    case 'host':
      return 0.5;
    case 'cook':
      return 0;
    case 'manager':
      return 0;
    default: {
      const _never: never = role;
      return _never;
    }
  }
}

/**
 * Build the default FOH points preview for a service period exclusively from
 * worked shifts (status 'open' or 'closed'), using each shift's `roleOnShift`.
 * When a worker covers multiple FOH roles in the same period, uses the highest
 * role point value (matching the API's auto-close derivation).
 */
export function buildPointDraft(shifts: Shift[], servicePeriodId: string): PointDraftRow[] {
  const byStaff = new Map<string, PointDraftRow>();
  for (const shift of shifts) {
    if (shift.servicePeriodId !== servicePeriodId) {
      continue;
    }
    if (shift.status !== 'open' && shift.status !== 'closed') {
      continue;
    }
    const points = defaultPointsForRole(shift.roleOnShift);
    if (points <= 0) {
      continue;
    }
    const existing = byStaff.get(shift.staffId);
    if (!existing || points > existing.points) {
      byStaff.set(shift.staffId, {
        staffId: shift.staffId,
        name: shift.displayName,
        role: shift.roleOnShift,
        points,
      });
    }
  }
  return Array.from(byStaff.values()).sort((a, b) => a.name.localeCompare(b.name));
}

export type TipPoolPeriodLoadResult<TPool> = {
  bundle: TPool | null;
  shifts: Shift[];
  poolError: string | null;
  shiftsError: string | null;
};

/**
 * Fetch the tip pool and shift list independently so a shift-list error never
 * discards a successfully loaded tip pool or blocks contributions / close.
 */
export async function loadTipPoolPeriod<TPool>(
  fetchPool: () => Promise<TPool>,
  fetchShifts: () => Promise<{ shifts: Shift[] }>,
): Promise<TipPoolPeriodLoadResult<TPool>> {
  const [poolResult, shiftsResult] = await Promise.allSettled([fetchPool(), fetchShifts()]);

  if (poolResult.status === 'rejected') {
    return {
      bundle: null,
      shifts: [],
      poolError: poolResult.reason instanceof Error ? poolResult.reason.message : 'Failed to load pool',
      shiftsError: null,
    };
  }

  if (shiftsResult.status === 'rejected') {
    return {
      bundle: poolResult.value,
      shifts: [],
      poolError: null,
      shiftsError:
        shiftsResult.reason instanceof Error
          ? shiftsResult.reason.message
          : 'Could not load worked shifts for points preview',
    };
  }

  return {
    bundle: poolResult.value,
    shifts: shiftsResult.value.shifts,
    poolError: null,
    shiftsError: null,
  };
}
