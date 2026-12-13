import '@fontsource-variable/mona-sans/wdth.css';
import '@fontsource-variable/geist-mono/index.css';
import './style.css';
import { GitHubError } from './api';
import { heatmap, initTooltips, timeChart } from './charts';
import { renderDashboard, type ViewState } from './dashboard';
import { addDays, bucketLabel, bucketRange, bucketTitle } from './dates';
import { sampleSnapshot } from './demo';
import { collect } from './fetch';
import { num } from './format';
import { countByBucket, dayOf } from './stats';
import type { Progress, Snapshot } from './types';

const TOKEN_KEY = 'github-stats:token';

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

function tokenLink() {
  const stamp = new Date().toISOString().slice(0, 16).replace('T', ' ');
  // Repository access ("All repositories") can't be pre-filled; GitHub's form asks for it.
  const params = new URLSearchParams({
    name: `github-stats ${stamp}`,
    description: 'Read-only token for the github-stats page. Safe to delete after use.',
    expires_in: '1',
    // Commits in private repositories come from their history, which is Contents.
    contents: 'read',
    pull_requests: 'read',
    issues: 'read',
    discussions: 'read',
  });
  $<HTMLAnchorElement>('#make-token').href = `https://github.com/settings/personal-access-tokens/new?${params}`;
  // A fine-grained token covers one account or organization; class and work
  // organizations need a classic token, which has no read-only private scope.
  $<HTMLAnchorElement>('#make-classic').href = `https://github.com/settings/tokens/new?${new URLSearchParams({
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
    const data = JSON.parse(await file.text()) as Partial<Snapshot>;
    if (data.version !== 1 || !data.profile || !Array.isArray(data.calendar) || !Array.isArray(data.prs)) {
      throw new Error('not a github-stats snapshot');
    }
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
  controller = new AbortController();
  let pending: Progress[] | null = null;
  let frame = 0;
  try {
    snapshot = await collect({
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
    showDashboard();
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

// ---- Dashboard -------------------------------------------------------------------------

function showDashboard() {
  if (!snapshot) return;
  show('dashboard');
  drawDashboard();
  document.title = `${snapshot.profile.login} · github-stats`;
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
  token = null;
  snapshot = null;
  sessionStorage.removeItem(TOKEN_KEY);
  tokenInput.value = '';
  remember.checked = false;
  history.replaceState(null, '', location.pathname);
  document.title = 'github-stats · your whole GitHub history, charted';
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
