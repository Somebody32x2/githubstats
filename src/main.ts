import '@fontsource-variable/mona-sans/wdth.css';
import '@fontsource-variable/geist-mono/index.css';
import './style.css';
import { GitHubError } from './api';
import { heatmap, initTooltips, timeChart } from './charts';
import { renderDashboard, type ViewState } from './dashboard';
import { addDays, bucketLabel, bucketRange, bucketTitle } from './dates';
import { sampleSnapshot } from './demo';
import { collect, estimateHistory, readHistory, type HistoryPlan } from './fetch';
import { esc, num, pct, plural } from './format';
import { countByBucket, dayOf } from './stats';
import type { Progress, Snapshot } from './types';

const TOKEN_KEY = 'github-stats:token';
const START_TITLE = document.title;

const $ = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector)!;

const views = { connect: $('#connect'), loading: $('#loading'), dashboard: $('#dashboard') };
const form = $<HTMLFormElement>('#token-form');
const tokenInput = $<HTMLInputElement>('#token');
const loginInput = $<HTMLInputElement>('#login');
const remember = $<HTMLInputElement>('#remember');
const tokenError = $('#token-error');

let token: string | null = null;
let login = '';
let snapshot: Snapshot | null = null;
let view: ViewState = { range: 'all', granularity: 'auto' };
let controller: AbortController | null = null;

function show(name: keyof typeof views) {
  for (const [key, el] of Object.entries(views)) el.hidden = key !== name;
  document.body.dataset.view = name;
  scrollTo({ top: 0 });
}

// ---- Connect ---------------------------------------------------------------------------

/**
 * A classic token: a fine-grained one covers a single account or organization, so it
 * can't see your own private repositories and your organizations' at once. Classic
 * tokens have no read-only private scope; the page only ever reads with it. Their
 * form can't be pre-filled with an expiry, so the hint asks for one.
 */
function tokenLink() {
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  $<HTMLAnchorElement>('#make-token').href = `https://github.com/settings/tokens/new?${new URLSearchParams({
    description: `github-stats ${stamp}`,
    scopes: 'repo,read:org',
  })}`;
}

function setError(message: string) {
  tokenError.textContent = message;
  tokenInput.setAttribute('aria-invalid', message ? 'true' : 'false');
}

form.addEventListener('submit', (e) => {
  e.preventDefault();
  const value = tokenInput.value.trim();
  if (!value) {
    setError('Paste a token first. The links under the field make one in a few clicks.');
    tokenInput.focus();
    return;
  }
  if (/\s/.test(value)) {
    setError('That does not look like a token: it has spaces in it.');
    tokenInput.focus();
    return;
  }
  setError('');
  token = value;
  login = loginInput.value.trim();
  if (remember.checked) sessionStorage.setItem(TOKEN_KEY, value);
  else sessionStorage.removeItem(TOKEN_KEY);
  void load();
});

tokenInput.addEventListener('input', () => tokenInput.getAttribute('aria-invalid') === 'true' && setError(''));

$('#reveal').addEventListener('click', (e) => {
  const button = e.currentTarget as HTMLButtonElement;
  const visible = tokenInput.type === 'password';
  tokenInput.type = visible ? 'text' : 'password';
  button.setAttribute('aria-pressed', String(visible));
  button.setAttribute('aria-label', visible ? 'Hide token' : 'Show token');
  button.textContent = visible ? 'Hide' : 'Show';
});

$('#sample').addEventListener('click', () => {
  stopHistory();
  token = null;
  snapshot = sampleSnapshot();
  showDashboard();
});

$<HTMLInputElement>('#open-file').addEventListener('change', async (e) => {
  const input = e.currentTarget as HTMLInputElement;
  const file = input.files?.[0];
  input.value = '';
  if (!file) return;
  try {
    // A saved file can be any version, so `version` is read before trusting the shape.
    const data = JSON.parse(await file.text()) as Omit<Partial<Snapshot>, 'version'> & { version?: number };
    if (data.version === 1) throw new Error('it was saved by an older version of this page; load your stats again and save a new one');
    if (data.version !== 2 || !data.profile || !Array.isArray(data.calendar) || !Array.isArray(data.prs)) {
      throw new Error('not a github-stats snapshot');
    }
    // Snapshots saved before lines per repository existed have none.
    data.commitLines ??= [];
    stopHistory();
    token = null;
    snapshot = data as Snapshot;
    view = { range: 'all', granularity: 'auto' };
    showDashboard();
  } catch (err) {
    setError(`Could not open ${file.name}: ${(err as Error).message}.`);
  }
});

