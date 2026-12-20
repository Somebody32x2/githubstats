import { dataTable, disposeCharts, hbars, heatmap, legend, punchcard, shareBar, timeChart, type Series } from './charts';
import { bucketKey, bucketLabel, bucketRange, bucketTitle, daysBetween, formatDay, formatSpan, localDate, monthName, today, type Granularity } from './dates';
import { bytes, compact, dec, duration, esc, num, pct, plural, safeColor } from './format';
import {
  autoGranularity,
  countByBucket,
  cumulative,
  dayOf,
  dayStats,
  histogram,
  inRange,
  languageBytes,
  linesByRepo,
  median,
  MERGE_BINS,
  mergeMs,
  percentile,
  punchcard as punchGrid,
  rangeFor,
  rank,
  SIZE_BINS,
  streaks,
  weekdayTotals,
  yearRows,
  type Range,
} from './stats';
import type { Snapshot } from './types';

export interface ViewState {
  /** 'all', '365' or a year like '2024'. */
  range: string;
  granularity: Granularity | 'auto';
}

export interface DashboardActions {
  onChange: (state: ViewState) => void;
  onSave: () => void;
  onReload: (() => void) | null;
  onReset: () => void;
}

const C = {
  commits: 'var(--c1)',
  prs: 'var(--c2)',
  stars: 'var(--c3)',
  issues: 'var(--c4)',
  good: 'var(--c5)',
  neutral: 'var(--c6)',
};

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export function renderDashboard(root: HTMLElement, snap: Snapshot, state: ViewState, actions: DashboardActions) {
  disposeCharts();
  const later: (() => void)[] = [];
  let uid = 0;
  /** A placeholder that gets a chart once the markup is in the document. */
  const plot = (draw: (el: HTMLElement) => void, cls = '') => {
    const id = `plot-${uid++}`;
    later.push(() => draw(document.getElementById(id)!));
    return `<div id="${id}" class="plot ${cls}"></div>`;
  };

  const p = snap.profile;
  const ownPrefix = `${p.login.toLowerCase()}/`;
  /** Own repositories lose the owner prefix; everyone else's keep it. */
  const short = (name: string) => (name.toLowerCase().startsWith(ownPrefix) ? name.slice(ownPrefix.length) : name);
  const end = snap.calendar.at(-1)?.date ?? today();
  const joined = localDate(p.createdAt);
  const start = snap.calendar.find((d) => d.count > 0)?.date ?? joined;
  const firstDay = start < joined ? start : joined;
  const calendarYears = [...new Set(snap.calendar.map((d) => Number(d.date.slice(0, 4))))].sort((a, b) => b - a);
  // A shared link can name a year this account has no data for.
  if (/^\d{4}$/.test(state.range) && !calendarYears.includes(Number(state.range))) state = { ...state, range: 'all' };
  const r: Range = rangeFor(state.range, firstDay, end);
  const g: Granularity = state.granularity === 'auto' ? autoGranularity(r) : state.granularity;
  const keys = bucketRange(r.from, r.to, g);
  const labels = keys.map((k) => bucketLabel(k, g));
  const titles = keys.map((k) => bucketTitle(k, g));
  const per = { week: 'week', month: 'month', quarter: 'quarter', year: 'year' }[g];
  const rangeName =
    state.range === 'all' ? 'all time' : state.range === '365' ? 'the last 12 months' : state.range;

  // ---- Data in range ------------------------------------------------------------------
  const cal = snap.calendar.filter((d) => inRange(d.date, r));
  const commits = snap.commitDays.filter((c) => inRange(c.date, r));
  const prs = snap.prs.filter((x) => inRange(dayOf(x), r));
  const issues = snap.issues.filter((x) => inRange(dayOf(x), r));
  const reviews = snap.reviews.filter((x) => inRange(dayOf(x), r));
  const comments = snap.comments.filter((x) => inRange(dayOf(x), r));
  const stars = snap.stars.filter((x) => inRange(dayOf(x), r));
  const forks = snap.forks.filter((x) => inRange(dayOf(x), r));
  const starred = snap.starred.filter((x) => inRange(dayOf(x), r));
  const created = snap.reposCreated.filter((x) => inRange(dayOf(x), r));
  const commitTimes = snap.commitTimes.filter((t) => inRange(localDate(t), r));

  const days = dayStats(cal);
  const allStreaks = streaks(snap.calendar);
  const rangeStreaks = streaks(cal);
  const commitTotal = commits.reduce((s, c) => s + c.count, 0);
  const commitRepos = new Set(commits.map((c) => c.repo));
  const merged = prs.filter((x) => x.state === 'MERGED');
  const closedPRs = prs.filter((x) => x.state === 'CLOSED');
  const openPRs = prs.filter((x) => x.state === 'OPEN');
  const decided = merged.length + closedPRs.length;
  const mergeTimes = merged.map(mergeMs).filter((v): v is number => v !== null);
  const sizes = prs.map((x) => x.additions + x.deletions);
  const added = prs.reduce((s, x) => s + x.additions, 0);
  const deleted = prs.reduce((s, x) => s + x.deletions, 0);
  const ownPRs = prs.filter((x) => x.owner.toLowerCase() === p.login.toLowerCase());
  const issueComments = comments.filter((c) => c.kind === 'issue');
  const discussionComments = comments.filter((c) => c.kind === 'discussion');
  const reactions = comments.reduce((s, c) => s + c.reactions, 0);
  const closedIssues = issues.filter((i) => i.state === 'CLOSED');
  const issueCloseTimes = closedIssues
    .filter((i) => i.closedAt)
    .map((i) => new Date(i.closedAt!).getTime() - new Date(i.at).getTime());
  const approvals = reviews.filter((x) => x.state === 'APPROVED').length;
  const changesRequested = reviews.filter((x) => x.state === 'CHANGES_REQUESTED').length;
  const starsBefore = snap.stars.filter((x) => dayOf(x) < r.from).length;
  const starredBefore = snap.starred.filter((x) => dayOf(x) < r.from).length;
  const totalStarsNow = snap.repos.reduce((s, x) => s + x.stars, 0);
  const totalForksNow = snap.repos.reduce((s, x) => s + x.forks, 0);
  const wd = weekdayTotals(cal);
  const weekend = wd[0] + wd[6];
  const bestWeekday = wd.indexOf(Math.max(...wd));
  const timestamps = [...commitTimes, ...prs.map((x) => x.at), ...issues.map((x) => x.at), ...comments.map((x) => x.at), ...reviews.map((x) => x.at)];
  const grid = punchGrid(timestamps);
  const hours = Array.from({ length: 24 }, (_, h) => grid.reduce((s, row) => s + row[h], 0));
  const peakHour = hours.indexOf(Math.max(...hours));
  const night = hours.slice(0, 6).reduce((a, b) => a + b, 0);
  const contribTotal = days.total;

  // ---- Toolbar ------------------------------------------------------------------------
  const rangeOptions = [
    ['all', 'All time'],
    ['365', 'Last 12 months'],
    ...calendarYears.map((y) => [String(y), String(y)]),
  ];
  const granOptions: [ViewState['granularity'], string][] = [
    ['auto', 'Auto'],
    ['week', 'Week'],
    ['month', 'Month'],
    ['quarter', 'Quarter'],
    ['year', 'Year'],
  ];

  const toolbar = `
  <div class="toolbar" role="toolbar" aria-label="Dashboard controls">
    <div class="tb-inner wrap">
      <a class="who" href="${esc(p.url)}" target="_blank" rel="noopener">
        <img src="${esc(p.avatarUrl)}" alt="" width="28" height="28">
        <span>${esc(p.login)}</span>
      </a>
      <label class="field-inline">
        <span>Range</span>
        <select id="range">${rangeOptions
          .map(([v, l]) => `<option value="${v}"${v === state.range ? ' selected' : ''}>${l}</option>`)
          .join('')}</select>
      </label>
      <fieldset class="seg" aria-label="Group by">
        <legend class="vh">Group by</legend>
        ${granOptions
          .map(
            ([v, l]) =>
              `<label><input type="radio" name="gran" value="${v}"${v === state.granularity ? ' checked' : ''}><span>${l}</span></label>`,
          )
          .join('')}
      </fieldset>
      <div class="tb-actions">
        <button type="button" class="btn ghost" id="save">Save snapshot</button>
        ${actions.onReload ? '<button type="button" class="btn ghost" id="reload">Reload</button>' : ''}
        <button type="button" class="btn ghost" id="reset">${snap.sample ? 'Use my account' : actions.onReload ? 'Forget token' : 'Close snapshot'}</button>
      </div>
    </div>
    <nav class="sections wrap" aria-label="Sections">
      ${[
        ['overview', 'Overview'],
        ['calendar', 'Calendar'],
        ['activity', 'Activity'],
        ['pull-requests', 'Pull requests'],
        ['stars', 'Stars'],
        ['conversation', 'Conversation'],
        ['rhythm', 'Rhythm'],
        ['repositories', 'Repositories'],
        ['years', 'Year by year'],
      ]
        .map(([id, l]) => `<a href="#${id}">${l}</a>`)
        .join('')}
    </nav>
  </div>`;

  // ---- Overview -----------------------------------------------------------------------
  const kpi = (label: string, value: string, sub = '', color = '') =>
    `<div class="kpi"${color ? ` style="--kpi:${color}"` : ''}><dt>${label}</dt><dd><span class="kpi-v">${value}</span>${sub ? `<span class="kpi-s">${sub}</span>` : ''}</dd></div>`;

  const age = daysBetween(joined, today());
  const ageText = age >= 365 ? `${dec(age / 365.25)} years` : plural(age, 'day');

  const overview = `
  <section id="overview" class="block" aria-labelledby="overview-h">
    <div class="profile">
      <img class="avatar" src="${esc(p.avatarUrl)}" alt="" width="88" height="88">
      <div class="profile-text">
        <h1 id="overview-h">${esc(p.name || p.login)} <a href="${esc(p.url)}" target="_blank" rel="noopener" class="handle">@${esc(p.login)}</a></h1>
        ${p.bio ? `<p class="bio">${esc(p.bio)}</p>` : ''}
        <ul class="facts">
          <li>Joined ${formatDay(joined)} · ${ageText} ago</li>
          ${p.company ? `<li>${esc(p.company)}</li>` : ''}
          ${p.location ? `<li>${esc(p.location)}</li>` : ''}
          <li>${plural(p.followers, 'follower')} · ${num(p.following)} following</li>
        </ul>
        ${
          p.orgs.length
            ? `<ul class="orgs" aria-label="Organizations">${p.orgs
                .map((o) => `<li><img src="${esc(o.avatarUrl)}" alt="${esc(o.login)}" title="${esc(o.login)}" width="24" height="24"></li>`)
                .join('')}</ul>`
            : ''
        }
      </div>
      <p class="range-note">Showing <strong>${esc(rangeName)}</strong><br>${formatSpan(r.from, r.to)}</p>
    </div>
    <dl class="kpis">
      ${kpi('Contributions', num(contribTotal), days.active ? `${dec(contribTotal / days.active)} per active day` : '', C.commits)}
      ${kpi('Commits', num(commitTotal), commitRepos.size ? `in ${plural(commitRepos.size, 'repository', 'repositories')}` : '', C.commits)}
      ${kpi('Pull requests', num(prs.length), prs.length ? `${num(merged.length)} merged · ${pct(merged.length, decided)} merge rate` : '', C.prs)}
      ${kpi('Code reviews', num(reviews.length), reviews.length ? `${num(approvals)} approvals · ${num(changesRequested)} change requests` : '', C.good)}
      ${kpi('Issues opened', num(issues.length), issues.length ? `${num(closedIssues.length)} closed since` : '', C.issues)}
      ${kpi('Comments', num(comments.length), comments.length ? `${plural(reactions, 'reaction')} received` : '', C.neutral)}
      ${kpi('Stars earned', num(stars.length), state.range === 'all' ? `on ${plural(snap.repos.filter((x) => x.stars > 0).length, 'repository', 'repositories')}` : `${num(totalStarsNow)} in total now`, C.stars)}
      ${kpi('Stars given', num(starred.length), `${num(p.totals.starred)} repositories starred in total`, C.stars)}
      ${kpi('Lines changed in PRs', compact(added + deleted), prs.length ? `+${compact(added)} / −${compact(deleted)}` : '', C.prs)}
      ${kpi('Active days', num(days.active), days.days ? `${pct(days.active, days.days)} of ${plural(days.days, 'day')}` : '', C.commits)}
      ${kpi('Longest streak', plural(rangeStreaks.longest.length, 'day'), rangeStreaks.longest.start ? formatSpan(rangeStreaks.longest.start, rangeStreaks.longest.end!) : '', C.good)}
      ${kpi('Current streak', plural(allStreaks.current.length, 'day'), allStreaks.current.start ? `since ${formatDay(allStreaks.current.start)}` : 'No contribution today or yesterday', C.good)}
      ${kpi('Busiest day', days.best ? num(days.best.count) : '–', days.best ? formatDay(days.best.date) : '', C.commits)}
      ${kpi('Median time to merge', duration(median(mergeTimes)), mergeTimes.length ? `90% within ${duration(percentile(mergeTimes, 90))}` : '', C.prs)}
      ${kpi('Repositories created', num(created.length), `${num(p.totals.repos)} owned now, forks included`, C.neutral)}
      ${kpi('Forks of your work', num(forks.length), `${num(totalForksNow)} in total now`, C.neutral)}
    </dl>
  </section>`;

  // ---- Calendar -----------------------------------------------------------------------
  const heatRange: Range = /^\d{4}$/.test(state.range) ? r : { from: rangeFor('365', firstDay, end).from, to: end };
  const heatCounts = new Map(snap.calendar.filter((d) => inRange(d.date, heatRange)).map((d) => [d.date, d.count]));
  const heatTotal = [...heatCounts.values()].reduce((a, b) => a + b, 0);
  const perYear = yearRows(snap);
  const hiddenTotal = perYear.reduce((s, y) => s + y.hidden, 0);
  const overYears = perYear.filter((y) => y.extra > 0);
  const yearSeries: Series[] = [
    { name: 'Commits', values: perYear.map((y) => y.commits), color: C.commits },
    { name: 'Pull requests', values: perYear.map((y) => y.prs), color: C.prs },
    { name: 'Reviews', values: perYear.map((y) => y.reviews), color: C.good },
    { name: 'Issues', values: perYear.map((y) => y.issues), color: C.issues },
    { name: 'Repositories created', values: perYear.map((y) => y.reposCreated), color: C.stars },
    { name: 'Private, no detail', values: perYear.map((y) => y.hidden), color: C.neutral },
  ];
  const calendar = `
  <section id="calendar" class="block" aria-labelledby="calendar-h">
    <header class="block-head">
      <h2 id="calendar-h">Contribution calendar</h2>
      <p>${num(heatTotal)} contributions ${/^\d{4}$/.test(state.range) ? `in ${state.range}` : 'in the last 12 months'}. Each square is a day; darker means more.</p>
    </header>
    <div class="grid">
      <article class="card span-12">
        ${plot((el) => heatmap(el, { label: `Contribution calendar, ${heatTotal} contributions`, from: heatRange.from, to: heatRange.to, counts: heatCounts, unit: 'contribution' }), 'heat')}
        <div class="heat-legend" aria-hidden="true">Less <i class="cell l0"></i><i class="cell l1"></i><i class="cell l2"></i><i class="cell l3"></i><i class="cell l4"></i> More</div>
      </article>
      <article class="card span-12">
        <h3>Contributions per year</h3>
        ${plot((el) =>
          timeChart(el, {
            label: 'Contributions per year',
            labels: perYear.map((y) => String(y.year)),
            titles: perYear.map((y) => String(y.year)),
            series: yearSeries,
            height: 240,
            extra: (i) => `<span class="sum">GitHub's count<b>${num(perYear[i].contributions)}</b></span>`,
          }),
        )}
        ${legend(yearSeries.map((s) => ({ name: s.name, color: s.color, value: num(s.values.reduce((a, b) => a + b, 0)) })))}
      </article>
    </div>
  </section>`;

  // ---- Activity -----------------------------------------------------------------------
  const commitSeries = countByBucket(commits, (c) => c.date, r, g, (c) => c.count);
  const prSeries = countByBucket(prs, dayOf, r, g);
  const reviewSeries = countByBucket(reviews, dayOf, r, g);
  const issueSeries = countByBucket(issues, dayOf, r, g);
  const commentSeries = countByBucket(comments, dayOf, r, g);
  const calSeries = countByBucket(cal, (d) => d.date, r, g, (d) => d.count);
  const contribBefore = snap.calendar.filter((d) => d.date < r.from).reduce((s, d) => s + d.count, 0);
  const activitySeries: Series[] = [
    { name: 'Commits', values: commitSeries, color: C.commits },
    { name: 'Pull requests', values: prSeries, color: C.prs },
    { name: 'Reviews', values: reviewSeries, color: C.good },
    { name: 'Issues', values: issueSeries, color: C.issues },
    { name: 'Comments', values: commentSeries, color: C.neutral },
  ];
  const activity = `
  <section id="activity" class="block" aria-labelledby="activity-h">
    <header class="block-head">
      <h2 id="activity-h">Activity over time</h2>
      <p>Everything you did on GitHub per ${per}, stacked by kind. The line is your running total of calendar contributions.</p>
    </header>
    <div class="grid">
      <article class="card span-12">
        ${plot((el) =>
          timeChart(el, {
            label: `Activity per ${per}`,
            labels,
            titles,
            series: [
              ...activitySeries,
              { name: 'Contributions to date', values: cumulative(calSeries, contribBefore), color: 'var(--ink)', type: 'line', axis: 'right', dashed: true },
            ],
            height: 300,
          }),
        )}
        ${legend([
          ...activitySeries.map((s) => ({ name: s.name, color: s.color, value: num(s.values.reduce((a, b) => a + b, 0)) })),
          { name: 'Contributions to date', color: 'var(--ink)' },
        ])}
        ${dataTable(`Activity per ${per}`, ['Period', ...activitySeries.map((s) => s.name), 'Calendar contributions'], keys.map((_, i) => [titles[i], ...activitySeries.map((s) => s.values[i]), calSeries[i]]))}
      </article>
    </div>
  </section>`;

  // ---- Pull requests ------------------------------------------------------------------
  const prOutcome: Series[] = [
    { name: 'Merged', values: countByBucket(merged, dayOf, r, g), color: C.good },
    { name: 'Closed', values: countByBucket(closedPRs, dayOf, r, g), color: C.issues },
    { name: 'Still open', values: countByBucket(openPRs, dayOf, r, g), color: C.neutral },
  ];
  const prsBefore = snap.prs.filter((x) => dayOf(x) < r.from).length;
  const mergeHist = histogram(mergeTimes, MERGE_BINS);
  const sizeHist = histogram(sizes, SIZE_BINS);
  const prRepos = rank(prs, (x) => x.repo).slice(0, 10);
  const mergedByRepo = new Map(rank(merged, (x) => x.repo).map((x) => [x.name, x.total]));
  const biggest = [...prs].sort((a, b) => b.additions + b.deletions - (a.additions + a.deletions))[0];
  const fastest = [...merged].sort((a, b) => mergeMs(a)! - mergeMs(b)!)[0];
  const lineSeries: Series[] = [
    { name: 'Lines added', values: countByBucket(prs, dayOf, r, g, (x) => x.additions), color: C.good },
    { name: 'Lines deleted', values: countByBucket(prs, dayOf, r, g, (x) => x.deletions), color: C.issues },
  ];
  const prSection = `
  <section id="pull-requests" class="block" aria-labelledby="prs-h">
    <header class="block-head">
      <h2 id="prs-h">Pull requests</h2>
      <p>${plural(prs.length, 'pull request')} opened in ${esc(rangeName)}, by what happened to them. ${p.totals.prs > snap.prs.length ? `${num(p.totals.prs)} in total on GitHub.` : ''}</p>
    </header>
    <div class="grid">
      <article class="card span-8">
        <h3>Opened per ${per}, by outcome</h3>
        ${plot((el) =>
          timeChart(el, {
            label: `Pull requests per ${per}`,
            labels,
            titles,
            series: [...prOutcome, { name: 'Opened to date', values: cumulative(prSeries, prsBefore), color: C.prs, type: 'line', axis: 'right' }],
          }),
        )}
        ${legend([...prOutcome.map((s) => ({ name: s.name, color: s.color, value: num(s.values.reduce((a, b) => a + b, 0)) })), { name: 'Opened to date', color: C.prs }])}
      </article>
      <article class="card span-4">
        <h3>The numbers</h3>
        <dl class="stats">
          <div><dt>Merge rate</dt><dd>${pct(merged.length, decided)}<small>${num(merged.length)} of ${num(decided)} decided</small></dd></div>
          <div><dt>Median time to merge</dt><dd>${duration(median(mergeTimes))}</dd></div>
          <div><dt>Median size</dt><dd>${sizes.length ? `${num(median(sizes)!)} lines` : '–'}</dd></div>
          <div><dt>Average files changed</dt><dd>${prs.length ? dec(prs.reduce((s, x) => s + x.files, 0) / prs.length) : '–'}</dd></div>
          <div><dt>Average commits</dt><dd>${prs.length ? dec(prs.reduce((s, x) => s + x.commits, 0) / prs.length) : '–'}</dd></div>
          <div><dt>Average comments received</dt><dd>${prs.length ? dec(prs.reduce((s, x) => s + x.comments, 0) / prs.length) : '–'}</dd></div>
          <div><dt>Average reviews received</dt><dd>${prs.length ? dec(prs.reduce((s, x) => s + x.reviews, 0) / prs.length) : '–'}</dd></div>
          <div><dt>To other people's repositories</dt><dd>${pct(prs.length - ownPRs.length, prs.length)}<small>${num(prs.length - ownPRs.length)} pull requests</small></dd></div>
          <div><dt>Opened as draft and still draft</dt><dd>${num(prs.filter((x) => x.draft).length)}</dd></div>
        </dl>
      </article>
      <article class="card span-4">
        <h3>Time to merge</h3>
        ${plot((el) =>
          timeChart(el, {
            label: 'Time to merge',
            labels: MERGE_BINS.map((b) => b.label),
            titles: MERGE_BINS.map((b) => `Merged in ${b.label}`),
            series: [{ name: 'Pull requests', values: mergeHist, color: C.good }],
            height: 200,
          }),
        )}
      </article>
      <article class="card span-4">
        <h3>Size in lines changed</h3>
        ${plot((el) =>
          timeChart(el, {
            label: 'Pull request size',
            labels: SIZE_BINS.map((b) => b.label),
            titles: SIZE_BINS.map((b) => `${b.label} lines changed`),
            series: [{ name: 'Pull requests', values: sizeHist, color: C.prs }],
            height: 200,
          }),
        )}
      </article>
      <article class="card span-4">
        <h3>Records</h3>
        <dl class="stats">
          <div><dt>Largest</dt><dd>${biggest ? `<a href="${esc(biggest.url)}" target="_blank" rel="noopener">${esc(biggest.repo)}#${biggest.number}</a><small>${num(biggest.additions + biggest.deletions)} lines · ${esc(biggest.title)}</small>` : '–'}</dd></div>
          <div><dt>Fastest merge</dt><dd>${fastest ? `<a href="${esc(fastest.url)}" target="_blank" rel="noopener">${esc(fastest.repo)}#${fastest.number}</a><small>${duration(mergeMs(fastest))} · ${esc(fastest.title)}</small>` : '–'}</dd></div>
          <div><dt>Busiest ${per}</dt><dd>${prs.length ? `${num(Math.max(...prSeries))} opened<small>${titles[prSeries.indexOf(Math.max(...prSeries))]}</small>` : '–'}</dd></div>
        </dl>
      </article>
      <article class="card span-6">
        <h3>Lines added and deleted per ${per}</h3>
        ${plot((el) => timeChart(el, { label: `Lines changed per ${per}`, labels, titles, series: lineSeries, height: 220 }))}
        ${legend(lineSeries.map((s) => ({ name: s.name, color: s.color, value: compact(s.values.reduce((a, b) => a + b, 0)) })))}
      </article>
      <article class="card span-6">
        <h3>Where your pull requests go</h3>
        ${hbars(
          prRepos.map((x) => ({
            label: short(x.name),
            title: x.name,
            value: x.total,
            href: `https://github.com/${x.name}`,
            color: C.prs,
            note: `${num(mergedByRepo.get(x.name) ?? 0)} merged`,
          })),
        )}
      </article>
    </div>
  </section>`;

  // ---- Stars --------------------------------------------------------------------------
  const starBars = countByBucket(stars, dayOf, r, g);
  const forkBars = countByBucket(forks, dayOf, r, g);
  const topStarRepos = rank(snap.stars, (x) => x.repo).slice(0, 5).map((x) => x.name);
  const repoColors = [C.stars, C.commits, C.prs, C.issues, C.good];
  const perRepo: Series[] = topStarRepos.map((name, i) => ({
    name: name.split('/')[1] ?? name,
    values: cumulative(
      countByBucket(stars.filter((s) => s.repo === name), dayOf, r, g),
      snap.stars.filter((s) => s.repo === name && dayOf(s) < r.from).length,
    ),
    color: repoColors[i],
    type: 'line',
  }));
  const starredBars = countByBucket(starred, dayOf, r, g);
  const starredLangs = rank(starred.filter((x) => x.language), (x) => x.language!).slice(0, 8);
  const langColor = new Map(snap.starred.map((x) => [x.language, x.color]));
  const starsInRange = new Map(rank(stars, (x) => x.repo).map((x) => [x.name, x.total]));
  const starSection = `
  <section id="stars" class="block" aria-labelledby="stars-h">
    <header class="block-head">
      <h2 id="stars-h">Stars</h2>
      <p>${plural(stars.length, 'star')} earned and ${plural(starred.length, 'star')} given in ${esc(rangeName)}. Your repositories hold ${plural(totalStarsNow, 'star')} today.</p>
    </header>
    <div class="grid">
      <article class="card span-8">
        <h3>Stars earned per ${per}</h3>
        ${plot((el) =>
          timeChart(el, {
            label: `Stars earned per ${per}`,
            labels,
            titles,
            series: [
              { name: 'Stars', values: starBars, color: C.stars },
              { name: 'Forks', values: forkBars, color: C.prs, type: 'line' },
              { name: 'Stars to date', values: cumulative(starBars, starsBefore), color: C.stars, type: 'area', axis: 'right' },
            ],
          }),
        )}
        ${legend([
          { name: 'Stars', color: C.stars, value: num(stars.length) },
          { name: 'Forks', color: C.prs, value: num(forks.length) },
          { name: 'Stars to date (right axis)', color: C.stars },
        ])}
      </article>
      <article class="card span-4">
        <h3>Most-starred repositories</h3>
        ${hbars(
          [...snap.repos]
            .sort((a, b) => b.stars - a.stars)
            .filter((x) => x.stars > 0)
            .slice(0, 8)
            .map((x) => ({
              label: short(x.name),
              title: x.name,
              value: x.stars,
              href: x.url,
              color: C.stars,
              note: state.range !== 'all' && starsInRange.get(x.name) ? `+${num(starsInRange.get(x.name)!)} in range` : '',
            })),
          compact,
        )}
      </article>
      <article class="card span-6">
        <h3>Stars to date, top repositories</h3>
        ${topStarRepos.length ? plot((el) => timeChart(el, { label: 'Cumulative stars per repository', labels, titles, series: perRepo, height: 220 })) : '<p class="empty">None of your repositories has a star yet.</p>'}
        ${legend(perRepo.map((s) => ({ name: s.name, color: s.color })))}
      </article>
      <article class="card span-6">
        <h3>Stars you gave per ${per}</h3>
        ${plot((el) =>
          timeChart(el, {
            label: `Stars given per ${per}`,
            labels,
            titles,
            series: [
              { name: 'Starred', values: starredBars, color: C.stars },
              { name: 'Starred to date', values: cumulative(starredBars, starredBefore), color: 'var(--ink)', type: 'line', axis: 'right', dashed: true },
            ],
            height: 220,
          }),
        )}
        ${starredLangs.length ? `<h4>What you starred, by language</h4>${shareBar(starredLangs.map((x) => ({ name: x.name, value: x.total, color: safeColor(langColor.get(x.name)) })), num)}` : ''}
      </article>
    </div>
  </section>`;

  // ---- Conversation -------------------------------------------------------------------
  const talkSeries: Series[] = [
    { name: 'Issue and PR comments', values: countByBucket(issueComments, dayOf, r, g), color: C.neutral },
    { name: 'Discussion comments', values: countByBucket(discussionComments, dayOf, r, g), color: C.commits },
    { name: 'Reviews', values: reviewSeries, color: C.good },
  ];
  const issueOutcome: Series[] = [
    { name: 'Closed', values: countByBucket(closedIssues, dayOf, r, g), color: C.good },
    { name: 'Still open', values: countByBucket(issues.filter((i) => i.state === 'OPEN'), dayOf, r, g), color: C.issues },
  ];
  const commentRepos = rank(comments, (x) => x.repo).slice(0, 8);
  const reviewRepos = rank(reviews, (x) => x.repo).slice(0, 8);
  const activeWeeks = new Set(comments.map((c) => bucketKey(dayOf(c), 'week'))).size;
  const conversation = `
  <section id="conversation" class="block" aria-labelledby="talk-h">
    <header class="block-head">
      <h2 id="talk-h">Comments, reviews and issues</h2>
      <p>${plural(comments.length, 'comment')} and ${plural(reviews.length, 'review')} in ${esc(rangeName)}. GitHub counts ${num(p.totals.issueComments)} issue comments, ${num(p.totals.discussionComments)} discussion comments and ${num(p.totals.commitComments)} commit comments in all.</p>
    </header>
    <div class="grid">
      <article class="card span-8">
        <h3>Comments and reviews per ${per}</h3>
        ${plot((el) => timeChart(el, { label: `Comments and reviews per ${per}`, labels, titles, series: talkSeries }))}
        ${legend(talkSeries.map((s) => ({ name: s.name, color: s.color, value: num(s.values.reduce((a, b) => a + b, 0)) })))}
      </article>
      <article class="card span-4">
        <h3>The numbers</h3>
        <dl class="stats">
          <div><dt>Comments per active week</dt><dd>${activeWeeks ? dec(comments.length / activeWeeks) : '–'}</dd></div>
          <div><dt>Reactions on your comments</dt><dd>${num(reactions)}<small>${comments.length ? `${dec(reactions / comments.length)} per comment` : ''}</small></dd></div>
          <div><dt>Approvals given</dt><dd>${num(approvals)}<small>${pct(approvals, reviews.length)} of reviews</small></dd></div>
          <div><dt>Changes requested</dt><dd>${num(changesRequested)}</dd></div>
          <div><dt>Issues closed</dt><dd>${pct(closedIssues.length, issues.length)}<small>${num(closedIssues.length)} of ${num(issues.length)}</small></dd></div>
          <div><dt>Median time to close an issue</dt><dd>${duration(median(issueCloseTimes))}</dd></div>
          <div><dt>Comments per issue you opened</dt><dd>${issues.length ? dec(issues.reduce((s, i) => s + i.comments, 0) / issues.length) : '–'}</dd></div>
        </dl>
      </article>
      <article class="card span-4">
        <h3>Issues opened per ${per}</h3>
        ${plot((el) => timeChart(el, { label: `Issues per ${per}`, labels, titles, series: issueOutcome, height: 200 }))}
        ${legend(issueOutcome.map((s) => ({ name: s.name, color: s.color, value: num(s.values.reduce((a, b) => a + b, 0)) })))}
      </article>
      <article class="card span-4">
        <h3>Where you comment</h3>
        ${hbars(commentRepos.map((x) => ({ label: short(x.name), title: x.name, value: x.total, href: `https://github.com/${x.name}`, color: C.neutral })))}
      </article>
      <article class="card span-4">
        <h3>Where you review</h3>
        ${hbars(reviewRepos.map((x) => ({ label: short(x.name), title: x.name, value: x.total, href: `https://github.com/${x.name}`, color: C.good })))}
      </article>
    </div>
  </section>`;

  // ---- Rhythm -------------------------------------------------------------------------
  const months = new Array<number>(12).fill(0);
  for (const d of cal) months[Number(d.date.slice(5, 7)) - 1] += d.count;
  const rhythm = `
  <section id="rhythm" class="block" aria-labelledby="rhythm-h">
    <header class="block-head">
      <h2 id="rhythm-h">When you work</h2>
      <p>Hours come from ${plural(timestamps.length, 'timestamped event')}: ${num(commitTimes.length)} commits plus pull requests, issues, comments and reviews, in your time zone, ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}. Weekdays and months come from the contribution calendar.</p>
    </header>
    <div class="grid">
      <article class="card span-8">
        <h3>Hour and weekday</h3>
        ${timestamps.length ? plot((el) => punchcard(el, grid, 'Activity by weekday and hour')) : '<p class="empty">No timestamped events in this range.</p>'}
      </article>
      <article class="card span-4">
        <h3>The numbers</h3>
        <dl class="stats">
          <div><dt>Peak hour</dt><dd>${timestamps.length ? `${String(peakHour).padStart(2, '0')}:00` : '–'}</dd></div>
          <div><dt>Between midnight and 6 am</dt><dd>${pct(night, timestamps.length)}</dd></div>
          <div><dt>Most active weekday</dt><dd>${contribTotal ? WEEKDAYS[bestWeekday] : '–'}</dd></div>
          <div><dt>Weekend share</dt><dd>${pct(weekend, contribTotal)}</dd></div>
          <div><dt>Busiest month of the year</dt><dd>${contribTotal ? monthName(months.indexOf(Math.max(...months))) : '–'}</dd></div>
        </dl>
      </article>
      <article class="card span-6">
        <h3>Contributions by weekday</h3>
        ${plot((el) => timeChart(el, { label: 'Contributions by weekday', labels: WEEKDAYS, titles: WEEKDAYS, series: [{ name: 'Contributions', values: wd, color: C.commits }], height: 200 }))}
      </article>
      <article class="card span-6">
        <h3>Contributions by month of the year</h3>
        ${plot((el) =>
          timeChart(el, {
            label: 'Contributions by month of the year',
            labels: months.map((_, i) => monthName(i)),
            titles: months.map((_, i) => monthName(i)),
            series: [{ name: 'Contributions', values: months, color: C.commits }],
            height: 200,
          }),
        )}
      </article>
    </div>
  </section>`;

  // ---- Repositories -------------------------------------------------------------------
  const langs = languageBytes(snap.repos);
  const topLangs = langs.slice(0, 8);
  const otherLang = langs.slice(8).reduce((s, l) => s + l.size, 0);
  const commitRank = rank(commits, (c) => c.repo, (c) => c.count).slice(0, 10);
  // Repositories are created rarely, so per-year bars read better than mostly-empty weeks.
  const repoYears = bucketRange(r.from, r.to, 'year');
  const reposCreated = countByBucket(snap.reposCreated, dayOf, r, 'year');
  const repoRows = [...snap.repos].sort((a, b) => b.stars - a.stars || (b.pushedAt ?? '').localeCompare(a.pushedAt ?? ''));
  const lineRepos = linesByRepo(snap.commitLines.filter((x) => inRange(x.date, r)));
  const linesAdded = lineRepos.reduce((s, x) => s + x.additions, 0);
  const linesDeleted = lineRepos.reduce((s, x) => s + x.deletions, 0);
  const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}${num(Math.abs(n))}`;
  const lineCards = lineRepos.length
    ? `<article class="card span-6">
        <h3>Lines changed by repository</h3>
        ${hbars(
          lineRepos.slice(0, 10).map((x) => ({
            label: short(x.repo),
            title: x.repo,
            value: x.additions + x.deletions,
            href: `https://github.com/${x.repo}`,
            parts: [
              { value: x.additions, color: C.good },
              { value: x.deletions, color: C.issues },
            ],
            note: `+${compact(x.additions)} −${compact(x.deletions)}`,
          })),
          compact,
        )}
        ${legend([
          { name: 'Added', color: C.good, value: compact(linesAdded) },
          { name: 'Deleted', color: C.issues, value: compact(linesDeleted) },
        ])}
      </article>
      <article class="card span-6">
        <div class="table-wrap repo-table" tabindex="0" role="region" aria-labelledby="lines-caption">
          <table id="lines-table" class="num-table">
            <caption id="lines-caption">Lines in ${plural(lineRepos.length, 'repository', 'repositories')}</caption>
            <thead><tr>
              <th scope="col" data-type="text"><button type="button" data-sort aria-description="Sortable">Repository</button></th>
              <th scope="col" data-type="number"><button type="button" data-sort aria-description="Sortable">Commits</button></th>
              <th scope="col" data-type="number"><button type="button" data-sort aria-description="Sortable">Added</button></th>
              <th scope="col" data-type="number"><button type="button" data-sort aria-description="Sortable">Deleted</button></th>
              <th scope="col" data-type="number"><button type="button" data-sort aria-description="Sortable">Net</button></th>
              <th scope="col" data-type="number"><button type="button" data-sort aria-description="Sortable">Left out</button></th>
            </tr></thead>
            <tbody>${lineRepos
              .map(
                (x) => `<tr>
                <th scope="row" data-value="${esc(x.repo)}"><a href="https://github.com/${esc(x.repo)}" target="_blank" rel="noopener">${esc(short(x.repo))}</a></th>
                <td data-value="${x.commits}">${num(x.commits)}</td>
                <td data-value="${x.additions}">${num(x.additions)}</td>
                <td data-value="${x.deletions}">${num(x.deletions)}</td>
                <td data-value="${x.additions - x.deletions}">${signed(x.additions - x.deletions)}</td>
                <td data-value="${x.leftOut}">${num(x.leftOut)}</td>
              </tr>`,
              )
              .join('')}</tbody>
          </table>
        </div>
        <p class="vh" role="status" id="lines-sort-status"></p>
      </article>`
    : `<article class="card span-12">
        <h3>Lines changed by repository</h3>
        <p class="empty">${snap.history.read ? 'No commits read from history in this range.' : "Lines come from each repository's commit history, which hasn't been read yet."}</p>
      </article>`;
  const repositories = `
  <section id="repositories" class="block" aria-labelledby="repos-h">
    <header class="block-head">
      <h2 id="repos-h">Repositories and languages</h2>
      <p>${plural(snap.repos.length, 'repository', 'repositories')} you own, ${num(snap.repos.filter((x) => x.isFork).length)} of them forks. Languages are measured in bytes of code across the ones that are not forks. Lines changed count your commits on each repository's default branch in ${esc(rangeName)}, without merge commits, data, lockfiles, generated or vendored files.</p>
    </header>
    <div class="grid">
      <article class="card span-12">
        <h3>Languages you write</h3>
        ${shareBar([...topLangs.map((l) => ({ name: l.name, value: l.size, color: safeColor(l.color) })), ...(otherLang ? [{ name: 'Other', value: otherLang, color: 'var(--line)' }] : [])], bytes)}
      </article>
      <article class="card span-6">
        <h3>Commits by repository</h3>
        ${hbars(commitRank.map((x) => ({ label: short(x.name), title: x.name, value: x.total, href: `https://github.com/${x.name}`, color: C.commits })))}
      </article>
      <article class="card span-6">
        <h3>Repositories created per year, forks not counted</h3>
        ${plot((el) => timeChart(el, { label: 'Repositories created per year', labels: repoYears, titles: repoYears, series: [{ name: 'Created', values: reposCreated, color: C.neutral }], height: 220 }))}
      </article>
      ${lineCards}
      <article class="card span-12">
        <div class="table-wrap repo-table" tabindex="0" role="region" aria-labelledby="repo-caption">
          <table id="repo-table">
            <caption id="repo-caption">All ${plural(snap.repos.length, 'repository', 'repositories')}</caption>
            <thead><tr>
              <th scope="col" data-type="text"><button type="button" data-sort aria-description="Sortable">Name</button></th>
              <th scope="col" data-type="text"><button type="button" data-sort aria-description="Sortable">Language</button></th>
              <th scope="col" data-type="number" aria-sort="descending"><button type="button" data-sort aria-description="Sortable">Stars</button></th>
              <th scope="col" data-type="number"><button type="button" data-sort aria-description="Sortable">Forks</button></th>
              <th scope="col" data-type="number"><button type="button" data-sort aria-description="Sortable">Open issues</button></th>
              <th scope="col" data-type="text"><button type="button" data-sort aria-description="Sortable">Created</button></th>
              <th scope="col" data-type="text"><button type="button" data-sort aria-description="Sortable">Last push</button></th>
              <th scope="col" data-type="number"><button type="button" data-sort aria-description="Sortable">Size</button></th>
            </tr></thead>
            <tbody>${repoRows
              .map(
                (x) => `<tr>
                <th scope="row" data-value="${esc(x.name)}"><a href="${esc(x.url)}" target="_blank" rel="noopener">${esc(x.name.split('/')[1] ?? x.name)}</a>${x.isFork ? '<span class="tag">fork</span>' : ''}${x.isPrivate ? '<span class="tag">private</span>' : ''}${x.isArchived ? '<span class="tag">archived</span>' : ''}</th>
                <td data-value="${esc(x.language ?? '')}">${x.language ? `<i class="dot" style="background:${safeColor(x.languageColor)}"></i>${esc(x.language)}` : '–'}</td>
                <td data-value="${x.stars}">${num(x.stars)}</td>
                <td data-value="${x.forks}">${num(x.forks)}</td>
                <td data-value="${x.openIssues}">${num(x.openIssues)}</td>
                <td data-value="${esc(x.createdAt)}">${formatDay(localDate(x.createdAt))}</td>
                <td data-value="${esc(x.pushedAt ?? '')}">${x.pushedAt ? formatDay(localDate(x.pushedAt)) : '–'}</td>
                <td data-value="${x.diskKb}">${bytes(x.diskKb * 1024)}</td>
              </tr>`,
              )
              .join('')}</tbody>
          </table>
        </div>
        <p class="vh" role="status" id="sort-status"></p>
      </article>
    </div>
  </section>`;

  // ---- Year by year -------------------------------------------------------------------
  const yearTable = [...perYear].reverse().map((y) => {
    const yr: Range = { from: `${y.year}-01-01`, to: `${y.year}-12-31` };
    const ycal = snap.calendar.filter((d) => inRange(d.date, yr));
    const inYear = (x: { at: string }) => inRange(dayOf(x), yr);
    return [
      String(y.year),
      y.contributions,
      y.commits,
      y.prs,
      snap.prs.filter((x) => x.state === 'MERGED' && inYear(x)).length,
      y.reviews,
      y.issues,
      y.reposCreated,
      y.hidden,
      snap.comments.filter(inYear).length,
      snap.stars.filter(inYear).length,
      snap.starred.filter(inYear).length,
      dayStats(ycal).active,
      streaks(ycal).longest.length,
    ];
  });
  const yearHead = ['Year', 'Contributions', 'Commits', 'PRs', 'Merged', 'Reviews', 'Issues', 'Repos created', 'Private, no detail', 'Comments', 'Stars earned', 'Stars given', 'Active days', 'Longest streak'];
  const yearSection = `
  <section id="years" class="block" aria-labelledby="years-h">
    <header class="block-head">
      <h2 id="years-h">Year by year</h2>
      <p>Every year since you joined, whatever range is picked above.</p>
    </header>
    <div class="card">
      <div class="table-wrap" tabindex="0" role="region" aria-labelledby="years-caption">
        <table class="num-table">
          <caption id="years-caption" class="vh">Totals per year</caption>
          <thead><tr>${yearHead.map((h) => `<th scope="col">${h}</th>`).join('')}</tr></thead>
          <tbody>${yearTable
            .map((row) => `<tr>${row.map((c, i) => (i === 0 ? `<th scope="row">${c}</th>` : `<td>${num(Number(c))}</td>`)).join('')}</tr>`)
            .join('')}</tbody>
        </table>
      </div>
    </div>
  </section>`;

  // ---- Notes --------------------------------------------------------------------------
  const notes = `
  <section class="block notes" aria-labelledby="notes-h">
    <h2 id="notes-h">About this data</h2>
    <ul>
      ${snap.sample ? '<li><strong>This is sample data</strong> for a made-up account, so you can see the dashboard before using a token.</li>' : ''}
      <li>Read from GitHub on ${new Date(snap.fetchedAt).toLocaleString()}${snap.sample ? '' : ` with ${plural(snap.api.requests, 'request')}${snap.api.pointsUsed ? ` and ${plural(snap.api.pointsUsed, 'rate-limit point')}` : ''}`}.</li>
      ${snap.viewerIsUser ? '<li>The token belongs to this account, so private activity it can read is included.</li>' : '<li>The token belongs to another account, so only public activity is shown.</li>'}
      ${snap.history.read < snap.history.total ? `<li><strong>Commit history read for ${num(snap.history.read)} of ${plural(snap.history.total, 'repository', 'repositories')}.</strong> Commits in the rest come from GitHub's daily counts: no times in "When you work", and none for private repositories, which stay in "Private, no detail". Reload to read them.</li>` : ''}
      <li>Commits are GitHub's own daily counts from the contribution graph. Private repositories, which the graph never itemises, are counted from their history: your commits on the default branch, made with an email linked to the account. Commit times in "When you work" also come from history.</li>
      <li>Lines changed by repository add up the additions and deletions GitHub reports for each of your commits read from history, merge commits left out. In commits over 1,000 lines, each file is checked, and data (JSON, CSV, text, SVG and the like), lockfiles, build output, vendored code and any single file over 5,000 lines are counted under "Left out" instead, and so is a whole commit with more than 20,000 lines left after that: an import or a generated dump. Smaller commits count whole. Pull request lines are counted separately, from the pull requests themselves.</li>
      <li>Contributions per year is GitHub's own count. The commits, pull requests, issues, reviews and new repositories behind it are counted from their lists; whatever GitHub counts beyond those is in private repositories this token can't open${hiddenTotal ? `: ${plural(hiddenTotal, 'contribution')} so far, shown as "Private, no detail"` : ''}.${overYears.length ? ` In ${overYears.map((y) => y.year).join(', ')} the lists hold ${plural(overYears.reduce((s, y) => s + y.extra, 0), 'item')} more than GitHub counted: items its calendar leaves out or places in the neighbouring year.` : ''}</li>
      ${snap.notes.map((n) => `<li>${esc(n)}</li>`).join('')}
    </ul>
  </section>`;

  toolbarObserver?.disconnect();
  root.innerHTML = `${toolbar}<div class="wrap dash">${snap.sample ? '<p class="sample-flag">Sample data · not a real account</p>' : ''}${overview}${calendar}${activity}${prSection}${starSection}${conversation}${rhythm}${repositories}${yearSection}${notes}</div>`;
  for (const fn of later) fn();

  const bar = root.querySelector<HTMLElement>('.toolbar')!;
  toolbarObserver = new ResizeObserver(() => document.documentElement.style.setProperty('--tb-h', `${bar.offsetHeight}px`));
  toolbarObserver.observe(bar);

  // ---- Wiring -------------------------------------------------------------------------
  const rangeSelect = root.querySelector<HTMLSelectElement>('#range')!;
  rangeSelect.addEventListener('change', () => actions.onChange({ ...state, range: rangeSelect.value }));
  for (const input of root.querySelectorAll<HTMLInputElement>('input[name="gran"]')) {
    input.addEventListener('change', () => actions.onChange({ ...state, granularity: input.value as ViewState['granularity'] }));
  }
  root.querySelector('#save')!.addEventListener('click', actions.onSave);
  root.querySelector('#reset')!.addEventListener('click', actions.onReset);
  const reload = actions.onReload;
  if (reload) root.querySelector('#reload')!.addEventListener('click', reload);
  wireSortableTable(root.querySelector<HTMLTableElement>('#repo-table')!, root.querySelector<HTMLElement>('#sort-status')!);
  const linesTable = root.querySelector<HTMLTableElement>('#lines-table');
  if (linesTable) wireSortableTable(linesTable, root.querySelector<HTMLElement>('#lines-sort-status')!);
}

let toolbarObserver: ResizeObserver | null = null;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const canMoveBefore = 'moveBefore' in Element.prototype;

function wireSortableTable(table: HTMLTableElement, status: HTMLElement) {
  const tbody = table.tBodies[0];
  table.tHead!.addEventListener('click', (e) => {
    const button = (e.target as Element).closest('button[data-sort]');
    if (!button) return;
    const th = button.closest('th')!;
    // Numbers read biggest first on the first click; text reads A to Z.
    const numeric = th.dataset.type === 'number';
    const current = th.getAttribute('aria-sort');
    const direction = current ? (current === 'ascending' ? 'descending' : 'ascending') : numeric ? 'descending' : 'ascending';
    for (const h of table.tHead!.rows[0].cells) h.removeAttribute('aria-sort');
    th.setAttribute('aria-sort', direction);
    const index = th.cellIndex;
    const factor = direction === 'ascending' ? 1 : -1;
    const rows = [...tbody.rows].map((row) => ({ row, value: row.cells[index].dataset.value ?? row.cells[index].textContent ?? '' }));
    rows.sort((a, b) => factor * (numeric ? Number(a.value) - Number(b.value) : collator.compare(a.value, b.value)));
    // moveBefore keeps focus inside a moved row; Safari lacks it, where append is fine.
    for (const { row } of rows) {
      if (canMoveBefore) tbody.moveBefore(row, null);
      else tbody.append(row);
    }
    status.textContent = `Sorted by ${button.textContent!.trim()}, ${direction}`;
  });
}
