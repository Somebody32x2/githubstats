import { Client, describe, GitHubError, paginate, type Connection, type QueryResult } from './api';
import type {
  Comment,
  CommitDay,
  DayCount,
  Dated,
  Issue,
  LineDay,
  Profile,
  Progress,
  PullRequest,
  Repo,
  Review,
  Snapshot,
  Starred,
} from './types';
import { localDate } from './dates';
import { plural } from './format';
import { countCommit, isMerge, lineDays, needsFiles, type CommitLines, type FileLines } from './stats';

export interface CollectOptions {
  token: string;
  /** Empty means the token's own account. */
  login: string;
  signal: AbortSignal;
  onProgress: (steps: Progress[]) => void;
}

const LIMITS = {
  prs: 5000,
  issues: 5000,
  comments: 10000,
  discussionComments: 2000,
  repos: 2000,
  starred: 5000,
  forksPerRepo: 500,
  commitsPerRepo: 10000,
};

const PROFILE_BASE = `id login name url bio company location createdAt avatarUrl(size: 160) followers { totalCount } following { totalCount }`;

/**
 * Each of these is asked for under its own `user` alias. A fine-grained token refuses
 * some of them ("Resource not accessible by personal access token"), and GitHub then
 * nulls the nearest nullable parent; with one alias per field only that field is lost.
 */
const PROFILE_EXTRAS = {
  years: 'contributionsCollection { contributionYears }',
  orgs: 'organizations(first: 20) { nodes { login avatarUrl(size: 64) } }',
  repos: 'repositories(ownerAffiliations: OWNER) { totalCount }',
  prs: 'pullRequests { totalCount }',
  issues: 'issues { totalCount }',
  issueComments: 'issueComments { totalCount }',
  commitComments: 'commitComments { totalCount }',
  discussionComments: 'repositoryDiscussionComments { totalCount }',
  starred: 'starredRepositories { totalCount }',
} as const;

interface Count {
  totalCount: number;
}

interface RawProfile {
  id: string;
  login: string;
  name: string | null;
  url: string;
  bio: string | null;
  company: string | null;
  location: string | null;
  createdAt: string;
  avatarUrl: string;
  followers: Count;
  following: Count;
}

interface RawExtras {
  years: { contributionsCollection: { contributionYears: number[] } } | null;
  orgs: { organizations: { nodes: { login: string; avatarUrl: string }[] } } | null;
  repos: { repositories: Count } | null;
  prs: { pullRequests: Count } | null;
  issues: { issues: Count } | null;
  issueComments: { issueComments: Count } | null;
  commitComments: { commitComments: Count } | null;
  discussionComments: { repositoryDiscussionComments: Count } | null;
  starred: { starredRepositories: Count } | null;
}

type Step = 'profile' | 'years' | 'plan' | 'reviews' | 'prs' | 'issues' | 'comments' | 'discussions' | 'repos' | 'stars' | 'starred';

const STEP_LABELS: Record<Step, string> = {
  profile: 'Profile',
  years: 'Contribution calendar and commits',
  reviews: 'Code reviews',
  prs: 'Pull requests',
  issues: 'Issues',
  comments: 'Issue and pull request comments',
  discussions: 'Discussion comments',
  repos: 'Repositories and languages',
  stars: 'Stars and forks received',
  starred: 'Repositories you starred',
  plan: 'Repositories with your commits',
};