// ---- Loading ---------------------------------------------------------------------------

const STATE_TEXT: Record<Progress['state'], string> = { waiting: 'Waiting', running: 'Reading', done: 'Done', failed: 'Skipped' };

function renderSteps(steps: Progress[]) {
  const list = $('#steps');
  list.replaceChildren(
    ...steps.map((s) => {
      const li = document.createElement('li');
      li.className = `step ${s.state}`;
      const count = s.done ? (s.total !== null ? `${num(s.done)} of ${num(s.total)}` : num(s.done)) : '';
      li.innerHTML = `<span class="step-mark" aria-hidden="true"></span><span class="step-label"></span><span class="step-count"></span><span class="vh">, ${STATE_TEXT[s.state]}</span>`;
      li.querySelector('.step-label')!.textContent = s.label;
      li.querySelector('.step-count')!.textContent = s.state === 'failed' ? (s.detail ?? 'Skipped') : count;
      return li;
    }),
  );
  // Each step weighs the same; a running step counts by how far through its pages it is.
  const share = steps.reduce((sum, s) => {
    if (s.state === 'done' || s.state === 'failed') return sum + 1;
    if (s.state === 'running') return sum + (s.total ? Math.min(0.95, s.done / s.total) : 0.3);
    return sum;
  }, 0);
  $('#progress-bar').style.transform = `scaleX(${(share / steps.length).toFixed(3)})`;
}

async function load() {
  if (!token) return;
  show('loading');
  $('#loading-h').textContent = login ? `Reading ${login}'s history` : 'Reading your history';
  $('#loading-h').focus();
  stopHistory();
  controller = new AbortController();
  let pending: Progress[] | null = null;
  let frame = 0;
  try {
    const result = await collect({
      token,
      login,
      signal: controller.signal,
      onProgress: (steps) => {
        pending = steps;
        frame ||= requestAnimationFrame(() => {
          frame = 0;
          if (pending) renderSteps(pending);
        });
      },
    });
    snapshot = result.snapshot;
    showDashboard();
    offerHistory(result.plan);
  } catch (err) {
    cancelAnimationFrame(frame);
    show('connect');
    if (err instanceof GitHubError && err.kind === 'aborted') return;
    const reset = err instanceof GitHubError && err.resetAt ? ` It resets at ${new Date(err.resetAt).toLocaleTimeString()}.` : '';
    setError(`${(err as Error).message}${reset}`);
    if (err instanceof GitHubError && err.kind === 'notfound') loginInput.focus();
    else tokenInput.focus();
  } finally {
    controller = null;
  }
}

$('#stop').addEventListener('click', () => controller?.abort());

// ---- Commit history: a separate, optional phase ----------------------------------------

/** A read that needs less than this share of what the token has left this hour just runs. */
const AUTO_SHARE = 0.2;

const panel = $('#history-panel');
let plan: HistoryPlan | null = null;
let historyCtl: AbortController | null = null;

function stopHistory() {
  historyCtl?.abort();
  historyCtl = null;
  plan = null;
  panel.hidden = true;
}

function minutes(seconds: number) {
  return seconds < 90 ? `${Math.max(5, Math.round(seconds / 5) * 5)} seconds` : `${Math.round(seconds / 60)} minutes`;
}

function showPanel(html: string, actions: [label: string, run: () => void, primary?: boolean][]) {
  panel.innerHTML = `<p>${html}</p><div class="hp-actions"></div>`;
  const row = panel.querySelector('.hp-actions')!;
  for (const [label, run, primary] of actions) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = `btn ${primary ? 'primary' : 'ghost'}`;
    b.textContent = label;
    b.addEventListener('click', run);
    row.append(b);
  }
  panel.hidden = false;
}

