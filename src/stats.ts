import { addDays, bucketKey, bucketRange, daysBetween, localDate, weekday, type Granularity } from './dates';
import type { DayCount, LineDay, PullRequest, Repo, Snapshot } from './types';

export interface Range {
  /** Inclusive YYYY-MM-DD bounds. */
  from: string;
  to: string;
}

export const inRange = (day: string, r: Range) => day >= r.from && day <= r.to;

export function autoGranularity(r: Range): Granularity {
  const span = daysBetween(r.from, r.to);
  if (span <= 400) return 'week';
  if (span <= 365 * 12) return 'month';
  return 'quarter';
}

/** Counts per bucket, aligned with `bucketRange(r.from, r.to, g)`. Items outside the range are skipped. */
export function countByBucket<T>(
  items: readonly T[],
  day: (item: T) => string,
  r: Range,
  g: Granularity,
  weight: (item: T) => number = () => 1,
): number[] {
  const keys = bucketRange(r.from, r.to, g);
  const index = new Map(keys.map((k, i) => [k, i]));
  const out = new Array<number>(keys.length).fill(0);
  for (const item of items) {
    const d = day(item);
    if (!inRange(d, r)) continue;
    const i = index.get(bucketKey(d, g));
    if (i !== undefined) out[i] += weight(item);
  }
  return out;
}

export function cumulative(values: readonly number[], start = 0): number[] {
  let sum = start;
  return values.map((v) => (sum += v));
}

export interface Streak {
  length: number;
  start: string | null;
  end: string | null;
}

/**
 * Longest run of consecutive days with a contribution, and the run that is still going.
 * A run is still going if its last day is the calendar's last day or the one before it
 * (today may simply not have a contribution yet).
 */
export function streaks(calendar: readonly DayCount[]): { longest: Streak; current: Streak } {
  let longest: Streak = { length: 0, start: null, end: null };
  let run: Streak = { length: 0, start: null, end: null };
  let prev: string | null = null;
  for (const { date, count } of calendar) {
    if (count <= 0) continue;
    if (prev !== null && daysBetween(prev, date) === 1) {
      run = { length: run.length + 1, start: run.start, end: date };
    } else {
      run = { length: 1, start: date, end: date };
    }
    if (run.length > longest.length) longest = { ...run };
    prev = date;
  }
  const last = calendar.at(-1)?.date;
  const current = last && run.end && daysBetween(run.end, last) <= 1 ? run : { length: 0, start: null, end: null };
  return { longest, current };
}

/** Sunday-first totals. */
export function weekdayTotals(calendar: readonly DayCount[]): number[] {
  const out = [0, 0, 0, 0, 0, 0, 0];
  for (const d of calendar) out[weekday(d.date)] += d.count;
  return out;
}

/** 7 weekdays × 24 hours, in the viewer's time zone. */
export function punchcard(timestamps: readonly string[]): number[][] {
  const grid = Array.from({ length: 7 }, () => new Array<number>(24).fill(0));
  for (const iso of timestamps) {
    const d = new Date(iso);
    grid[d.getDay()][d.getHours()]++;
  }
  return grid;
}

export function median(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = s.length >> 1;
  return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
}

export function percentile(values: readonly number[], p: number): number | null {
  if (values.length === 0) return null;
  const s = [...values].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}

/** Sums `value` per `key`, largest first. */
export function rank<T>(items: readonly T[], key: (item: T) => string, value: (item: T) => number = () => 1) {
  const totals = new Map<string, number>();
  for (const item of items) totals.set(key(item), (totals.get(key(item)) ?? 0) + value(item));
  return [...totals].map(([name, total]) => ({ name, total })).sort((a, b) => b.total - a.total);
}

export interface CommitLines {
  oid: string;
  authoredDate: string;
  additions: number;
  deletions: number;
  parents: { totalCount: number };
}

export interface FileLines {
  filename: string;
  additions: number;
  deletions: number;
}

export interface CountedCommit {
  authoredDate: string;
  additions: number;
  deletions: number;
  /** Lines in data, lockfiles, generated and vendored files. */
  leftOut: number;
}

/**
 * A merge commit's diff against its first parent is the whole merged branch, often other
 * people's work, and the branch's own commits are counted already.
 */
export const isMerge = (c: CommitLines) => c.parents.totalCount > 1;

