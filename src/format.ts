const whole = new Intl.NumberFormat(undefined, { maximumFractionDigits: 0 });
const oneDp = new Intl.NumberFormat(undefined, { maximumFractionDigits: 1 });
const compactFmt = new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 });

export const num = (n: number) => whole.format(n);
export const dec = (n: number) => oneDp.format(n);
export const compact = (n: number) => (Math.abs(n) < 10_000 ? whole.format(n) : compactFmt.format(n));
export const pct = (part: number, total: number) => (total > 0 ? `${oneDp.format((part / total) * 100)}%` : '–');

export function duration(ms: number | null): string {
  if (ms === null) return '–';
  const h = ms / 3_600_000;
  if (h < 1) return `${Math.max(1, Math.round(ms / 60_000))} min`;
  if (h < 48) return `${oneDp.format(h)} h`;
  const d = h / 24;
  if (d < 60) return `${oneDp.format(d)} days`;
  return `${oneDp.format(d / 30.44)} months`;
}

export function bytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 ** 2) return `${oneDp.format(n / 1024)} KB`;
  if (n < 1024 ** 3) return `${oneDp.format(n / 1024 ** 2)} MB`;
  return `${oneDp.format(n / 1024 ** 3)} GB`;
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${num(n)} ${n === 1 ? one : many}`;
}

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };

/** Every string that came from GitHub goes through this before it reaches innerHTML. */
export function esc(value: unknown): string {
  return String(value ?? '').replace(/[&<>"']/g, (c) => ESC[c]);
}

/** Hex colours from GitHub's language list, checked before they land in a style attribute. */
export function safeColor(color: string | null | undefined, fallback = 'var(--muted)'): string {
  return color && /^#[0-9a-f]{3,8}$/i.test(color) ? color : fallback;
}
