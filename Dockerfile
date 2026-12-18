# syntax=docker/dockerfile:1@sha256:ecfaec9ed6d810b56388c508f4121597bfbba70d41a6dfeee4d8cad5f295fc32
# The line above must stay FIRST. A parser directive is only honored before any comment, blank
# line or instruction; once one of those has been read, BuildKit stops looking and silently uses
# its built-in frontend instead. So this explanation goes underneath it, not above.
#
# The frontend and the base image, which both stages use, are pinned by digest. The frontend is
# fetched and EXECUTED inside the release build, so a moving tag there is arbitrary code running
# with the build's access; node:22-slim is what the published image is made of. Dependabot's
# docker ecosystem (.github/dependabot.yml) raises a weekly PR to move these forward, so a digest
# is a reviewable step rather than a freeze.
#
# Node 22 is enough here: the image builds and runs the relay, whose floor is relay/package.json's
# `>=20`. The root package.json's `engines` (`^24 || >=26`) is for the development toolchain
# (Vitest, wrangler), which nothing here runs: `pnpm install` below warns about it and continues.
FROM node:22-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@11.2.2 --activate
COPY . .
RUN pnpm install --frozen-lockfile
# Build the widget + admin bundles, copy the static/design assets into
# relay/public (copy-assets mirrors the Cloudflare deploy pipeline), then bundle
# the Node server. relay/public is git-ignored, so copy-assets must run here.
RUN pnpm --dir widget build \
 && pnpm --dir admin build \
 && node relay/scripts/copy-assets.mjs \
 && pnpm --dir relay build:node

FROM node:22-slim@sha256:bb1bfa8eeb0ecbb463fc52f1b689d147b73f53cc57ab6cf0d22eb27504e27070 AS run
WORKDIR /app
RUN useradd -r -u 10001 relay && mkdir /data && chown relay /data
COPY --from=build /app/relay/dist ./dist
COPY --from=build /app/relay/public ./public
COPY --from=build /app/LICENSE ./LICENSE
USER relay
ENV DATA_DIR=/data
EXPOSE 8787
VOLUME ["/data"]
CMD ["node", "dist/server.js"]