function offerHistory(next: HistoryPlan) {
  if (!snapshot || next.repos.length === 0) return;
  plan = next;
  const est = estimateHistory(next);
  // Each history request costs one point, so requests and the allowance compare directly.
  const left = snapshot.api.remaining;
  if (left !== null && est.requests < left * AUTO_SHARE) {
    void runHistory();
    return;
  }
  const share = left ? ` That is ${pct(est.requests, left)} of the ${num(left)} requests this token has left this hour.` : '';
  const over =
    left !== null && est.requests > left
      ? ` It will stop at the limit; you can resume after ${snapshot.api.resetAt ? new Date(snapshot.api.resetAt).toLocaleTimeString([], { timeStyle: 'short' }) : 'the hour resets'}.`
      : '';
  showPanel(
    `<strong>Commit times, private commits and lines per repository</strong> come from reading each repository's history: ${plural(next.repos.length, 'repository', 'repositories')}, ${est.atLeast ? 'at least ' : 'about '}${num(est.requests)} requests and ${est.atLeast ? 'at least ' : 'about '}${minutes(est.seconds)}.${share}${over} Until then commits come from GitHub's daily counts, without times.`,
    [
      ['Read in background', () => void runHistory(), true],
      ['Skip', () => (panel.hidden = true)],
    ],
  );
}

async function runHistory() {
  if (!snapshot || !plan || !token) return;
  const snap = snapshot;
  const current = plan;
  const total = snap.history.total;
  const remaining = new Map(current.repos.map((r) => [r.name, r]));
  historyCtl = new AbortController();
  const ctl = historyCtl;
  const progress = () =>
    showPanel(
      `<strong>Reading commit history</strong> in the background: ${num(snap.history.read)} of ${plural(total, 'repository', 'repositories')}.<span class="hp-bar"><span style="transform:scaleX(${(snap.history.read / total).toFixed(3)})"></span></span>`,
      [['Stop', () => ctl.abort()]],
    );
  progress();
  try {
    const done = await readHistory({
      token,
      plan: current,
      signal: ctl.signal,
      onRepo: ({ repo, days, times, lines }) => {
        // Only repositories the graph never listed bring days, so nothing is replaced.
        if (days) snap.commitDays.push(...days);
        for (const t of times) snap.commitTimes.push(t);
        snap.commitLines.push(...lines);
        snap.history.read++;
        remaining.delete(repo);
        progress();
      },
    });
    snap.notes.push(...done.notes);
    snap.api.requests += done.requests;
    snap.api.pointsUsed += done.pointsUsed;
    plan = null;
    panel.hidden = true;
  } catch (err) {
    // Whatever finished is merged; the rest can be read later.
    plan = { userId: current.userId, repos: [...remaining.values()] };
    if (err instanceof GitHubError && err.kind === 'rate') {
      const at = err.resetAt ? new Date(err.resetAt).toLocaleTimeString([], { timeStyle: 'short' }) : 'the hour resets';
      showPanel(`<strong>Hit the hourly API limit</strong> after ${num(snap.history.read)} of ${plural(total, 'repository', 'repositories')}. Resume after ${at}.`, [
        ['Resume', () => void runHistory(), true],
        ['Dismiss', () => (panel.hidden = true)],
      ]);
    } else if (err instanceof GitHubError && err.kind === 'aborted') {
      if (historyCtl === ctl) {
        showPanel(`<strong>Stopped</strong> after ${num(snap.history.read)} of ${plural(total, 'repository', 'repositories')}.`, [
          ['Resume', () => void runHistory(), true],
          ['Dismiss', () => (panel.hidden = true)],
        ]);
      }
    } else {
      showPanel(`<strong>Commit history stopped:</strong> ${esc((err as Error).message)}`, [
        ['Try again', () => void runHistory(), true],
        ['Dismiss', () => (panel.hidden = true)],
      ]);
    }
  } finally {
    snap.commitDays.sort((a, b) => a.date.localeCompare(b.date));
    snap.commitTimes.sort();
    // A new load or reset replaces the snapshot; only redraw the one this run belongs to.
    if (snapshot === snap) drawDashboard();
  }
}

// ---- Dashboard -------------------------------------------------------------------------

function showDashboard() {
  if (!snapshot) return;
  show('dashboard');
  drawDashboard();
  document.title = `${snapshot.profile.login} · GitHub Stats`;
  $('#overview-h').setAttribute('tabindex', '-1');
  $('#overview-h').focus({ preventScroll: true });
}