export async function collect(opts: CollectOptions): Promise<{ snapshot: Snapshot; plan: HistoryPlan }> {
  const client = new Client(opts.token, opts.signal);
  const steps = new Map<Step, Progress>(
    (Object.keys(STEP_LABELS) as Step[]).map((step) => [
      step,
      { step, label: STEP_LABELS[step], done: 0, total: null, state: 'waiting' },
    ]),
  );
  const emit = () => opts.onProgress([...steps.values()].map((p) => ({ ...p })));
  const update = (step: Step, patch: Partial<Progress>) => {
    Object.assign(steps.get(step)!, patch);
    emit();
  };
  const notes: string[] = [];

  /** Runs one part; a failure there becomes a note instead of ending the whole load. */
  async function part<T>(step: Step, fallback: T, run: () => Promise<T>): Promise<T> {
    update(step, { state: 'running' });
    try {
      const value = await run();
      update(step, { state: 'done' });
      return value;
    } catch (err) {
      if (err instanceof GitHubError && (err.kind === 'aborted' || err.kind === 'auth' || err.kind === 'rate')) throw err;
      const message = (err as Error).message;
      update(step, { state: 'failed', detail: message });
      notes.push(`${STEP_LABELS[step]} could not be loaded: ${message}`);
      return fallback;
    }
  }

  // 1. Who: the token's own account, or the login asked for.
  update('profile', { state: 'running' });
  const viewer = (await client.query<{ viewer: { login: string } }>('query { viewer { login } }')).data.viewer.login;
  const login = opts.login.trim().replace(/^@/, '') || viewer;
  const first = await client.query<{ base: RawProfile | null } & RawExtras>(
    `query($login: String!) {
      base: user(login: $login) { ${PROFILE_BASE} }
      ${Object.entries(PROFILE_EXTRAS)
        .map(([alias, field]) => `${alias}: user(login: $login) { ${field} }`)
        .join('\n')}
    }`,
    { login },
  );
  const raw = first.data.base;
  if (!raw) {
    if (first.errors.some((e) => e.type === 'NOT_FOUND') || first.errors.length === 0) {
      throw new GitHubError(`No GitHub user named “${login}”.`, 'notfound');
    }
    throw new GitHubError(describe(first.errors), 'graphql');
  }
  const x = first.data;
  const hidden = (Object.keys(PROFILE_EXTRAS) as (keyof RawExtras)[]).filter((k) => !x[k]);
  if (hidden.length) {
    notes.push(`This token could not read some profile totals (${hidden.join(', ')}); they show as 0.`);
  }
  const viewerIsUser = viewer.toLowerCase() === raw.login.toLowerCase();
  const profile: Profile = {
    login: raw.login,
    name: raw.name,
    url: raw.url,
    bio: raw.bio,
    company: raw.company,
    location: raw.location,
    createdAt: raw.createdAt,
    avatarUrl: raw.avatarUrl,
    followers: raw.followers.totalCount,
    following: raw.following.totalCount,
    orgs: x.orgs?.organizations.nodes ?? [],
    totals: {
      repos: x.repos?.repositories.totalCount ?? 0,
      prs: x.prs?.pullRequests.totalCount ?? 0,
      issues: x.issues?.issues.totalCount ?? 0,
      issueComments: x.issueComments?.issueComments.totalCount ?? 0,
      commitComments: x.commitComments?.commitComments.totalCount ?? 0,
      discussionComments: x.discussionComments?.repositoryDiscussionComments.totalCount ?? 0,
      starred: x.starred?.starredRepositories.totalCount ?? 0,
    },
  };
  update('profile', { state: 'done', done: 1, total: 1 });
  // Without the years list, every year since the account was made is asked for.
  const joinedYear = new Date(raw.createdAt).getUTCFullYear();
  const years = x.years
    ? [...x.years.contributionsCollection.contributionYears].sort((a, b) => a - b)
    : Array.from({ length: new Date().getUTCFullYear() - joinedYear + 1 }, (_, i) => joinedYear + i);
  const vars = { login: raw.login };

  const [yearData, prs, issues, comments, discussions, repos, starred] = await Promise.all([
    part('years', null, () => fetchYears(client, raw.login, years, (done) => update('years', { done, total: years.length }))),
    part('prs', [], () => fetchPullRequests(client, vars, notes, (done, total) => update('prs', { done, total }))),
    part('issues', [], () => fetchIssues(client, vars, notes, (done, total) => update('issues', { done, total }))),
    part('comments', [], () => fetchComments(client, vars, notes, (done, total) => update('comments', { done, total }))),
    part('discussions', [], () => fetchDiscussionComments(client, vars, notes, (done, total) => update('discussions', { done, total }))),
    part('repos', [], () => fetchRepos(client, vars, notes, (done, total) => update('repos', { done, total }))),
    part('starred', [], () => fetchStarred(client, vars, notes, (done, total) => update('starred', { done, total }))),
  ]);

  const reviews = await part('reviews', [], async () => {
    if (!yearData) return [];
    return fetchMoreReviews(client, raw.login, yearData.reviewPages, yearData.reviews, (done, total) =>
      update('reviews', { done, total }),
    );
  });

  const graphDays = yearData?.commitDays ?? [];
  const [received, plan] = await Promise.all([
    part('stars', { stars: [], forks: [] }, () =>
      fetchStarsAndForks(client, repos.map((r) => r.raw), notes, (done, total) => update('stars', { done, total })),
    ),
    part('plan', { userId: raw.id, repos: [] } satisfies HistoryPlan, () =>
      planHistory(client, raw, graphDays, repos.filter((r) => r.repo.isPrivate && !r.repo.isFork).map((r) => r.repo.name), notes),
    ),
  ]);

  // Repositories created: the ones the account owns (not forks), by creation date, plus
  // ones it created under organizations, which only the contribution graph records.
  const created = new Map<string, string>();
  for (const r of repos) if (!r.repo.isFork) created.set(r.repo.name, r.repo.createdAt);
  for (const c of yearData?.reposCreated ?? []) if (!created.has(c.repo)) created.set(c.repo, c.at);

  const snapshot: Snapshot = {
    version: 2,
    fetchedAt: new Date().toISOString(),
    viewerIsUser,
    profile,
    calendar: yearData?.calendar ?? [],
    commitDays: graphDays,
    commitTimes: [],
    commitLines: [],
    history: { read: 0, total: plan.repos.length },
    reposCreated: [...created].map(([repo, at]) => ({ repo, at })).sort((a, b) => a.at.localeCompare(b.at)),
    reviews,
    prs,
    issues,
    comments: [...comments, ...discussions],
    repos: repos.map((r) => r.repo),
    stars: received.stars,
    forks: received.forks,
    starred,
    notes,
    api: { requests: client.requests, pointsUsed: client.pointsUsed, remaining: client.remaining, resetAt: client.resetAt },
  };
  return { snapshot, plan };
}

