#!/bin/bash
# Rebuild the local dev database `partyplot` from db/migrations, with one workspace (Dev), a superadmin
# (dev@example.com), and storage in the local S3 store (bucket `partyplot`). Everything in it is lost.
# Start the containers first: docker compose -f dev/docker-compose.yml up -d --build
set -euo pipefail
cd "$(dirname "$0")"
pg() { docker exec -i -u postgres partyplot-dev-db-1 "$@"; }

pg psql -X -q -v ON_ERROR_STOP=1 \
  -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'partyplot_owner') THEN CREATE ROLE partyplot_owner NOLOGIN; END IF; END \$\$" \
  -c "DROP DATABASE IF EXISTS partyplot WITH (FORCE)" -c "CREATE DATABASE partyplot OWNER partyplot_owner"
pg env PGOPTIONS=--client-min-messages=warning /db/migrate.sh partyplot

# Local-only passwords: the containers and services on this machine use them.
pg psql -X -q -v ON_ERROR_STOP=1 -d partyplot <<'SQL'
ALTER ROLE partyplot_authenticator PASSWORD 'dev';
ALTER ROLE partyplot_passkey PASSWORD 'dev';
ALTER ROLE partyplot_worker PASSWORD 'dev';
UPDATE auth_private.settings SET value = 'http://localhost:5173' WHERE key = 'site_url';
INSERT INTO plot.workspace (name) VALUES ('Dev');
SELECT auth_private.set_user('dev@example.com', 'Dev', 'superadmin', 'Dev');
INSERT INTO plot.storage (workspace_id, endpoint, bucket, path_style, access_key_id, secret_access_key)
  SELECT id, 'http://localhost:9010', 'partyplot', true, 'devkey', 'devsecret123' FROM plot.workspace WHERE name = 'Dev';
SQL

s3() { curl -s -o /dev/null --aws-sigv4 "aws:amz:us-east-1:s3" --user devkey:devsecret123 "$@"; }
s3 -X PUT http://127.0.0.1:9010/partyplot || true
# The admin (localhost:5173) uploads straight to the bucket, as it does to a real one.
s3 -X PUT -H "Content-MD5: $(openssl md5 -binary dev-bucket-cors.xml | base64)" -H "Content-Type: application/xml" \
  --data-binary @dev-bucket-cors.xml "http://127.0.0.1:9010/partyplot?cors"
docker restart partyplot-dev-api-1 > /dev/null 2>&1 || true

echo "Sign-in link for dev@example.com (24 hours):"
pg psql -X -At -d partyplot -c \
  "SELECT auth_private.invite(id, 'reset') ->> 'url' FROM auth_private.users WHERE email = 'dev@example.com'"
