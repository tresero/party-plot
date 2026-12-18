# Working on Party Plot

- Never run a paid generation (video or image) on OpenRouter unless the user asks for that one. Tests use the fake
  OpenRouter in `worker/tests`.
- The server also hosts other apps: every role is `partyplot_*`. Never change another app's roles, databases or Caddy
  sites.
- Secrets live in `/etc/partyplot/` and `/etc/postgrest/partyplot.conf`, and locally in `.env` and `dev/jwt.key`.
  Never print them, a token or a database password, and never commit them.
- Every table is kept per workspace by `plot.keep_workspace_apart`; the admin talks only to `api` views and functions.
  Add a migration (never edit an applied one) and a pgTAP test with it; run `dev/test.sh`.
