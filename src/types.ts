/** Everything the dashboard draws, fetched once and kept in memory (or saved as JSON). */
export interface Snapshot {
  version: 2;
  fetchedAt: string;
  /** True for the built-in sample; the UI labels it on every screen. */
  sample?: boolean;
  /** The token belongs to the user shown, so private activity may be included. */
  viewerIsUser: boolean;
  profile: Profile;
  /** One entry per calendar day GitHub reports, all years. Dates are YYYY-MM-DD. */
  calendar: DayCount[];
  /** Commits per repository per day, in the viewer's time zone. */
  commitDays: CommitDay[];
  /** Authored time of every commit read from repository history (not all have one). */
  commitTimes: string[];
  /** Lines changed by the commits read from repository history, per repository per day. */
  commitLines: LineDay[];
  /**
   * Repositories whose history has been read. Until all are, commits in the rest are
   * the graph's daily counts: no times, and none for private repositories.
   */
  history: { read: number; total: number };
  /** Repositories created by the account, forks excluded. */
  reposCreated: Dated[];
  reviews: Review[];
  prs: PullRequest[];
  issues: Issue[];
  comments: Comment[];
  repos: Repo[];
  /** Stars received on the user's own repositories. */
  stars: Dated[];
  /** Forks made of the user's own repositories. */
  forks: Dated[];
  /** Repositories the user starred. */
  starred: Starred[];
  /** Places where the data is incomplete, in words a user can read. */
  notes: string[];
  api: { requests: number; pointsUsed: number; remaining: number | null; resetAt: string | null };
}

export interface Profile {
  login: string;
  name: string | null;
  avatarUrl: string;
  url: string;
  bio: string | null;
  company: string | null;
  location: string | null;
  createdAt: string;
  followers: number;
  following: number;
  orgs: { login: string; avatarUrl: string }[];
  totals: {
    repos: number;
    prs: number;
    issues: number;
    issueComments: number;
    commitComments: number;
    discussionComments: number;
    starred: number;
  };
}

export interface DayCount {
  date: string;
  count: number;
}

export interface CommitDay {
  date: string;
  repo: string;
  count: number;
}

export interface LineDay {
  date: string;
  repo: string;
  /** Commits behind the line counts; merge commits are left out. */
  commits: number;
  additions: number;
  deletions: number;
  /** Lines in data, lockfiles, generated and vendored files, not in `additions` or `deletions`. */
  leftOut: number;
}

export interface Dated {
  at: string;
  repo: string;
}

export interface Review extends Dated {
  state: string;
}

export interface PullRequest extends Dated {
  number: number;
  title: string;
  url: string;
  state: 'OPEN' | 'CLOSED' | 'MERGED';
  draft: boolean;
  mergedAt: string | null;
  closedAt: string | null;
  additions: number;
  deletions: number;
  files: number;
  commits: number;
  comments: number;
  reviews: number;
  /** Repository owner login, to tell own repos from others'. */
  owner: string;
}

export interface Issue extends Dated {
  number: number;
  title: string;
  url: string;
  state: 'OPEN' | 'CLOSED';
  closedAt: string | null;
  comments: number;
  owner: string;
}

export interface Comment extends Dated {
  kind: 'issue' | 'discussion';
  reactions: number;
}

export interface Repo {
  name: string;
  url: string;
  description: string | null;
  isFork: boolean;
  isPrivate: boolean;
  isArchived: boolean;
  stars: number;
  forks: number;
  watchers: number;
  openIssues: number;
  createdAt: string;
  pushedAt: string | null;
  language: string | null;
  languageColor: string | null;
  languages: { name: string; color: string | null; size: number }[];
  diskKb: number;
}

export interface Starred extends Dated {
  language: string | null;
  color: string | null;
  stars: number;
}

export interface Progress {
  step: string;
  label: string;
  done: number;
  total: number | null;
  state: 'waiting' | 'running' | 'done' | 'failed';
  detail?: string;
}