/**
 * Commits above this many lines get their file list read, to find the data in them.
 * Below it a commit counts whole: one request per commit would cost too much.
 */
const BULK_COMMIT_LINES = 1000;
/** A single file changing this much in one commit is data, generated or vendored. */
const BULK_FILE_LINES = 5000;
/**
 * More code than this in one commit, after data is taken out, is an import or a
 * generated dump: a project copied in from elsewhere, a vendored library, built pages.
 */
const DUMP_LINES = 20_000;
const DATA_DIR = /(^|\/)(node_modules|vendor|third_party|dist|build|Pods|\.venv|venv|site-packages|__pycache__|generated)\//i;
const DATA_NAME =
  /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|Gemfile\.lock|composer\.lock|poetry\.lock|Pipfile\.lock|uv\.lock|go\.sum|Podfile\.lock|packages\.lock\.json|gradle\.lockfile)$/i;
const DATA_EXT = /\.(json|jsonl|ndjson|geojson|csv|tsv|txt|dat|log|svg|map|ipynb|snap|lock|pbxproj|meta|unity|prefab|asset|mat|anim|controller)$|\.min\.(js|css)$/i;

export const needsFiles = (c: CommitLines) => c.additions + c.deletions > BULK_COMMIT_LINES;

export function isDataFile(f: FileLines): boolean {
  return f.additions + f.deletions > BULK_FILE_LINES || DATA_DIR.test(f.filename) || DATA_NAME.test(f.filename) || DATA_EXT.test(f.filename);
}

/**
 * A commit's lines of code. With its file list, data files are left out, and so is
 * whatever the list doesn't reach (GitHub lists at most 3,000 files). A commit that
 * still has more than `DUMP_LINES` is left out whole.
 */
export function countCommit(c: CommitLines, files: readonly FileLines[] | null): CountedCommit {
  if (!files) return { authoredDate: c.authoredDate, additions: c.additions, deletions: c.deletions, leftOut: 0 };
  let additions = 0;
  let deletions = 0;
  for (const f of files) {
    if (isDataFile(f)) continue;
    additions += f.additions;
    deletions += f.deletions;
  }
  if (additions + deletions > DUMP_LINES) additions = deletions = 0;
  return { authoredDate: c.authoredDate, additions, deletions, leftOut: c.additions + c.deletions - additions - deletions };
}

/** Lines per local day for one repository's counted commits. */
export function lineDays(repo: string, commits: readonly CountedCommit[]): LineDay[] {
  const perDay = new Map<string, LineDay>();
  for (const c of commits) {
    const date = localDate(c.authoredDate);
    let day = perDay.get(date);
    if (!day) perDay.set(date, (day = { date, repo, commits: 0, additions: 0, deletions: 0, leftOut: 0 }));
    day.commits++;
    day.additions += c.additions;
    day.deletions += c.deletions;
    day.leftOut += c.leftOut;
  }
  return [...perDay.values()];
}

export interface RepoLines {
  repo: string;
  commits: number;
  additions: number;
  deletions: number;
  leftOut: number;
}

/** Sums line counts per repository, most lines changed first. */
export function linesByRepo(days: readonly LineDay[]): RepoLines[] {
  const totals = new Map<string, RepoLines>();
  for (const d of days) {
    let t = totals.get(d.repo);
    if (!t) totals.set(d.repo, (t = { repo: d.repo, commits: 0, additions: 0, deletions: 0, leftOut: 0 }));
    t.commits += d.commits;
    t.additions += d.additions;
    t.deletions += d.deletions;
    t.leftOut += d.leftOut;
  }
  return [...totals.values()].sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions));
}

export interface Bin {
  label: string;
  /** Upper bound, exclusive. */
  max: number;
}

export function histogram(values: readonly number[], bins: readonly Bin[]): number[] {
  const out = new Array<number>(bins.length).fill(0);
  for (const v of values) {
    const i = bins.findIndex((b) => v < b.max);
    out[i === -1 ? bins.length - 1 : i]++;
  }
  return out;
}

const HOUR = 3_600_000;
export const MERGE_BINS: Bin[] = [
  { label: '< 1 h', max: HOUR },
  { label: '1–6 h', max: 6 * HOUR },
  { label: '6–24 h', max: 24 * HOUR },
  { label: '1–3 d', max: 72 * HOUR },
  { label: '3–7 d', max: 168 * HOUR },
  { label: '1–4 wk', max: 672 * HOUR },
  { label: '1 mo +', max: Infinity },
];

