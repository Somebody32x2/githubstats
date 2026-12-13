const ENDPOINT = 'https://api.github.com/graphql';

export type ErrorKind = 'auth' | 'rate' | 'forbidden' | 'network' | 'server' | 'graphql' | 'notfound' | 'aborted';

export class GitHubError extends Error {
  constructor(
    message: string,
    readonly kind: ErrorKind,
    readonly resetAt: string | null = null,
  ) {
    super(message);
  }
}

interface GraphQLError {
  message: string;
  type?: string;
  path?: (string | number)[];
}

/** GraphQL errors as one line, each with the field it hit, e.g. "… (user.organizations)". */
export function describe(errors: readonly GraphQLError[]): string {
  if (errors.length === 0) return 'GitHub returned no data';
  return [...new Set(errors.map((e) => (e.path ? `${e.message} (${e.path.join('.')})` : e.message)))].join('; ');
}

export interface QueryResult<T> {
  data: T;
  /** Errors on individual fields; the rest of `data` is still usable. */
  errors: GraphQLError[];
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  const t = setTimeout(resolve, ms);
  signal.addEventListener(
    'abort',
    () => {
      clearTimeout(t);
      reject(new GitHubError('Stopped', 'aborted'));
    },
    { once: true },
  );
  return promise;
}

/**
 * GraphQL client with GitHub's limits built in: at most `parallel` requests in flight,
 * retries on 5xx and secondary rate limits, and a running tally of points used.
 */
export class Client {
  requests = 0;
  remaining: number | null = null;
  resetAt: string | null = null;
  private firstRemaining: number | null = null;
  private active = 0;
  private queue: (() => void)[] = [];

  constructor(
    private readonly token: string,
    readonly signal: AbortSignal,
    private readonly parallel = 4,
  ) {}

  get pointsUsed(): number {
    return this.firstRemaining !== null && this.remaining !== null
      ? Math.max(0, this.firstRemaining - this.remaining)
      : 0;
  }

  query<T>(query: string, variables: Record<string, unknown> = {}): Promise<QueryResult<T>> {
    return this.limited(async () => {
      const res = await this.request(ENDPOINT, { method: 'POST', body: JSON.stringify({ query, variables }) });
      const body = (await res.json()) as { data?: T | null; errors?: GraphQLError[] } | null;
      // GitHub answers an overloaded query with a bare `null` now and then.
      if (!body) throw new GitHubError('GitHub returned an empty answer for a large query.', 'server');
      const errors = body.errors ?? [];
      if (errors.some((e) => e.type === 'RATE_LIMITED')) {
        throw new GitHubError('The token has used its hourly API allowance.', 'rate', this.resetAt);
      }
      if (!body.data) {
        const notFound = errors.find((e) => e.type === 'NOT_FOUND');
        if (notFound) throw new GitHubError(notFound.message, 'notfound');
        throw new GitHubError(describe(errors), 'graphql');
      }
      return { data: body.data, errors };
    });
  }

  /** A REST GET; `next` says whether the Link header has another page. */
  rest<T>(path: string): Promise<{ data: T; next: boolean }> {
    return this.limited(async () => {
      const res = await this.request(`https://api.github.com${path}`, { method: 'GET' });
      return { data: (await res.json()) as T, next: /rel="next"/.test(res.headers.get('link') ?? '') };
    });
  }

  private async limited<R>(run: () => Promise<R>): Promise<R> {
    await this.acquire();
    try {
      return await run();
    } finally {
      this.release();
    }
  }

  private acquire(): Promise<void> {
    if (this.active < this.parallel) {
      this.active++;
      return Promise.resolve();
    }
    const { promise, resolve } = Promise.withResolvers<void>();
    this.queue.push(resolve);
    return promise;
  }

  private release() {
    const next = this.queue.shift();
    if (next) next();
    else this.active--;
  }

  /** Sends with retries; resolves only with a 2xx response. */
  private async request(url: string, init: { method: string; body?: string }): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
      if (this.signal.aborted) throw new GitHubError('Stopped', 'aborted');
      let res: Response;
      try {
        res = await fetch(url, {
          ...init,
          headers: { Authorization: `bearer ${this.token}`, 'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2026-03-10' },
          signal: this.signal,
          cache: 'no-store',
        });
      } catch (err) {
        if (this.signal.aborted) throw new GitHubError('Stopped', 'aborted');
        if (attempt < 3) {
          await sleep(1000 * 2 ** attempt, this.signal);
          continue;
        }
        throw new GitHubError(`Could not reach api.github.com (${(err as Error).message})`, 'network');
      }
      this.requests++;
      this.readLimits(res.headers);

