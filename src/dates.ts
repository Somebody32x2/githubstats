/**
 * Days are plain YYYY-MM-DD strings. Arithmetic on them runs in UTC so daylight-saving
 * changes never shift a day; timestamps are turned into days in the viewer's time zone.
 */

export type Granularity = 'week' | 'month' | 'quarter' | 'year';

const pad = (n: number) => String(n).padStart(2, '0');

export function localDate(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function today(): string {
  return localDate(new Date().toISOString());
}

function parse(day: string): Date {
  return new Date(Date.UTC(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10))));
}

function format(d: Date): string {
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`;
}

export function addDays(day: string, n: number): string {
  const d = parse(day);
  d.setUTCDate(d.getUTCDate() + n);
  return format(d);
}

export function daysBetween(a: string, b: string): number {
  return Math.round((parse(b).getTime() - parse(a).getTime()) / 86_400_000);
}

/** 0 = Sunday, as on GitHub's calendar. */
export function weekday(day: string): number {
  return parse(day).getUTCDay();
}

export function bucketKey(day: string, g: Granularity): string {
  switch (g) {
    case 'week':
      return addDays(day, -weekday(day));
    case 'month':
      return day.slice(0, 7);
    case 'quarter':
      return `${day.slice(0, 4)}-Q${Math.floor((Number(day.slice(5, 7)) - 1) / 3) + 1}`;
    case 'year':
      return day.slice(0, 4);
  }
}

/** Every bucket from the one holding `from` to the one holding `to`, with no gaps. */
export function bucketRange(from: string, to: string, g: Granularity): string[] {
  const keys: string[] = [];
  let key = bucketKey(from, g);
  const last = bucketKey(to, g);
  let guard = 0;
  while (guard++ < 5000) {
    keys.push(key);
    if (key === last) break;
    key = nextBucket(key, g);
  }
  return keys;
}

function nextBucket(key: string, g: Granularity): string {
  switch (g) {
    case 'week':
      return addDays(key, 7);
    case 'month': {
      const y = Number(key.slice(0, 4));
      const m = Number(key.slice(5, 7));
      return m === 12 ? `${y + 1}-01` : `${y}-${pad(m + 1)}`;
    }
    case 'quarter': {
      const y = Number(key.slice(0, 4));
      const q = Number(key.slice(6));
      return q === 4 ? `${y + 1}-Q1` : `${y}-Q${q + 1}`;
    }
    case 'year':
      return String(Number(key) + 1);
  }
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function monthName(m: number): string {
  return MONTHS[m];
}

/** Short axis label. */
export function bucketLabel(key: string, g: Granularity): string {
  switch (g) {
    case 'week':
      return `${MONTHS[Number(key.slice(5, 7)) - 1]} ${Number(key.slice(8, 10))}`;
    case 'month':
      return `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(2, 4)}`;
    case 'quarter':
      return `${key.slice(5)} ${key.slice(2, 4)}`;
    case 'year':
      return key;
  }
}

/** Long label for tooltips. */
export function bucketTitle(key: string, g: Granularity): string {
  switch (g) {
    case 'week':
      return `Week of ${formatDay(key)}`;
    case 'month':
      return `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
    case 'quarter':
      return `${key.slice(5)} ${key.slice(0, 4)}`;
    case 'year':
      return key;
  }
}

export function formatDay(day: string): string {
  return `${MONTHS[Number(day.slice(5, 7)) - 1]} ${Number(day.slice(8, 10))}, ${day.slice(0, 4)}`;
}

/** "Nov 26 – Dec 21, 2023", with the year once when both days share it. */
export function formatSpan(from: string, to: string): string {
  if (from.slice(0, 4) !== to.slice(0, 4)) return `${formatDay(from)} – ${formatDay(to)}`;
  return `${MONTHS[Number(from.slice(5, 7)) - 1]} ${Number(from.slice(8, 10))} – ${formatDay(to)}`;
}