// ---------------------------------------------------------------------------------------
// Commits from repository history. The contribution graph gives commits per day with
// no time, and none at all for private repositories (it lumps those into one
// "restricted" count, whatever the token). A repository's history has both: every
// commit on the default branch authored by this account, with its time and lines.
//
// Where the graph has a repository, its day counts stay: they are GitHub's own and
// can be higher than an author-filtered history (on one large account 823 against 709),
// and they always agree with the calendar. History then adds only the times. For the
// private repositories the graph hides, history supplies the counts too.
//
// Reading it costs a request per 100 commits per repository, which for a long history
// is minutes and a real share of the hourly allowance. So it runs as its own phase:
// `collect` returns a plan with an estimate, and `readHistory` runs it, reporting each
// repository as it finishes so the page can merge results and stop at any point.

export interface HistoryPlan {
  userId: string;
  /** `commits` is the graph's all-time count; null for private repositories it hides. */
  repos: { name: string; commits: number | null }[];
}

/**
 * Seconds per request with four in flight. Measured at 0.08 s on a small account and
 * 0.57 s on a very large one (full 100-commit pages, slow queries); this sits between.
 */
const SECONDS_PER_REQUEST = 0.3;

export function estimateHistory(plan: HistoryPlan) {
  const requests = plan.repos.reduce((s, r) => s + Math.max(1, Math.ceil(Math.min(r.commits ?? 0, LIMITS.commitsPerRepo) / 100)), 0);
  return {
    requests,
    seconds: Math.ceil(requests * SECONDS_PER_REQUEST),
    /** Private repositories' sizes are unknown until read, so the estimate is a floor. */
    atLeast: plan.repos.some((r) => r.commits === null),
  };
}

type HistoryData = {
  repository: { defaultBranchRef: { target: { history?: Connection<CommitLines> } | null } | null } | null;
};

async function planHistory(
  client: Client,
  user: RawProfile,
  graphDays: CommitDay[],
  ownedPrivate: string[],
  notes: string[],
): Promise<HistoryPlan> {
  // Repositories the token can't open come back as null nodes.
  type Node = { nameWithOwner: string } | null;
  const contributed = await paginate<Node, UserConn<Node, 'repositoriesContributedTo'>>(client, {
    query: `query($login: String!, $first: Int!, $after: String) { user(login: $login) {
      repositoriesContributedTo(first: $first, after: $after, privacy: PRIVATE, includeUserRepositories: true, contributionTypes: [COMMIT]) {
        totalCount pageInfo { hasNextPage endCursor } nodes { nameWithOwner }
      }
    } }`,
    variables: { login: user.login },
    pick: (d) => d.user?.repositoriesContributedTo,
    maxItems: 1000,
  });
  const hiddenRepos = contributed.items.filter((r) => !r).length;
  const visible = contributed.items.flatMap((r) => (r ? [r.nameWithOwner] : []));
  if (hiddenRepos) {
    notes.push(
      `${plural(hiddenRepos, 'private repository', 'private repositories')} you committed to can't be opened with this token (a fine-grained token covers one account or organization). A classic token with the repo scope reads them.`,
    );
  }
  const graphCounts = new Map<string, number>();
  for (const c of graphDays) graphCounts.set(c.repo, (graphCounts.get(c.repo) ?? 0) + c.count);
  const names = [...new Set([...graphCounts.keys(), ...ownedPrivate, ...visible])];
  return { userId: user.id, repos: names.map((name) => ({ name, commits: graphCounts.get(name) ?? null })) };
}

/**
 * A commit's changed files, up to the 3,000 GitHub lists, 300 per page. A diff too big
 * for GitHub to build fails with a 422 or 5xx; files not listed count as left out.
 */
async function commitFiles(client: Client, repo: string, oid: string): Promise<FileLines[]> {
  const files: FileLines[] = [];
  for (let page = 1; ; page++) {
    try {
      const { data, next } = await client.rest<{ files?: FileLines[] }>(`/repos/${repo}/commits/${oid}?page=${page}`);
      files.push(...(data.files ?? []));
      if (!next) return files;
    } catch (err) {
      if (err instanceof GitHubError && (err.kind === 'server' || err.kind === 'graphql')) return files;
      throw err;
    }
  }
}

export interface RepoHistory {
  repo: string;
  /** Commits per day for a repository the graph doesn't cover; null when it does. */
  days: CommitDay[] | null;
  times: string[];
  lines: LineDay[];
}

