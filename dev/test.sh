#!/bin/bash
# Run db/test.sh in the local dev database container (docker compose -f dev/docker-compose.yml up -d first).
# Pass test file names (as in db/tests) to run only those.
set -euo pipefail
exec docker exec -u postgres partyplot-dev-db-1 /db/test.sh "$@"
