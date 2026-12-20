import { describe, expect, it } from 'vitest';
import { addDays, bucketKey, bucketRange } from './dates';
import { countByBucket, countCommit, histogram, lineDays, linesByRepo, MERGE_BINS, rangeFor, streaks, yearRows } from './stats';
import type { Snapshot } from './types';

const days = (from: string, counts: number[]) => counts.map((count, i) => ({ date: addDays(from, i), count }));

describe('streaks', () => {
  it('runs across a year boundary and a leap day', () => {
    const cal = days('2023-12-30', [1, 1, 1, 1, 0]);
    expect(streaks(cal).longest).toEqual({ length: 4, start: '2023-12-30', end: '2024-01-02' });
    const leap = days('2024-02-28', [2, 3, 1]);
    expect(streaks(leap).longest.length).toBe(3);
  });

  it('keeps the current streak alive when today has nothing yet', () => {
    const cal = days('2024-05-01', [0, 3, 1, 4, 0]);
    expect(streaks(cal).current).toEqual({ length: 3, start: '2024-05-02', end: '2024-05-04' });
  });

  it('ends the current streak after a full empty day', () => {
    const cal = days('2024-05-01', [1, 1, 0, 0]);
    expect(streaks(cal).current.length).toBe(0);
    expect(streaks(cal).longest.length).toBe(2);
  });
});

describe('lines', () => {
  const commit = (additions: number, deletions: number) => ({
    oid: 'abc',
    authoredDate: '2025-03-01T12:00:00Z',
    additions,
    deletions,
    parents: { totalCount: 1 },
  });
  const file = (filename: string, additions: number, deletions = 0) => ({ filename, additions, deletions });

  it('leaves data, lockfiles, vendored code and huge files out of a commit', () => {
    const files = [
      file('src/app.ts', 300, 20),
      file('data/classes.json', 350_000),
      file('package-lock.json', 4000, 3000),
      file('public/vendor/lib.js', 900),
      file('public/pdf.worker.js', 176_000),
      file('styles.css', 80, 5),
    ];
    const c = commit(531_280, 3025);
    expect(countCommit(c, files)).toEqual({ authoredDate: c.authoredDate, additions: 380, deletions: 25, leftOut: 531_280 + 3025 - 405 });
  });

  it('counts a commit whole without its file list, and lines beyond the list as left out', () => {
    expect(countCommit(commit(900, 50), null)).toMatchObject({ additions: 900, deletions: 50, leftOut: 0 });
    expect(countCommit(commit(9000, 0), [file('src/a.ts', 1000)])).toMatchObject({ additions: 1000, deletions: 0, leftOut: 8000 });
  });

  it('leaves out a commit that imports a whole project in many small files', () => {
    const files = Array.from({ length: 900 }, (_, i) => file(`skills/s${i}/index.js`, 200));
    expect(countCommit(commit(180_000, 0), files)).toMatchObject({ additions: 0, deletions: 0, leftOut: 180_000 });
    expect(countCommit(commit(18_000, 0), files.slice(0, 90))).toMatchObject({ additions: 18_000, leftOut: 0 });
  });

  it('sums commits per day', () => {
    const days = lineDays('me/app', [
      { authoredDate: '2025-03-01T12:00:00Z', additions: 10, deletions: 2, leftOut: 0 },
      { authoredDate: '2025-03-01T13:00:00Z', additions: 5, deletions: 5, leftOut: 700 },
      { authoredDate: '2025-03-02T12:00:00Z', additions: 1, deletions: 0, leftOut: 0 },
    ]);
    expect(days).toEqual([
      { date: '2025-03-01', repo: 'me/app', commits: 2, additions: 15, deletions: 7, leftOut: 700 },
      { date: '2025-03-02', repo: 'me/app', commits: 1, additions: 1, deletions: 0, leftOut: 0 },
    ]);
  });

  it('totals per repository, most lines changed first', () => {
    const repos = linesByRepo([
      { date: '2025-03-01', repo: 'a/small', commits: 1, additions: 3, deletions: 1, leftOut: 0 },
      { date: '2025-03-01', repo: 'b/big', commits: 2, additions: 1, deletions: 50, leftOut: 9 },
      { date: '2025-03-02', repo: 'a/small', commits: 1, additions: 2, deletions: 0, leftOut: 0 },
    ]);
    expect(repos).toEqual([
      { repo: 'b/big', commits: 2, additions: 1, deletions: 50, leftOut: 9 },
      { repo: 'a/small', commits: 2, additions: 5, deletions: 1, leftOut: 0 },
    ]);
  });
});

describe('buckets', () => {
  it('starts weeks on Sunday and spans the range without gaps', () => {
    expect(bucketKey('2024-01-03', 'week')).toBe('2023-12-31');
    expect(bucketRange('2023-12-31', '2024-01-14', 'week')).toEqual(['2023-12-31', '2024-01-07', '2024-01-14']);
    expect(bucketRange('2023-11-15', '2024-02-01', 'month')).toEqual(['2023-11', '2023-12', '2024-01', '2024-02']);
    expect(bucketRange('2023-11-15', '2024-04-01', 'quarter')).toEqual(['2023-Q4', '2024-Q1', '2024-Q2']);
  });

  it('counts only items inside the range', () => {
    const items = ['2023-12-31', '2024-01-01', '2024-01-31', '2024-02-01'];
    const out = countByBucket(items, (d) => d, { from: '2024-01-01', to: '2024-01-31' }, 'month');
    expect(out).toEqual([2]);
  });

  it('clamps a year range to the last known day', () => {
    expect(rangeFor('2026', '2019-03-14', '2026-06-01')).toEqual({ from: '2026-01-01', to: '2026-06-01' });
    expect(rangeFor('365', '2019-03-14', '2024-12-31').from).toBe('2024-01-02');
  });
});

describe('histogram', () => {
  it('puts values past the last bound in the open-ended bin', () => {
    const hour = 3_600_000;
    const out = histogram([0, 2 * hour, 100 * 24 * hour], MERGE_BINS);
    expect(out[0]).toBe(1);
    expect(out[1]).toBe(1);
    expect(out.at(-1)).toBe(1);
  });
});

describe('yearRows', () => {
  const base = {
    commitDays: [{ date: '2025-03-01', repo: 'a/b', count: 5 }],
    prs: [{ at: '2025-03-02T12:00:00' }],
    issues: [{ at: '2025-03-03T12:00:00' }],
    reviews: [],
    reposCreated: [{ at: '2025-01-05T12:00:00', repo: 'a/b' }],
  };

  it('splits GitHub\'s yearly total into items plus a private remainder', () => {
    const snap = { ...base, calendar: [{ date: '2025-03-01', count: 10 }] } as unknown as Snapshot;
    const [y] = yearRows(snap);
    expect(y).toMatchObject({ year: 2025, contributions: 10, commits: 5, prs: 1, issues: 1, reposCreated: 1, hidden: 2, extra: 0 });
    expect(y.commits + y.prs + y.issues + y.reviews + y.reposCreated + y.hidden).toBe(y.contributions);
  });

  it('reports items beyond GitHub\'s total instead of a negative remainder', () => {
    const snap = { ...base, calendar: [{ date: '2025-03-01', count: 6 }] } as unknown as Snapshot;
    const [y] = yearRows(snap);
    expect(y.hidden).toBe(0);
    expect(y.extra).toBe(2);
  });
});
