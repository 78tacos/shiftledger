export function formatCents(cents: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
  }).format(cents / 100);
}

export function formatHours(hours: number): string {
  return `${hours.toFixed(2)} h`;
}

export function isoDate(timeZone: string, d = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(d);
  const field = (type: 'year' | 'month' | 'day') =>
    parts.find((part) => part.type === type)!.value;
  return `${field('year')}-${field('month')}-${field('day')}`;
}

/** Last Friday, always distinct from today (if today is Friday, go back a week). */
export function lastFriday(timeZone: string, from = new Date()): string {
  // Represent the restaurant's calendar day in UTC for date arithmetic. This
  // avoids both browser-zone lookups and elapsed-hour math across DST.
  const day = new Date(`${isoDate(timeZone, from)}T00:00:00Z`);
  const delta = (day.getUTCDay() + 2) % 7 || 7;
  day.setUTCDate(day.getUTCDate() - delta);
  return day.toISOString().slice(0, 10);
}

export function formatTime(iso: string | null, timeZone: string): string {
  if (!iso) return '—';
  return new Intl.DateTimeFormat('en-US', {
    hour: 'numeric',
    minute: '2-digit',
    timeZone,
  }).format(new Date(iso));
}

export function formatDate(isoDateStr: string): string {
  const [y, m, d] = isoDateStr.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  }).format(new Date(y, m - 1, d));
}

export function roleLabel(role: string): string {
  switch (role) {
    case 'server':
      return 'Server';
    case 'cook':
      return 'Cook';
    case 'host':
      return 'Host';
    case 'bartender':
      return 'Bartender';
    case 'manager':
      return 'Manager';
    default: {
      const _never: never = role as never;
      return _never;
    }
  }
}

export function statusLabel(status: string): string {
  switch (status) {
    case 'scheduled':
      return 'Scheduled';
    case 'open':
      return 'On floor';
    case 'closed':
      return 'Closed';
    case 'no_show':
      return 'No show';
    default: {
      const _never: never = status as never;
      return _never;
    }
  }
}
