import { addDays, daysBetween, localDate, today, weekday } from './dates';
import type { Comment, CommitDay, DayCount, Dated, Issue, LineDay, PullRequest, Repo, Review, Snapshot, Starred } from './types';

/**
 * A made-up account, generated the same way every time, so the dashboard can be seen
 * without a token. The UI marks it as sample data wherever it appears.
 */
export function sampleSnapshot(): Snapshot {
  let seed = 0x5eed;
  const rand = () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = <T>(items: readonly T[], weights?: readonly number[]): T => {
    if (!weights) return items[Math.floor(rand() * items.length)];
    let x = rand() * weights.reduce((a, b) => a + b, 0);
    for (let i = 0; i < items.length; i++) if ((x -= weights[i]) < 0) return items[i];
    return items[items.length - 1];
  };
  const poisson = (lambda: number) => {
    let k = 0;
    let p = Math.exp(-lambda);
    let s = p;
    const u = rand();
    while (u > s && k < 60) {
      k++;
      p *= lambda / k;
      s += p;
    }
    return k;
  };
  const logNormal = (medianValue: number, spread: number) => medianValue * Math.exp(spread * Math.sqrt(-2 * Math.log(rand() || 1e-9)) * Math.cos(2 * Math.PI * rand()));
  /** A timestamp on `day` in the viewer's zone, at a working-hours-heavy hour. */
  const at = (day: string) => {
    const hour = pick([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 0, 1], [1, 3, 6, 9, 9, 5, 8, 10, 10, 9, 7, 4, 3, 4, 5, 4, 3, 2, 1]);
    const d = new Date(Number(day.slice(0, 4)), Number(day.slice(5, 7)) - 1, Number(day.slice(8, 10)), hour, Math.floor(rand() * 60), Math.floor(rand() * 60));
    return d.toISOString();
  };

  const login = 'sample-user';
  const joined = '2019-03-14';
  const end = today();
  const own = (name: string) => `${login}/${name}`;
  const langs = {
    TypeScript: '#3178c6',
    Rust: '#dea584',
    Go: '#00ADD8',
    Python: '#3572A5',
    Shell: '#89e051',
    CSS: '#663399',
    Lua: '#000080',
  } as const;
  type Lang = keyof typeof langs;
  const repoSpecs: { name: string; lang: Lang; created: string; stars: number; hitDay?: string; fork?: boolean }[] = [
    { name: 'tidewater', lang: 'Rust', created: '2021-05-02', stars: 1840, hitDay: '2022-09-20' },
    { name: 'quill-cli', lang: 'Go', created: '2020-02-11', stars: 412, hitDay: '2020-06-03' },
    { name: 'dotfiles', lang: 'Shell', created: '2019-03-20', stars: 57 },
    { name: 'pagewright', lang: 'TypeScript', created: '2023-01-15', stars: 268, hitDay: '2024-04-10' },
    { name: 'sparrow-ui', lang: 'TypeScript', created: '2022-02-03', stars: 133 },
    { name: 'mapreduce-notes', lang: 'Python', created: '2019-08-28', stars: 21 },
    { name: 'nvim-config', lang: 'Lua', created: '2020-11-30', stars: 39 },
    { name: 'tiny-kv', lang: 'Rust', created: '2024-06-18', stars: 96 },
    { name: 'site', lang: 'CSS', created: '2019-05-05', stars: 4 },
    { name: 'advent-solutions', lang: 'Go', created: '2021-12-01', stars: 12 },
    { name: 'linkcheck', lang: 'Python', created: '2025-03-09', stars: 48 },
    { name: 'react', lang: 'TypeScript', created: '2020-07-14', stars: 0, fork: true },
  ];
  const external = ['acme/build-tools', 'openlab/docs', 'rustling/hyperline', 'gofer/router', 'pyweave/pyweave', 'nightjar/editor'];

  // Activity level rises over the years, with holidays and a quieter stretch.
  const level = (day: string) => {
    const years = daysBetween(joined, day) / 365;
    let l = 1.2 + Math.min(years, 4) * 0.9;
    const md = day.slice(5);
    if (md >= '12-22' || md <= '01-02') l *= 0.25;
    if (md >= '08-01' && md <= '08-14') l *= 0.3;
    if (day >= '2023-05-01' && day <= '2023-07-15') l *= 0.45;
    const w = weekday(day);
    if (w === 0 || w === 6) l *= 0.35;
    return l;
  };

  const commitDays: CommitDay[] = [];
  const commitTimes: string[] = [];
  const prs: PullRequest[] = [];
  const issues: Issue[] = [];
  const reviews: Review[] = [];
  const comments: Comment[] = [];
  const starred: Starred[] = [];
  const days: string[] = [];
  for (let d = joined; d <= end; d = addDays(d, 1)) days.push(d);

  for (const day of days) {
    const l = level(day);
    const active = rand() < Math.min(0.92, 0.35 + l * 0.12);
    if (!active) continue;
    const liveRepos = repoSpecs.filter((r) => r.created <= day && !r.fork);
    const weights = liveRepos.map((r) => (r.created > addDays(day, -400) ? 4 : 1) * (r.stars > 100 ? 2 : 1));
    const n = poisson(l * 1.6);
    if (n > 0 && liveRepos.length) {
      const first = pick(liveRepos, weights);
      const main = Math.max(1, Math.round(n * 0.7));
      commitDays.push({ date: day, repo: own(first.name), count: main });
      let total = main;
      if (n > 3 && liveRepos.length > 1) {
        const rest = Math.round(n * 0.3) || 1;
        commitDays.push({ date: day, repo: own(pick(liveRepos).name), count: rest });
        total += rest;
      }
      for (let k = 0; k < total; k++) commitTimes.push(at(day));
    }
    for (let i = poisson(l * 0.14); i > 0; i--) {
      const ownRepo = rand() < 0.55 && liveRepos.length > 0;
      const repo = ownRepo ? own(pick(liveRepos, weights).name) : pick(external);
      const created = at(day);
      const age = daysBetween(day, end);
      const roll = rand();
      const state: PullRequest['state'] = age < 14 && roll < 0.5 ? 'OPEN' : roll < 0.8 ? 'MERGED' : roll < 0.93 ? 'CLOSED' : age < 60 ? 'OPEN' : 'MERGED';
      const closeAfter = Math.min(logNormal(ownRepo ? 5 : 30, 1.4), 24 * 90) * 3_600_000;
      const closedAt = state === 'OPEN' ? null : new Date(Math.min(new Date(created).getTime() + closeAfter, Date.now())).toISOString();
      const size = Math.max(1, Math.round(logNormal(90, 1.3)));
      prs.push({
        at: created,
        repo,
        owner: repo.split('/')[0],
        number: 1 + Math.floor(rand() * 900),
        title: pick(['Fix flaky test in', 'Add option to', 'Refactor', 'Speed up', 'Document', 'Handle empty input in', 'Bump deps for']) + ' ' + pick(['parser', 'cache', 'CLI flags', 'config loader', 'renderer', 'retry logic', 'README']),
        url: `https://github.com/${repo}/pull/1`,
        state,
        draft: state === 'OPEN' && rand() < 0.3,
        mergedAt: state === 'MERGED' ? closedAt : null,
        closedAt,
        additions: Math.round(size * (0.55 + rand() * 0.4)),
        deletions: Math.round(size * rand() * 0.45),
        files: 1 + Math.floor(Math.sqrt(size) / 2),
        commits: 1 + poisson(1.8),
        comments: poisson(ownRepo ? 0.8 : 2.5),
        reviews: ownRepo ? poisson(0.4) : 1 + poisson(1.2),
      });
    }
    for (let i = poisson(l * 0.05); i > 0; i--) {
      const repo = rand() < 0.6 ? pick(external) : own(pick(liveRepos.length ? liveRepos : repoSpecs).name);
      const created = at(day);
      const closed = rand() < 0.72 && daysBetween(day, end) > 3;
      issues.push({
        at: created,
        repo,
        owner: repo.split('/')[0],
        number: 1 + Math.floor(rand() * 2000),
        title: 'Sample issue',
        url: `https://github.com/${repo}/issues/1`,
        state: closed ? 'CLOSED' : 'OPEN',
        closedAt: closed ? new Date(Math.min(new Date(created).getTime() + logNormal(70, 1.6) * 3_600_000, Date.now())).toISOString() : null,
        comments: poisson(2.2),
      });
    }
    if (day >= '2020-09-01') {
      for (let i = poisson(l * 0.18); i > 0; i--) {
        reviews.push({ at: at(day), repo: rand() < 0.5 ? pick(external) : own(pick(liveRepos).name), state: pick(['APPROVED', 'COMMENTED', 'CHANGES_REQUESTED'], [6, 3, 1]) });
      }
    }
    for (let i = poisson(l * 0.5); i > 0; i--) {
      const discussion = day >= '2021-06-01' && rand() < 0.12;
      comments.push({ at: at(day), repo: rand() < 0.55 ? pick(external) : own(pick(liveRepos.length ? liveRepos : repoSpecs).name), kind: discussion ? 'discussion' : 'issue', reactions: poisson(0.7) });
    }
    for (let i = poisson(0.25 + l * 0.05); i > 0; i--) {
      const lang = pick(Object.keys(langs) as Lang[], [5, 4, 3, 2, 1, 1, 1]);
      starred.push({ at: at(day), repo: `${pick(['ferris', 'hexa', 'lumen', 'orbit', 'pine', 'quartz', 'tern', 'vale'])}/${pick(['kit', 'db', 'ui', 'cli', 'rs', 'lab', 'core'])}`, language: lang, color: langs[lang], stars: Math.round(logNormal(2500, 1.5)) });
    }
  }

  // Stars arrive slowly, with one burst on the day a repository got shared around.
  const stars: Dated[] = [];
  const forks: Dated[] = [];
  for (const spec of repoSpecs) {
    const span = daysBetween(spec.created, end);
    for (let i = 0; i < spec.stars; i++) {
      let offset: number;
      if (spec.hitDay && rand() < 0.45) {
        offset = daysBetween(spec.created, spec.hitDay) + Math.floor(-Math.log(rand() || 1e-9) * 4);
      } else {
        offset = Math.floor(Math.sqrt(rand()) * span);
      }
      const day = addDays(spec.created, Math.min(span, Math.max(0, offset)));
      stars.push({ at: at(day), repo: own(spec.name) });
      if (rand() < 0.11) forks.push({ at: at(addDays(day, Math.floor(rand() * 20))), repo: own(spec.name) });
    }
  }
  stars.sort((a, b) => a.at.localeCompare(b.at));
  forks.sort((a, b) => a.at.localeCompare(b.at));
  for (const list of [prs, issues, reviews, comments, starred]) list.sort((a, b) => a.at.localeCompare(b.at));

  const lastPush = new Map<string, string>();
  for (const c of commitDays) lastPush.set(c.repo, c.date);
  const repos: Repo[] = repoSpecs.map((spec) => {
    const name = own(spec.name);
    const size = Math.round(logNormal(400_000, 1));
    return {
      name,
      url: `https://github.com/${name}`,
      description: null,
      isFork: !!spec.fork,
      isPrivate: false,
      isArchived: spec.name === 'mapreduce-notes',
      stars: stars.filter((s) => s.repo === name).length,
      forks: forks.filter((s) => s.repo === name).length,
      watchers: Math.round(spec.stars / 12) + 1,
      openIssues: Math.round(spec.stars / 40),
      createdAt: new Date(`${spec.created}T12:00:00`).toISOString(),
      pushedAt: new Date(`${lastPush.get(name) ?? spec.created}T18:00:00`).toISOString(),
      language: spec.lang,
      languageColor: langs[spec.lang],
      languages: [
        { name: spec.lang, color: langs[spec.lang], size },
        ...(spec.lang === 'Shell' ? [] : [{ name: 'Shell', color: langs.Shell, size: Math.round(size * 0.04) }]),
        ...(spec.lang === 'TypeScript' ? [{ name: 'CSS', color: langs.CSS, size: Math.round(size * 0.2) }] : []),
      ],
      diskKb: Math.round(size / 300),
    };
  });

  // The calendar is what GitHub would count: commits, opened PRs and issues, reviews, new repositories.
  const perDay = new Map<string, number>();
  const bump = (day: string, n = 1) => perDay.set(day, (perDay.get(day) ?? 0) + n);
  for (const c of commitDays) bump(c.date, c.count);
  for (const x of [...prs, ...issues, ...reviews]) bump(localDate(x.at), 1);
  for (const r of repos) if (!r.isFork) bump(localDate(r.createdAt));
  const calendar: DayCount[] = [];
  for (let d = `${joined.slice(0, 4)}-01-01`; d <= end; d = addDays(d, 1)) calendar.push({ date: d, count: perDay.get(d) ?? 0 });

  // Drawn last, so adding them left every other sample figure as it was.
  const commitLines: LineDay[] = commitDays.map((c) => {
    let additions = 0;
    let deletions = 0;
    for (let k = 0; k < c.count; k++) {
      const added = Math.round(logNormal(35, 1.2));
      additions += added;
      deletions += Math.round(added * rand() * 0.7);
    }
    return { date: c.date, repo: c.repo, commits: c.count, additions, deletions, leftOut: rand() < 0.03 ? Math.round(logNormal(4000, 1)) : 0 };
  });

  const avatar = `data:image/svg+xml,${encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 80"><rect width="80" height="80" fill="#1f2de6"/><text x="40" y="52" font-family="sans-serif" font-size="34" font-weight="600" fill="#fff" text-anchor="middle">S</text></svg>',
  )}`;
  return {
    version: 2,
    sample: true,
    fetchedAt: new Date().toISOString(),
    viewerIsUser: true,
    profile: {
      login,
      name: 'Sample Account',
      url: 'https://github.com/',
      avatarUrl: avatar,
      bio: 'A made-up developer, generated in your browser so you can see the dashboard.',
      company: null,
      location: null,
      createdAt: new Date(`${joined}T09:30:00`).toISOString(),
      followers: 214,
      following: 61,
      orgs: [],
      totals: {
        repos: repos.length,
        prs: prs.length,
        issues: issues.length,
        issueComments: comments.filter((c) => c.kind === 'issue').length,
        commitComments: 9,
        discussionComments: comments.filter((c) => c.kind === 'discussion').length,
        starred: starred.length,
      },
    },
    calendar,
    commitDays,
    commitTimes: commitTimes.sort(),
    commitLines,
    history: { read: repos.length, total: repos.length },
    reposCreated: repos.filter((r) => !r.isFork).map((r) => ({ at: r.createdAt, repo: r.name })),
    reviews,
    prs,
    issues,
    comments,
    repos,
    stars,
    forks,
    starred,
    notes: [],
    api: { requests: 0, pointsUsed: 0, remaining: null, resetAt: null },
  };
}
