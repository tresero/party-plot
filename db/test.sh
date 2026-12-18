#!/bin/bash
# Rebuild the scratch database partyplot_test from the migrations and run every pgTAP test in db/tests.
# Never touches the real database partyplot. On the server, as root: db/test.sh. Locally: dev/test.sh.
set -euo pipefail
cd "$(dirname "$0")"
DB=partyplot_test
as_pg() { if [[ $(id -un) == postgres ]]; then "$@"; else sudo -u postgres "$@"; fi; }
as_pg psql -X -q -v ON_ERROR_STOP=1 \
  -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'partyplot_owner') THEN CREATE ROLE partyplot_owner NOLOGIN; END IF; END \$\$" \
  -c "DROP DATABASE IF EXISTS $DB WITH (FORCE)" -c "CREATE DATABASE $DB OWNER partyplot_owner"
as_pg env PGOPTIONS=--client-min-messages=warning ./migrate.sh "$DB" > /dev/null
cd tests
if [[ $# -eq 0 ]]; then set -- [0-9]*.sql; fi
as_pg pg_prove -d "$DB" "$@"
