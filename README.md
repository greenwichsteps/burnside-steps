# Burnside Steps

**Website feedback, built for AI agents.**

People leave feedback right on your site. Your agents pick it up as an issue in the project
management tool they're already on: **Linear, GitHub, or GitLab**, with the screenshot and console
context attached.

A drop-in `<script>` puts a floating feedback button on any site. Someone clicks it, annotates a
screenshot, and submits.

Run it yourself for free, or let us host it.

- The destination API token stays on your relay. It never ships to the browser.
- The widget lives in a Shadow DOM, so it cannot restyle or break the host page.
- Self-hosting has no per-seat pricing, no account, and no phone-home.

## Three ways to run it

| | What it is | Where to start |
|---|---|---|
| **Self-host on Cloudflare** | The relay as a Worker on your own account. The free plan is enough. | [Get started](https://docs.burnsidesteps.com/self-host-cloudflare) |
| **Self-host on Node** | A single Node process behind your own TLS proxy, in Docker or from a clone. | [Get started](https://docs.burnsidesteps.com/self-host-node) |
| **Hosted** | We run the relay. Nothing to deploy or keep patched. | [Get started](https://docs.burnsidesteps.com/quickstart-hosted) |

## How it works

```
[ Widget (browser) ] --multipart/form-data--> [ Relay ] --API + screenshot upload--> [ Linear | GitHub | GitLab ]
  script tag on your site                      holds the token,                       your own workspace,
                                               validates the origin                   repo, or project
```

The built `widget.js` is served as a static asset by the relay itself, so one origin hosts both
the script and the API.

## Repository layout

A [pnpm](https://pnpm.io) workspace with three packages.

```
widget/    the browser script: screenshot capture, annotation, console buffer
relay/     the relay itself, as a Cloudflare Worker or a Node process
admin/     the operator panel, shared by the self-host relay and the hosted dashboard
```

`docs/` holds the documentation site, published at docs.burnsidesteps.com.

## Quick start

**Prerequisites:** Node 24 (or 26 and later), pnpm >= 9. `wrangler` is not installed globally: it
runs from `relay/`'s devDependencies, and it refuses to start below Node 22.

The built relay server needs only Node 20 or later (`relay/package.json`). That is the version
that matters if you run a server someone else built.

```bash
pnpm install    # install workspace deps
pnpm test       # run every package's tests
pnpm --dir widget exec playwright-core install chromium-headless-shell   # once, for the next line
pnpm --dir widget test:browser   # the widget's network test, in headless Chromium
pnpm build      # build the widget and the admin panel
pnpm dev        # build, then wrangler dev with the demo page, on http://localhost:8787
pnpm dev:review # pnpm dev, with the widget on the admin panel itself, to check its wording in place
pnpm run deploy # build, then wrangler deploy, to your own Cloudflare account
```

`pnpm dev` reads its variables from `relay/.dev.vars` rather than the environment. Copy
`relay/.dev.vars.example` to `relay/.dev.vars` and fill it in; `wrangler secret put` is for a
deployed Worker and does nothing for local dev.

Sign in to the local admin panel at `http://localhost:8787/admin` in Chrome or Firefox. Its
session cookie is a `__Host-` cookie, which a browser keeps only from an origin it treats as
secure, and Safari doesn't treat `http://localhost` as one.

`pnpm run deploy` targets whichever Cloudflare account `wrangler login` is authenticated as.

Getting from "code runs" to "feedback lands in your tracker" needs a few credential steps only you
can do. They are in the [Cloudflare guide](https://docs.burnsidesteps.com/self-host-cloudflare).

## Installing the widget on a site

Add one tag before `</body>`:

```html
<script src="https://<relay-host>/widget.js" type="module" data-project="<project-id>"></script>
```

| Attribute | Required | Default | Purpose |
|---|---|---|---|
| `data-project` | yes | | The project id, created in your relay's admin panel. |
| `data-relay` | no | the script's own origin | Point the widget at a different relay origin. |
| `data-mode` | no | `on` | `on` shows the button always. `query` shows it only after visiting `?feedback=on`, which persists for the tab. `manual` triggers it programmatically. `key` shows it only to visitors holding an access key. [Full description](https://docs.burnsidesteps.com/widget-reference#visibility-modes). |
| `data-consent` | no | | Set to `deferred` to wait for `window.BurnsideSteps.start()` from your consent banner. [Details](https://docs.burnsidesteps.com/widget-reference#waiting-for-consent). |
| `data-mask` | no | | A CSS selector list whose matches are left out of the screenshot. |
| `data-console` | no | on | Set to `off` to stop capturing the console buffer. |
| `data-dry-run` | no | off | Render and capture, but file nothing. For demos and previews. |

Projects, their allowed origins, and their destination are configured in the relay's admin panel
at `/admin`, which stores them in KV (on Node, in `config.json`). There is no redeploy step for
adding a site.

> The tag above loads `widget.js`, which always serves the current widget, so it carries no
> Subresource Integrity hash: one would break every installed site on each widget deploy. To pin a
> version with an `integrity` hash instead, see
> [Versions and pinning](https://docs.burnsidesteps.com/widget-reference#versions-and-pinning).

## Licensing and pricing

Self-hosting is free, with every feature: no project cap, per-project theming, screenshots kept as
long as you choose, and a "Powered by Burnside Steps" badge you can switch off per project. Hosted
Pro is the paid plan. Current prices are on [the website](https://burnsidesteps.com/#pricing), and the plans are compared side by side in [the docs](https://docs.burnsidesteps.com/plans).

If Burnside Steps is useful to you, you can chip in to the [Coffee Fund](https://buy.stripe.com/4gMcN45651zXdLV3Me4Rq0f). It is optional and changes nothing about what you get.

The core is licensed AGPL-3.0-or-later. The full text is in [`LICENSE`](LICENSE) at the root of
this repository. Copyright (C) 2026 Greenwich Steps LLC.

## Status

Version 1.0. Bug reports and questions are welcome in this repository's issues. Pull requests
aren't open yet; if you'd like to change something, open an issue first.

**Security:** please don't report vulnerabilities in public issues. Use **Report a vulnerability** on
this repository's Security tab, which reaches us privately.
