# AGENTS.md

Notes for coding agents working in this repository.

## Setting up the relay for someone, on Cloudflare

Run these from the repository root, in this order. The full guide, with the reasons, is at
https://docs.burnsidesteps.com/self-host-cloudflare.

1. `pnpm install`
2. `pnpm --dir relay exec wrangler login`. The person approves this in their browser.
3. `pnpm --dir relay exec wrangler kv namespace create CONFIG`, then paste the id it prints into the
   `CONFIG` binding in `relay/wrangler.jsonc`. Do this before the first deploy.
4. `pnpm --dir relay exec wrangler secret put ADMIN_SETUP_TOKEN`, with a value from
   `openssl rand -hex 32`. Also before the first deploy: it is what lets the person, and only them,
   claim the admin panel.
5. If issues will go to GitHub: `pnpm --dir relay exec wrangler r2 bucket create burnside-shots`, and
   bind it as `SHOTS` in `relay/wrangler.jsonc`, so issues include the screenshot. Linear and GitLab
   store screenshots themselves and don't need this.
6. `pnpm run deploy`
7. Hand over to the person for the steps that need their own credentials: opening
   `https://<their worker>/admin`, claiming it with the setup token, connecting their tracker, and
   creating a project. Don't ask them to paste a tracker token or the setup token into the chat.
8. Add the script tag the admin panel shows to their site, before `</body>`.

## Working on the code

- `pnpm test` runs every package's tests. `pnpm -r typecheck` typechecks each package; there is no
  root typecheck script.
- `pnpm --dir widget test:browser` runs the widget's browser tests. They need
  `pnpm --dir widget exec playwright-core install chromium-headless-shell` once.
- `relay/wrangler.jsonc` is a template that declares no account id, routes, or KV id, and a test
  holds it to that. Keep your own ids out of contributions.
- Tracker tokens and other secrets stay on the relay. Nothing secret is sent to the browser, and
  nothing secret is committed.
