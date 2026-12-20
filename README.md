# github-stats

Your whole GitHub history, charted: pull requests, stars, reviews, comments and commits from the day you joined, with the numbers behind each chart.

**Open it: https://samuelshuster.com/githubstats/** · [see it with sample data](https://samuelshuster.com/githubstats/?sample)

It is a static page. Your browser talks to `api.github.com` directly; there is no server in between, nothing is logged, and the page's Content-Security-Policy only allows requests to GitHub's API.

## What it shows

Pick a range (all time, the last 12 months, or any single year) and a grouping (week, month, quarter, year). Every chart and number follows it.

| Section | Charts | Numbers |
|---|---|---|
| Overview | | Contributions, commits, PRs, reviews, issues, comments, stars earned and given, lines changed, active days, longest and current streak, busiest day, median time to merge, repositories, forks |
| Calendar | Contribution heatmap, contributions per year by kind | Streaks, active days, weekend share, average per day |
| Activity | Commits, PRs, reviews, issues and comments per period, stacked, with a running total | Exact values in a data table |
| Pull requests | Opened per period by outcome (merged, closed, open), time to merge, size, lines added and deleted | Merge rate, median merge time and size, files, commits, comments and reviews per PR, share to other people's repos, largest PR, fastest merge |
| Stars | Stars and forks earned per period with a running total, stars per top repository over time, stars you gave | Most-starred repositories, languages of what you starred |
| Conversation | Comments and reviews per period, issues by outcome | Reactions, approvals, change requests, issue close rate and time, where you comment and review |
| Rhythm | Hour × weekday punch card of commits, pull requests, issues, comments and reviews (your time zone), weekday and month-of-year totals | Peak hour, share after midnight, busiest weekday and month |
| Repositories | Languages by bytes, commits by repository, lines added and deleted by repository, repositories created | Sortable tables of lines per repository and of every repository you own |
| Year by year | | Every metric per year |

Hover any chart for exact values. Save the loaded data as a JSON snapshot and open it later without a token.

The address bar keeps the view, so a link opens the same way: `?user=octocat&range=2025&group=month` pre-fills the username and picks the range and grouping (`range` is `all`, `365` or a year; `group` is `week`, `month`, `quarter` or `year`). `?sample` opens the sample data.

## The token

GitHub's GraphQL API needs a token even for public data.

- **Everything, private and organization repositories included:** [make a classic token](https://github.com/settings/tokens/new?description=github-stats&scopes=repo,read:org) with the `repo` and `read:org` scopes (the link ticks them). Set a 7-day expiry and delete it afterwards: `repo` could also write, though the page only reads.
- **Why not fine-grained:** a fine-grained token covers a single account or organization, so it can't see your own private repositories and your organizations' at once. One with *Contents*, *Pull requests* and *Issues* read access still works for a single owner.
- **Public data only:** a classic token with no scopes.

GitHub's contribution graph never describes private repositories, whatever the token: it reports their contributions as one bare count. For commits, the page works around that by reading the history of every private repository the token can open (your commits on the default branch, the graph's own rule). What it can't open, plus private pull requests, issues and reviews, stays as "Private" in the per-year chart.

The token stays in memory and is gone when you close the tab. Ticking *Keep the token in this tab* puts it in `sessionStorage`, which the browser clears when the tab closes.

You can also look at someone else's public activity by typing their username.

## Limits

GitHub's API decides what can be counted:

- Commit counts are GitHub's own, from the contribution graph (commits to a repository's default branch made with an email linked to the account). Private repositories, which the graph doesn't itemise, are counted from their history.
- Every figure has one source used everywhere it appears: pull requests, issues, reviews and new repositories are counted from their lists, and each year's "Contributions" is GitHub's calendar total, with whatever no list explains shown as "Private, no detail".
- Private contributions GitHub won't describe show up as totals only (see above).
- Lines changed per repository are the additions and deletions of your commits on its default branch, merge commits left out. Commits over 1,000 lines have their files read (one REST request per 300 files, from the separate REST allowance), and data (JSON, CSV, text, SVG and the like), lockfiles, build output, vendored code and any single file over 5,000 lines go under "Left out", and so does a whole commit with more than 20,000 lines left after that (an import or a generated dump). Smaller commits count whole.
- Since July 2026 GitHub shows who starred a repository only to its admins and collaborators, so star history comes from GitHub's weekly star counts (per day, not per person). Fine-grained tokens get it without extra permissions.
- Very large histories are capped so a load stays within the hourly API allowance: the newest 5,000 PRs and issues, 10,000 comments, the first 500 forks per repository. The page says when a cap was hit.
- Followers over time is not available: GitHub does not record when someone followed you.

A typical account loads in 10 to 60 seconds and uses a few hundred of the 5,000 hourly rate-limit points.

Commit times, private commits and lines changed per repository need one more pass: reading each repository's history, one request per 100 of your commits there. The dashboard appears first. A read that needs less than 20% of what the token has left this hour just runs in the background; a larger one shows its estimate (requests, time, share of what the token has left this hour) and lets you read it in the background or skip it. A run stopped by you or by the hourly limit keeps what it read and can resume.

## Run it locally

```sh
npm install
npm run dev      # http://localhost:5173/githubstats/
npm test         # unit tests for the date and statistics code
npm run build    # static files in dist/ (BASE_PATH=/ to host at a root)
```

## Deploying

The `Dockerfile` builds the page with Node and serves `dist/` with nginx. On samuelshuster.com it runs as a Coolify app routed at `/githubstats`, which rebuilds on every push to `main`. Any static host works too: `BASE_PATH=/ npm run build` and upload `dist/`.

## Licence

MIT