      if (res.status === 401) {
        throw new GitHubError('GitHub did not accept this token. It may be mistyped, expired or revoked.', 'auth');
      }
      if (res.status === 403 || res.status === 429) {
        const retryAfter = Number(res.headers.get('retry-after'));
        const text = await res.text();
        if (res.headers.get('x-ratelimit-remaining') === '0') {
          throw new GitHubError('The token has used its hourly API allowance.', 'rate', this.resetAt);
        }
        // A plain 403 is a permission the token lacks, not something to wait out.
        if (res.status === 403 && !retryAfter && !/rate limit/i.test(text)) {
          let message = `GitHub refused the request (${res.status})`;
          try {
            const parsed: unknown = JSON.parse(text);
            if (parsed && typeof parsed === 'object' && 'message' in parsed && typeof parsed.message === 'string') {
              message = parsed.message;
            }
          } catch {
            // Not JSON; keep the status line.
          }
          throw new GitHubError(message, 'forbidden');
        }
        // Secondary rate limit: GitHub asks clients to back off and try again.
        if (attempt < 4) {
          await sleep((retryAfter > 0 ? retryAfter : 10 * 2 ** attempt) * 1000, this.signal);
          continue;
        }
        throw new GitHubError('GitHub is limiting requests from this token. Try again in a few minutes.', 'rate');
      }
      if (res.status >= 500) {
        if (attempt < 2) {
          await sleep(1500 * 2 ** attempt, this.signal);
          continue;
        }
        throw new GitHubError(`GitHub returned ${res.status} for a large query.`, 'server');
      }
      if (res.status === 404) throw new GitHubError('Not found', 'notfound');
      if (!res.ok) throw new GitHubError(`GitHub returned ${res.status} ${res.statusText}`, 'graphql');
      return res;
    }
  }

  /** Tracks the GraphQL allowance only; REST calls draw from a separate one. */
  private readLimits(headers: Headers) {
    const resource = headers.get('x-ratelimit-resource');
    if (resource && resource !== 'graphql') return;
    const remaining = headers.get('x-ratelimit-remaining');
    const reset = headers.get('x-ratelimit-reset');
    if (remaining !== null) {
      const n = Number(remaining);
      // A new hourly window starts a new tally.
      if (this.firstRemaining === null || (this.remaining !== null && n > this.remaining)) {
        this.firstRemaining = n;
      }
      this.remaining = n;
    }
    if (reset) this.resetAt = new Date(Number(reset) * 1000).toISOString();
  }
}

export interface Connection<N> {
  totalCount?: number;
  pageInfo: { hasNextPage: boolean; endCursor: string | null };
  nodes?: N[];
  edges?: N[];
}

export interface PageOptions<N, D> {
  query: string;
  variables: Record<string, unknown>;
  pick: (data: D) => Connection<N> | null | undefined;
  maxItems: number;
  onPage?: (fetched: number, total: number | null) => void;
}

/**
 * Walks a connection with `$first`/`$after`. A page that times out on GitHub's side is
 * retried at half the size, since big nested pages are the usual cause.
 */
export async function paginate<N, D>(
  client: Client,
  opts: PageOptions<N, D>,
): Promise<{ items: N[]; total: number | null; truncated: boolean }> {
  const items: N[] = [];
  let after: string | null = null;
  let first = 100;
  let total: number | null = null;
  for (;;) {
    let conn: Connection<N> | null | undefined;
    try {
      const res: QueryResult<D> = await client.query<D>(opts.query, { ...opts.variables, first, after });
      conn = opts.pick(res.data);
      // A refused field nulls its parent; say why instead of returning an empty list.
      if (!conn && res.errors.length) throw new GitHubError(describe(res.errors), 'graphql');
    } catch (err) {
      if (err instanceof GitHubError && err.kind === 'server' && first > 10) {
        first = Math.max(10, Math.floor(first / 2));
        continue;
      }
      throw err;
    }
    if (!conn) break;
    total = conn.totalCount ?? total;
    items.push(...(conn.nodes ?? conn.edges ?? []));
    opts.onPage?.(items.length, total);
    if (!conn.pageInfo.hasNextPage) return { items, total, truncated: false };
    if (items.length >= opts.maxItems) return { items, total, truncated: true };
    after = conn.pageInfo.endCursor;
  }
  return { items, total, truncated: false };
}