export interface HistoryOptions {
  token: string;
  plan: HistoryPlan;
  signal: AbortSignal;
  onRepo: (result: RepoHistory) => void;
}

/**
 * Reads every planned repository's history. Stops by throwing on abort or when the
 * hourly allowance runs out; everything reported through `onRepo` so far stays valid.
 */
export async function readHistory(opts: HistoryOptions): Promise<{ notes: string[]; requests: number; pointsUsed: number }> {
  const client = new Client(opts.token, opts.signal);
  const { plan } = opts;
  const refused: string[] = [];
  const untimed: string[] = [];
  let partial = 0;
  let reason = '';
  await Promise.all(
    plan.repos.map(async ({ name, commits: graphCount }) => {
      const [owner, repo] = name.split('/');
      const fromGraph = graphCount !== null;
      try {
        const res = await paginate<CommitLines, HistoryData>(client, {
          query: `query($owner: String!, $name: String!, $author: ID!, $first: Int!, $after: String) {
            repository(owner: $owner, name: $name) { defaultBranchRef { target { ... on Commit {
              history(first: $first, after: $after, author: { id: $author }) {
                totalCount pageInfo { hasNextPage endCursor } nodes { oid authoredDate additions deletions parents(first: 1) { totalCount } }
              }
            } } } }
          }`,
          variables: { owner, name: repo, author: plan.userId },
          pick: (d) => d.repository?.defaultBranchRef?.target?.history,
          maxItems: LIMITS.commitsPerRepo,
        });
        const times = res.items.map((c) => c.authoredDate);
        const counted = await Promise.all(
          res.items
            .filter((c) => !isMerge(c))
            .map(async (c) => countCommit(c, needsFiles(c) ? await commitFiles(client, name, c.oid) : null)),
        );
        const lines = lineDays(name, counted);
        if (res.truncated) partial++;
        if (fromGraph) {
          opts.onRepo({ repo: name, days: null, times, lines });
        } else {
          const perDay = new Map<string, number>();
          for (const t of times) perDay.set(localDate(t), (perDay.get(localDate(t)) ?? 0) + 1);
          opts.onRepo({ repo: name, days: [...perDay].map(([date, count]) => ({ date, repo: name, count })), times, lines });
        }
      } catch (err) {
        if (err instanceof GitHubError && (err.kind === 'aborted' || err.kind === 'auth' || err.kind === 'rate')) throw err;
        (fromGraph ? untimed : refused).push(name);
        reason = (err as Error).message;
        opts.onRepo({ repo: name, days: null, times: [], lines: [] });
      }
    }),
  );
  const notes: string[] = [];
  if (refused.length) {
    notes.push(
      `Commits in ${plural(refused.length, 'private repository', 'private repositories')} could not be read (${reason}). A fine-grained token needs Contents: read on them, and only covers one account or organization; a classic token with the repo scope covers all.`,
    );
  }
  if (untimed.length) {
    notes.push(
      `GitHub couldn't return the history of ${untimed.join(', ')} (${reason}). Commits there are counted from the contribution graph, without times in "When you work" or lines changed.`,
    );
  }
  if (partial) {
    notes.push(
      `${plural(partial, 'repository has', 'repositories have')} more than ${LIMITS.commitsPerRepo.toLocaleString()} of your commits: only the newest ${LIMITS.commitsPerRepo.toLocaleString()} were read, so older ones have no times in "When you work" and no lines changed${refused.length ? '' : ' (counts from the contribution graph are complete)'}.`,
    );
  }
  return { notes, requests: client.requests, pointsUsed: client.pointsUsed };
}

// ---------------------------------------------------------------------------------------
// Years: calendar, totals, commits per repository per day, first page of reviews.

interface RawReviewNode {
  occurredAt: string;
  pullRequestReview: { state: string } | null;
  repository: { nameWithOwner: string };
}

interface RawYear {
  contributionCalendar: {
    weeks: { contributionDays: { date: string; contributionCount: number }[] }[];
  };
  pullRequestReviewContributions: Connection<RawReviewNode>;
  /** Repositories created that year; private ones the token can't see come back null. */
  repositoryContributions: { nodes: ({ occurredAt: string; repository: { nameWithOwner: string; isFork: boolean } } | null)[] };
}

interface RawMonth {
  commitContributionsByRepository: {
    repository: { nameWithOwner: string };
    contributions: { nodes: { occurredAt: string; commitCount: number }[] };
  }[];
}

const REVIEW_FIELDS = `totalCount pageInfo { hasNextPage endCursor } nodes { occurredAt pullRequestReview { state } repository { nameWithOwner } }`;

