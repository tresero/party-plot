#!/bin/bash
# Test, build and publish the admin (Shadcn Admin Kit on ra-core) in a throwaway Node container. Nothing is published
# unless the tests, the type check and the build pass. Caddy serves the published folder at
# https://studio.mayulienterprises.com/ (deploy/caddy/partyplot.caddy).
#   admin/build.sh [install]     install: npm install instead of npm ci (after changing package.json)
set -euo pipefail
cd "$(dirname "$0")"
publish=/var/www/partyplot/site
install_cmd="npm ci --no-audit --no-fund"
[[ ${1:-} == install ]] && install_cmd="npm install --no-audit --no-fund"
# The whole repo is mounted: the tests read the worker's model fixtures.
docker run --rm --network host -v "$PWD/..":/repo -w /repo/admin -e NPM_CONFIG_UPDATE_NOTIFIER=false node:24-alpine \
  sh -c "$install_cmd && npm test && npm run build && { npm audit --omit=dev || echo 'npm audit: reported only, not blocking'; }"
# Files first, index.html last (--delay-updates). Earlier builds' files stay a week, so a tab opened before this
# build can still load the code it asks for later.
mkdir -p "$publish"
rsync -a --delay-updates dist/ "$publish/"
find "$publish/assets" -type f -mtime +7 -delete
echo "Published to $publish"