export const SIZE_BINS: Bin[] = [
  { label: '≤ 10', max: 11 },
  { label: '11–50', max: 51 },
  { label: '51–200', max: 201 },
  { label: '201–500', max: 501 },
  { label: '501–1k', max: 1001 },
  { label: '1k–5k', max: 5001 },
  { label: '5k +', max: Infinity },
];

export function mergeMs(pr: PullRequest): number | null {
  return pr.mergedAt ? new Date(pr.mergedAt).getTime() - new Date(pr.at).getTime() : null;
}

/** Bytes per language across the user's own non-fork repositories. */
export function languageBytes(repos: readonly Repo[]) {
  const totals = new Map<string, { size: number; color: string | null; repos: number }>();
  for (const repo of repos) {
    if (repo.isFork) continue;
    for (const l of repo.languages) {
      const t = totals.get(l.name) ?? { size: 0, color: l.color, repos: 0 };
      t.size += l.size;
      t.repos++;
      totals.set(l.name, t);
    }
  }
  return [...totals].map(([name, t]) => ({ name, ...t })).sort((a, b) => b.size - a.size);
}

/** Active days and the busiest single day inside a range. */
export function dayStats(calendar: readonly DayCount[]) {
  let active = 0;
  let best: DayCount | null = null;
  let total = 0;
  for (const d of calendar) {
    total += d.count;
    if (d.count > 0) active++;
    if (!best || d.count > best.count) best = d;
  }
  return { active, best: best && best.count > 0 ? best : null, total, days: calendar.length };
}

/** Rolling sum over the previous `window` days for each day of the calendar. */
export function rolling(calendar: readonly DayCount[], window: number): number[] {
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < calendar.length; i++) {
    sum += calendar[i].count;
    if (i >= window) sum -= calendar[i - window].count;
    out.push(sum);
  }
  return out;
}

export function rangeFor(choice: string, firstDay: string, lastDay: string): Range {
  if (choice === 'all') return { from: firstDay, to: lastDay };
  if (choice === '365') return { from: addDays(lastDay, -364), to: lastDay };
  return { from: `${choice}-01-01`, to: `${choice}-12-31` < lastDay ? `${choice}-12-31` : lastDay };
}

export const dayOf = (item: { at: string }) => localDate(item.at);

export interface YearRow {
  year: number;
  /** GitHub's own total: the contribution calendar summed over the year. */
  contributions: number;
  commits: number;
  prs: number;
  issues: number;
  reviews: number;
  reposCreated: number;
  /**
   * The part of GitHub's total with no item behind it: contributions in private
   * repositories the token can't open. Zero when the items add up to more.
   */
  hidden: number;
  /** How far the items exceed GitHub's total (their days fall in your time zone). */
  extra: number;
}

/**
 * Every per-year figure on the page comes from here, so a chart and a table can't
 * disagree. Items are counted from their lists; GitHub's calendar supplies the total
 * and whatever it counts that no list explains becomes `hidden`.
 */
export function yearRows(snap: Snapshot): YearRow[] {
  const rows = new Map<number, YearRow>();
  const row = (day: string) => {
    const year = Number(day.slice(0, 4));
    let r = rows.get(year);
    if (!r) {
      r = { year, contributions: 0, commits: 0, prs: 0, issues: 0, reviews: 0, reposCreated: 0, hidden: 0, extra: 0 };
      rows.set(year, r);
    }
    return r;
  };
  for (const d of snap.calendar) row(d.date).contributions += d.count;
  for (const c of snap.commitDays) row(c.date).commits += c.count;
  for (const x of snap.prs) row(dayOf(x)).prs++;
  for (const x of snap.issues) row(dayOf(x)).issues++;
  for (const x of snap.reviews) row(dayOf(x)).reviews++;
  for (const x of snap.reposCreated) row(dayOf(x)).reposCreated++;
  for (const r of rows.values()) {
    const items = r.commits + r.prs + r.issues + r.reviews + r.reposCreated;
    r.hidden = Math.max(0, r.contributions - items);
    r.extra = Math.max(0, items - r.contributions);
  }
  return [...rows.values()].sort((a, b) => a.year - b.year);
}
