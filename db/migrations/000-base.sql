-- Base: roles, schemas and the migrations ledger.
-- Created by hand before this file (deploy/README.md):
--   CREATE ROLE partyplot_owner NOLOGIN;  CREATE DATABASE partyplot OWNER partyplot_owner;
-- Roles belong to the whole Postgres server, which also runs other apps, so every role here starts with partyplot_.
-- Passwords for the login roles are set by the deploy step, not here.

BEGIN;

DO $$
DECLARE
  r text;
BEGIN
  FOREACH r IN ARRAY ARRAY['partyplot_owner', 'partyplot_anon', 'partyplot_editor', 'partyplot_superadmin',
                           'partyplot_key_reader'] LOOP
    IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = r) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN', r);
    END IF;
  END LOOP;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'partyplot_authenticator') THEN
    CREATE ROLE partyplot_authenticator LOGIN NOINHERIT;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'partyplot_passkey') THEN
    CREATE ROLE partyplot_passkey LOGIN;
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'partyplot_worker') THEN
    CREATE ROLE partyplot_worker LOGIN;
  END IF;
END $$;

-- The superadmin can do everything an editor can, plus delete and manage users, workspaces and storage.
GRANT partyplot_editor TO partyplot_superadmin;
GRANT partyplot_anon, partyplot_editor, partyplot_superadmin TO partyplot_authenticator;

DO $$
BEGIN
  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO partyplot_authenticator, partyplot_passkey, partyplot_worker',
                 current_database());
END $$;

CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE SCHEMA plot AUTHORIZATION partyplot_owner;
CREATE SCHEMA api AUTHORIZATION partyplot_owner;
CREATE SCHEMA auth_private AUTHORIZATION partyplot_owner;
COMMENT ON SCHEMA plot IS 'Tables, constraints and triggers. Not published.';
COMMENT ON SCHEMA api IS 'What PostgREST publishes: views over plot (security_invoker) and RPC functions.';
COMMENT ON SCHEMA auth_private IS 'Sign-in accounts, passkeys and settings. Never published.';

GRANT USAGE ON SCHEMA api TO partyplot_anon, partyplot_editor;
GRANT USAGE ON SCHEMA plot TO partyplot_editor, partyplot_worker;
GRANT USAGE ON SCHEMA auth_private TO partyplot_passkey;

-- Functions are executable by everyone by default; each one is granted on purpose instead.
ALTER DEFAULT PRIVILEGES FOR ROLE partyplot_owner REVOKE EXECUTE ON FUNCTIONS FROM PUBLIC;

-- Applied-migrations ledger, kept by db/migrate.sh.
CREATE TABLE IF NOT EXISTS public.schema_migrations (
  filename   text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);
REVOKE ALL ON public.schema_migrations FROM PUBLIC;

COMMIT;