function iso(d: Date) {
  return d.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

async function fetchYears(client: Client, login: string, years: number[], onDone: (done: number) => void) {
  const now = new Date();
  const calendar: DayCount[] = [];
  const reposCreated: Dated[] = [];
  const commitDays: CommitDay[] = [];
  const reviews: Review[] = [];
  const reviewPages: { year: number; after: string }[] = [];
  let done = 0;

  await Promise.all(
    years.map(async (year) => {
      const from = new Date(Date.UTC(year, 0, 1));
      const to = new Date(Math.min(Date.UTC(year + 1, 0, 1) - 1000, now.getTime()));
      // Commits are read month by month so a repository never has more than 31 days
      // of entries, which keeps each list inside one page.
      const months: string[] = [];
      for (let m = 0; m < 12; m++) {
        const start = new Date(Date.UTC(year, m, 1));
        if (start > now) break;
        const end = new Date(Math.min(Date.UTC(year, m + 1, 1) - 1000, now.getTime()));
        months.push(
          `m${m}: contributionsCollection(from: "${iso(start)}", to: "${iso(end)}") {
            commitContributionsByRepository(maxRepositories: 100) {
              repository { nameWithOwner }
              contributions(first: 31) { nodes { occurredAt commitCount } }
            }
          }`,
        );
      }
      const res = await client.query<{ user: Record<string, RawYear | RawMonth | null> | null }>(
        `query($login: String!) { user(login: $login) {
          y: contributionsCollection(from: "${iso(from)}", to: "${iso(to)}") {
            contributionCalendar { weeks { contributionDays { date contributionCount } } }
            pullRequestReviewContributions(first: 100) { ${REVIEW_FIELDS} }
            repositoryContributions(first: 100) { nodes { occurredAt repository { nameWithOwner isFork } } }
          }
          ${months.join('\n')}
        } }`,
        { login },
      );
      if (!res.data.user?.y) throw new GitHubError(describe(res.errors), 'graphql');
      const y = res.data.user.y as RawYear;
      for (const week of y.contributionCalendar.weeks) {
        for (const day of week.contributionDays) {
          // A year window can spill into neighbouring weeks; keep only this year's days.
          if (day.date.startsWith(String(year))) calendar.push({ date: day.date, count: day.contributionCount });
        }
      }
      for (const node of y.repositoryContributions.nodes) {
        if (node && !node.repository.isFork) reposCreated.push({ at: node.occurredAt, repo: node.repository.nameWithOwner });
      }
      for (const node of y.pullRequestReviewContributions.nodes ?? []) reviews.push(toReview(node));
      if (y.pullRequestReviewContributions.pageInfo.hasNextPage && y.pullRequestReviewContributions.pageInfo.endCursor) {
        reviewPages.push({ year, after: y.pullRequestReviewContributions.pageInfo.endCursor });
      }
      for (let m = 0; m < months.length; m++) {
        const month = res.data.user[`m${m}`] as RawMonth | null | undefined;
        for (const entry of month?.commitContributionsByRepository ?? []) {
          for (const node of entry.contributions.nodes) {
            commitDays.push({ date: localDate(node.occurredAt), repo: entry.repository.nameWithOwner, count: node.commitCount });
          }
        }
      }
      onDone(++done);
    }),
  );

  calendar.sort((a, b) => a.date.localeCompare(b.date));
  commitDays.sort((a, b) => a.date.localeCompare(b.date));
  return { calendar, reposCreated, commitDays, reviews, reviewPages };
}

function toReview(node: RawReviewNode): Review {
  return { at: node.occurredAt, repo: node.repository.nameWithOwner, state: node.pullRequestReview?.state ?? 'COMMENTED' };
}

async function fetchMoreReviews(
  client: Client,
  login: string,
  pages: { year: number; after: string }[],
  reviews: Review[],
  onPage: (done: number, total: number | null) => void,
): Promise<Review[]> {
  onPage(reviews.length, null);
  for (const { year, after } of pages) {
    const from = iso(new Date(Date.UTC(year, 0, 1)));
    const to = iso(new Date(Math.min(Date.UTC(year + 1, 0, 1) - 1000, Date.now())));
    let cursor: string | null = after;
    while (cursor) {
      const res: { data: { user: { contributionsCollection: { pullRequestReviewContributions: Connection<RawReviewNode> } } } } =
        await client.query(
          `query($login: String!, $after: String) { user(login: $login) {
            contributionsCollection(from: "${from}", to: "${to}") { pullRequestReviewContributions(first: 100, after: $after) { ${REVIEW_FIELDS} } }
          } }`,
          { login, after: cursor },
        );
      const conn = res.data.user.contributionsCollection.pullRequestReviewContributions;
      for (const node of conn.nodes ?? []) reviews.push(toReview(node));
      onPage(reviews.length, null);
      cursor = conn.pageInfo.hasNextPage ? conn.pageInfo.endCursor : null;
    }
  }
  onPage(reviews.length, reviews.length);
  return reviews.sort((a, b) => a.at.localeCompare(b.at));
}

// ---------------------------------------------------------------------------------------
// Lists hung off the user.

type OnPage = (fetched: number, total: number | null) => void;
type UserConn<N, K extends string> = { user: Record<K, Connection<N>> | null };

function truncatedNote(notes: string[], what: string, got: number, total: number | null) {
  if (total !== null) notes.push(`Showing the newest ${got.toLocaleString()} of ${total.toLocaleString()} ${what}.`);
}

interface RawPR {
  number: number;
  title: string;
  url: string;
  state: PullRequest['state'];
  isDraft: boolean;
  createdAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  additions: number;
  deletions: number;
  changedFiles: number;
  commits: Count;
  comments: Count;
  reviews: Count | null;
  repository: { nameWithOwner: string; owner: { login: string } };
}

async function fetchPullRequests(client: Client, variables: { login: string }, notes: string[], onPage: OnPage) {
  const res = await paginate<RawPR, UserConn<RawPR, 'pullRequests'>>(client, {
    query: `query($login: String!, $first: Int!, $after: String) { user(login: $login) {
      pullRequests(first: $first, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) {
        totalCount pageInfo { hasNextPage endCursor }
        nodes {
          number title url state isDraft createdAt mergedAt closedAt additions deletions changedFiles
          commits { totalCount } comments { totalCount } reviews { totalCount }
          repository { nameWithOwner owner { login } }
        }
      }
    } }`,
    variables,
    pick: (d) => d.user?.pullRequests,
    maxItems: LIMITS.prs,
    onPage,
  });
  if (res.truncated) truncatedNote(notes, 'pull requests', res.items.length, res.total);
  return res.items
    .map(
      (p): PullRequest => ({
        at: p.createdAt,
        repo: p.repository.nameWithOwner,
        owner: p.repository.owner.login,
        number: p.number,
        title: p.title,
        url: p.url,
        state: p.state,
        draft: p.isDraft,
        mergedAt: p.mergedAt,
        closedAt: p.closedAt,
        additions: p.additions,
        deletions: p.deletions,
        files: p.changedFiles,
        commits: p.commits.totalCount,
        comments: p.comments.totalCount,
        reviews: p.reviews?.totalCount ?? 0,
      }),
    )
    .reverse();
}

interface RawIssue {
  number: number;
  title: string;
  url: string;
  state: Issue['state'];
  createdAt: string;
  closedAt: string | null;
  comments: Count;
  repository: { nameWithOwner: string; owner: { login: string } };
}

async function fetchIssues(client: Client, variables: { login: string }, notes: string[], onPage: OnPage) {
  const res = await paginate<RawIssue, UserConn<RawIssue, 'issues'>>(client, {
    query: `query($login: String!, $first: Int!, $after: String) { user(login: $login) {
      issues(first: $first, after: $after, orderBy: { field: CREATED_AT, direction: DESC }) {
        totalCount pageInfo { hasNextPage endCursor }
        nodes { number title url state createdAt closedAt comments { totalCount } repository { nameWithOwner owner { login } } }
      }
    } }`,
    variables,
    pick: (d) => d.user?.issues,
    maxItems: LIMITS.issues,
    onPage,
  });
  if (res.truncated) truncatedNote(notes, 'issues', res.items.length, res.total);
  return res.items
    .map(
      (i): Issue => ({
        at: i.createdAt,
        repo: i.repository.nameWithOwner,
        owner: i.repository.owner.login,
        number: i.number,
        title: i.title,
        url: i.url,
        state: i.state,
        closedAt: i.closedAt,
        comments: i.comments.totalCount,
      }),
    )
    .reverse();
}

interface RawComment {
  createdAt: string;
  repository: { nameWithOwner: string } | null;
  reactions: Count;
}

async function fetchComments(client: Client, variables: { login: string }, notes: string[], onPage: OnPage) {
  const res = await paginate<RawComment, UserConn<RawComment, 'issueComments'>>(client, {
    query: `query($login: String!, $first: Int!, $after: String) { user(login: $login) {
      issueComments(first: $first, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
        totalCount pageInfo { hasNextPage endCursor }
        nodes { createdAt repository { nameWithOwner } reactions { totalCount } }
      }
    } }`,
    variables,
    pick: (d) => d.user?.issueComments,
    maxItems: LIMITS.comments,
    onPage,
  });
  if (res.truncated) truncatedNote(notes, 'issue and pull request comments', res.items.length, res.total);
  return res.items
    .map((c): Comment => ({ at: c.createdAt, repo: c.repository?.nameWithOwner ?? 'unknown', kind: 'issue', reactions: c.reactions.totalCount }))
    .sort((a, b) => a.at.localeCompare(b.at));
}

interface RawDiscussionComment {
  createdAt: string;
  discussion: { repository: { nameWithOwner: string } } | null;
  reactions: Count;
}

async function fetchDiscussionComments(client: Client, variables: { login: string }, notes: string[], onPage: OnPage) {
  const res = await paginate<RawDiscussionComment, UserConn<RawDiscussionComment, 'repositoryDiscussionComments'>>(client, {
    query: `query($login: String!, $first: Int!, $after: String) { user(login: $login) {
      repositoryDiscussionComments(first: $first, after: $after) {
        totalCount pageInfo { hasNextPage endCursor }
        nodes { createdAt discussion { repository { nameWithOwner } } reactions { totalCount } }
      }
    } }`,
    variables,
    pick: (d) => d.user?.repositoryDiscussionComments,
    maxItems: LIMITS.discussionComments,
    onPage,
  });
  if (res.truncated) truncatedNote(notes, 'discussion comments', res.items.length, res.total);
  return res.items
    .map(
      (c): Comment => ({
        at: c.createdAt,
        repo: c.discussion?.repository.nameWithOwner ?? 'unknown',
        kind: 'discussion',
        reactions: c.reactions.totalCount,
      }),
    )
    .sort((a, b) => a.at.localeCompare(b.at));
}

interface RawRepo {
  id: string;
  nameWithOwner: string;
  url: string;
  description: string | null;
  isFork: boolean;
  isPrivate: boolean;
  isArchived: boolean;
  stargazerCount: number;
  forkCount: number;
  watchers: Count;
  issues: Count;
  createdAt: string;
  pushedAt: string | null;
  diskUsage: number | null;
  primaryLanguage: { name: string; color: string | null } | null;
  languages: { edges: { size: number; node: { name: string; color: string | null } }[] } | null;
}

async function fetchRepos(client: Client, variables: { login: string }, notes: string[], onPage: OnPage) {
  const res = await paginate<RawRepo, UserConn<RawRepo, 'repositories'>>(client, {
    query: `query($login: String!, $first: Int!, $after: String) { user(login: $login) {
      repositories(first: $first, after: $after, ownerAffiliations: OWNER, orderBy: { field: STARGAZERS, direction: DESC }) {
        totalCount pageInfo { hasNextPage endCursor }
        nodes {
          id nameWithOwner url description isFork isPrivate isArchived stargazerCount forkCount
          watchers { totalCount } issues(states: OPEN) { totalCount }
          createdAt pushedAt diskUsage primaryLanguage { name color }
          languages(first: 10, orderBy: { field: SIZE, direction: DESC }) { edges { size node { name color } } }
        }
      }
    } }`,
    variables,
    pick: (d) => d.user?.repositories,
    maxItems: LIMITS.repos,
    onPage,
  });
  if (res.truncated) notes.push(`Showing the ${res.items.length.toLocaleString()} most-starred of ${res.total?.toLocaleString()} repositories.`);
  return res.items.map((r) => ({
    raw: r,
    repo: {
      name: r.nameWithOwner,
      url: r.url,
      description: r.description,
      isFork: r.isFork,
      isPrivate: r.isPrivate,
      isArchived: r.isArchived,
      stars: r.stargazerCount,
      forks: r.forkCount,
      watchers: r.watchers.totalCount,
      openIssues: r.issues.totalCount,
      createdAt: r.createdAt,
      pushedAt: r.pushedAt,
      language: r.primaryLanguage?.name ?? null,
      languageColor: r.primaryLanguage?.color ?? null,
      languages: (r.languages?.edges ?? []).map((e) => ({ name: e.node.name, color: e.node.color, size: e.size })),
      diskKb: r.diskUsage ?? 0,
    } satisfies Repo,
  }));
}

interface RawStarredEdge {
  starredAt: string;
  node: { nameWithOwner: string; stargazerCount: number; primaryLanguage: { name: string; color: string | null } | null };
}

async function fetchStarred(client: Client, variables: { login: string }, notes: string[], onPage: OnPage) {
  const res = await paginate<RawStarredEdge, UserConn<RawStarredEdge, 'starredRepositories'>>(client, {
    query: `query($login: String!, $first: Int!, $after: String) { user(login: $login) {
      starredRepositories(first: $first, after: $after, orderBy: { field: STARRED_AT, direction: DESC }) {
        totalCount pageInfo { hasNextPage endCursor }
        edges { starredAt node { nameWithOwner stargazerCount primaryLanguage { name color } } }
      }
    } }`,
    variables,
    pick: (d) => d.user?.starredRepositories,
    maxItems: LIMITS.starred,
    onPage,
  });
  if (res.truncated) truncatedNote(notes, 'starred repositories', res.items.length, res.total);
  return res.items
    .map(
      (e): Starred => ({
        at: e.starredAt,
        repo: e.node.nameWithOwner,
        language: e.node.primaryLanguage?.name ?? null,
        color: e.node.primaryLanguage?.color ?? null,
        stars: e.node.stargazerCount,
      }),
    )
    .reverse();
}

// ---------------------------------------------------------------------------------------
// When each star and fork arrived, for every owned repository that has any.
//
// Since July 2026 GitHub lists a repository's stargazers only to its admins and
// collaborators, and refuses fine-grained tokens outright. The weekly star history
// endpoint answers any token, so stars come from there: one entry per star, dated at
// noon UTC of its day so it lands on that day in any time zone a person is likely in.

interface StarWeek {
  /** Unix seconds, the Sunday that starts the week. */
  week: number;
  total: number;
  /** Stars per day, Sunday first. */
  days: number[];
}

const DAY_S = 86_400;

/**
 * Walks newest to oldest and stops at the repository's current star count, so all-time
 * stars earned always equals the stars it holds today. History also records stars that
 * were later removed; those are taken to be the oldest ones, which only shifts a few
 * stars in time and never changes a total.
 */
async function fetchStars(client: Client, repo: RawRepo, out: Dated[]): Promise<boolean> {
  let left = repo.stargazerCount;
  for (let page = 1; page <= 100 && left > 0; page++) {
    const { data, next } = await client.rest<StarWeek[]>(
      `/repos/${repo.nameWithOwner}/stargazers/history?per_page=30&page=${page}`,
    );
    for (const w of data) {
      // Days run Sunday first inside a week that is newest-first; walk them backwards.
      for (let d = w.days.length - 1; d >= 0 && left > 0; d--) {
        const n = Math.min(w.days[d], left);
        const at = new Date((w.week + d * DAY_S + DAY_S / 2) * 1000).toISOString();
        for (let k = 0; k < n; k++) out.push({ at, repo: repo.nameWithOwner });
        left -= n;
      }
    }
    if (!next) return true;
  }
  return left === 0;
}

async function fetchStarsAndForks(client: Client, repos: RawRepo[], notes: string[], onPage: OnPage) {
  const stars: Dated[] = [];
  const forks: Dated[] = [];
  const starredRepos = repos.filter((r) => r.stargazerCount > 0);
  const total = starredRepos.reduce((s, r) => s + r.stargazerCount, 0);
  const refused: string[] = [];
  let reason = '';
  onPage(0, total);

  await Promise.all([
    ...starredRepos.map(async (repo) => {
      try {
        if (!(await fetchStars(client, repo, stars))) {
          notes.push(`${repo.nameWithOwner}: star history stops after 100 pages of weeks.`);
        }
      } catch (err) {
        if (err instanceof GitHubError && (err.kind === 'aborted' || err.kind === 'auth' || err.kind === 'rate')) throw err;
        refused.push(repo.nameWithOwner);
        reason = (err as Error).message;
      }
      onPage(stars.length, total);
    }),
    fetchForks(client, repos.filter((r) => r.forkCount > 0), forks).catch((err: unknown) => {
      if (err instanceof GitHubError && (err.kind === 'aborted' || err.kind === 'auth' || err.kind === 'rate')) throw err;
      notes.push(`Fork history could not be loaded: ${(err as Error).message}`);
    }),
  ]);

  if (refused.length) {
    notes.push(`Star history could not be read for ${plural(refused.length, 'repository', 'repositories')} (${reason}).`);
  }
  stars.sort((a, b) => a.at.localeCompare(b.at));
  forks.sort((a, b) => a.at.localeCompare(b.at));
  return { stars, forks };
}

/**
 * Fork creation dates, several repositories per request, each with its own cursor.
 * Repositories with tens of thousands of forks can time out on GitHub's side, so a
 * failed batch is retried smaller, down to one repository.
 */
async function fetchForks(client: Client, repos: RawRepo[], out: Dated[]) {
  const cursors = repos.map((repo) => ({ repo, after: null as string | null, got: 0, done: false }));
  let batch = 8;
  for (;;) {
    const open = cursors.filter((c) => !c.done).slice(0, batch);
    if (open.length === 0) return;
    const defs: string[] = [];
    const vars: Record<string, unknown> = {};
    const fields = open.map((c, i) => {
      defs.push(`$id${i}: ID!`, `$f${i}: String`);
      vars[`id${i}`] = c.repo.id;
      vars[`f${i}`] = c.after;
      return `r${i}: node(id: $id${i}) { ... on Repository { forks(first: 100, after: $f${i}, orderBy: { field: CREATED_AT, direction: ASC }) { pageInfo { hasNextPage endCursor } nodes { createdAt } } } }`;
    });
    let res: QueryResult<Record<string, { forks?: Connection<{ createdAt: string }> } | null>>;
    try {
      res = await client.query(`query(${defs.join(', ')}) { ${fields.join('\n')} }`, vars);
    } catch (err) {
      if (!(err instanceof GitHubError && err.kind === 'server')) throw err;
      if (batch > 1) batch = Math.max(1, batch >> 1);
      else open[0].done = true;
      continue;
    }
    open.forEach((c, i) => {
      const conn = res.data[`r${i}`]?.forks;
      for (const n of conn?.nodes ?? []) out.push({ at: n.createdAt, repo: c.repo.nameWithOwner });
      c.got += conn?.nodes?.length ?? 0;
      c.after = conn?.pageInfo.endCursor ?? null;
      c.done = !conn?.pageInfo.hasNextPage || c.got >= LIMITS.forksPerRepo;
    });
  }
}