/** The address bar mirrors who and what is shown, so the URL can be shared or bookmarked. */
function syncUrl() {
  const params = new URLSearchParams();
  if (snapshot?.sample) params.set('sample', '');
  else if (snapshot) params.set('user', snapshot.profile.login);
  if (view.range !== 'all') params.set('range', view.range);
  if (view.granularity !== 'auto') params.set('group', view.granularity);
  const query = params.toString().replace(/=(?=&|$)/g, '');
  history.replaceState(null, '', query ? `?${query}` : location.pathname);
}

function drawDashboard() {
  if (!snapshot) return;
  syncUrl();
  const y = scrollY;
  renderDashboard(views.dashboard, snapshot, view, {
    onChange: (next) => {
      view = next;
      drawDashboard();
    },
    onSave: save,
    onReload: token ? () => void load() : null,
    onReset: reset,
  });
  scrollTo({ top: y });
}

function save() {
  if (!snapshot) return;
  const blob = new Blob([JSON.stringify(snapshot)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `github-stats-${snapshot.profile.login}-${snapshot.fetchedAt.slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function reset() {
  stopHistory();
  token = null;
  snapshot = null;
  sessionStorage.removeItem(TOKEN_KEY);
  tokenInput.value = '';
  remember.checked = false;
  history.replaceState(null, '', location.pathname);
  document.title = START_TITLE;
  views.dashboard.replaceChildren();
  show('connect');
  tokenInput.focus();
}

// ---- Preview on the start page: the real charts, drawn from the sample ------------------

function drawPreview() {
  const sample = sampleSnapshot();
  const end = sample.calendar.at(-1)!.date;
  const from = addDays(end, -7 * 26 + 1);
  const range = { from, to: end };
  const cal = sample.calendar.filter((d) => d.date >= from);
  const prs = sample.prs.filter((p) => dayOf(p) >= from);
  const total = cal.reduce((s, d) => s + d.count, 0);
  const el = $('#preview');
  el.innerHTML = `
    <div class="pv-head"><span class="pv-dot"></span>sample-user<span class="pv-range">last 6 months</span></div>
    <dl class="pv-kpis">
      <div><dt>Contributions</dt><dd>${num(total)}</dd></div>
      <div><dt>Pull requests</dt><dd>${num(prs.length)}</dd></div>
      <div><dt>Merged</dt><dd>${num(prs.filter((p) => p.state === 'MERGED').length)}</dd></div>
    </dl>
    <div class="pv-heat"></div>
    <div class="pv-chart"></div>`;
  heatmap(el.querySelector('.pv-heat')!, { label: 'Sample contribution calendar', from, to: end, counts: new Map(cal.map((d) => [d.date, d.count])), unit: 'contribution' });
  const keys = bucketRange(from, end, 'week');
  timeChart(el.querySelector('.pv-chart')!, {
    label: 'Sample weekly activity',
    labels: keys.map((k) => bucketLabel(k, 'week')),
    titles: keys.map((k) => bucketTitle(k, 'week')),
    series: [
      { name: 'Commits', values: countByBucket(sample.commitDays, (c) => c.date, range, 'week', (c) => c.count), color: 'var(--c1)' },
      { name: 'Pull requests', values: countByBucket(prs, dayOf, range, 'week'), color: 'var(--c2)' },
    ],
    height: 150,
  });
}

// ---- Start -----------------------------------------------------------------------------

initTooltips();
tokenLink();
const params = new URLSearchParams(location.search);
loginInput.value = params.get('user') ?? '';
const GROUPS: ViewState['granularity'][] = ['auto', 'week', 'month', 'quarter', 'year'];
view = {
  range: /^(all|365|\d{4})$/.test(params.get('range') ?? '') ? params.get('range')! : 'all',
  granularity: GROUPS.find((g) => g === params.get('group')) ?? 'auto',
};
const kept = sessionStorage.getItem(TOKEN_KEY);
if (kept) {
  tokenInput.value = kept;
  remember.checked = true;
}
if (params.has('sample')) $('#sample').click();
else show('connect');
drawPreview();
