import { defineConfig } from 'vite';

// The built page talks to one origin only: api.github.com. The policy is added to the
// production HTML so the dev server's HMR socket keeps working.
const csp = [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self'",
  "img-src 'self' data: https://avatars.githubusercontent.com",
  "connect-src https://api.github.com",
  "manifest-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ');

// Served at samuelshuster.com/githubstats/ by default; BASE_PATH=/ hosts it at a root.
const base = process.env.BASE_PATH ?? '/githubstats/';

export default defineConfig({
  base,
  build: { target: 'es2022' },
  plugins: [
    {
      name: 'csp',
      apply: 'build',
      transformIndexHtml: (html) =>
        html.replace('<!--csp-->', `<meta http-equiv="Content-Security-Policy" content="${csp}">`),
    },
  ],
});
