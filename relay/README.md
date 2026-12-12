# @burnsidesteps/relay

The open relay behind [Burnside Steps](https://burnsidesteps.com): visual feedback from your site
into Linear, GitHub, or GitLab, with the destination token staying on your own server.

This package is the **Node self-host runtime**. It is a single process: project config in one JSON
file, screenshots on disk, in-memory rate limiting. Put a TLS reverse proxy in front of it.

```bash
npm i -g @burnsidesteps/relay

cat > .env <<'EOF'
DATA_DIR=./data
PUBLIC_BASE_URL=https://feedback.example.com
EOF
echo "ADMIN_SETUP_TOKEN=$(openssl rand -hex 32)" >> .env
# No openssl (Windows outside WSL)? This works anywhere Node does:
# node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"

set -a; . ./.env; set +a
burnside-relay
```

`ADMIN_SETUP_TOKEN` claims the admin panel and is not retired after first use, so keep it out of
your shell history and out of the process list: a file you source, not a prefix on the command.

Full instructions, including the Docker path and every environment variable, are at
**[docs.burnsidesteps.com/self-host-node](https://docs.burnsidesteps.com/self-host-node)**.
To run it on Cloudflare Workers instead, see
**[docs.burnsidesteps.com/self-host-cloudflare](https://docs.burnsidesteps.com/self-host-cloudflare)**.

## License

AGPL-3.0-or-later. Copyright (C) 2026 Greenwich Steps LLC. The source is in this package and at
[github.com/greenwichsteps/burnside-steps](https://github.com/greenwichsteps/burnside-steps).

Self-hosting is free with every feature. The widget shows a "Powered by Burnside Steps" badge by
default; untick the badge checkbox on a project's page in the admin panel to turn it off.
