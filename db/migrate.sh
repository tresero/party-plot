#!/bin/bash
# Apply the migrations in db/migrations that aren't in public.schema_migrations yet, in name order, then tell
# PostgREST to reload its schema.
#   Production:  sudo -u postgres db/migrate.sh partyplot
#   Local:       dev/reset.sh (rebuilds the dev database), dev/test.sh
set -euo pipefail
cd "$(dirname "$0")/migrations"
db=$1; shift
psql_() { psql -X -v ON_ERROR_STOP=1 -q -d "$db" "$@"; }
applied=$(psql_ "$@" -Atc "SELECT filename FROM public.schema_migrations" 2>/dev/null || true)
for f in [0-9]*.sql; do
  if grep -qxF "$f" <<<"$applied"; then continue; fi
  echo "applying $f"
  psql_ "$@" -f "$f"
  psql_ "$@" -c "INSERT INTO public.schema_migrations (filename) VALUES ('$f')"
done
psql_ "$@" -c "NOTIFY pgrst, 'reload schema'"
