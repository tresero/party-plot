# Deploying Party Plot

How it runs on one Linux server next to other apps (Postgres 19, PostgREST 14, Caddy, Node 24, Go for passkeyd).
Every role is `partyplot_*`; nothing here touches another app's roles, databases or Caddy sites.

| Piece | Where | Port |
| --- | --- | --- |
| Admin (static files) | `/var/www/partyplot/site`, built by `admin/build.sh` | Caddy |
| PostgREST | `postgrest-partyplot.service`, `/etc/postgrest/partyplot.conf` | 127.0.0.1:3020 |
| passkeyd | `partyplot-passkey.service`, `/usr/local/bin/partyplot-passkeyd` | 127.0.0.1:3021 |
| Worker | `partyplot-worker.service`, `/var/www/partyplot/worker` | none |

Files never touch the server: each workspace sets its own S3-compatible bucket on the Storage screen.

## Secrets (never in git)

| File | Holds | Owner |
| --- | --- | --- |
| `/etc/partyplot/jwt.key` | HS256 key that signs and checks tokens (no trailing newline) | `640 root:postgres` |
| `/etc/partyplot/passkey.env` | passkeyd settings (from `config/passkey.env`, no secrets) | `640 root:partyplot_passkey` |
| `/etc/partyplot/worker.env` | the OpenRouter key and the database address | `640 root:partyplot_worker` |
| `/etc/postgrest/partyplot.conf` | PostgREST settings with `partyplot_authenticator`'s password | `600 postgrest` |

## First install

```bash
# System users for peer sign-in to Postgres, and ffmpeg for the worker's last frames.
useradd --system --no-create-home --shell /usr/sbin/nologin partyplot_passkey
useradd --system --no-create-home --shell /usr/sbin/nologin partyplot_worker
apt install ffmpeg

# Key and settings.
mkdir -p /etc/partyplot && openssl rand -base64 48 | tr -d '\n' > /etc/partyplot/jwt.key
chown root:postgres /etc/partyplot/jwt.key && chmod 640 /etc/partyplot/jwt.key
cp deploy/config/passkey.env /etc/partyplot/ && chown root:partyplot_passkey /etc/partyplot/passkey.env && chmod 640 /etc/partyplot/passkey.env
cp deploy/config/worker.env.example /etc/partyplot/worker.env   # then put the OpenRouter key in it
chown root:partyplot_worker /etc/partyplot/worker.env && chmod 640 /etc/partyplot/worker.env

# Database.
sudo -u postgres psql -c "CREATE ROLE partyplot_owner NOLOGIN" -c "CREATE DATABASE partyplot OWNER partyplot_owner"
db/test.sh                                   # the tests, on a scratch database
sudo -u postgres db/migrate.sh partyplot
sudo -u postgres psql -d partyplot -c "ALTER ROLE partyplot_authenticator PASSWORD '<new password>'"
cp deploy/config/postgrest-partyplot.conf.example /etc/postgrest/partyplot.conf   # put that password in it
chown postgrest:postgrest /etc/postgrest/partyplot.conf && chmod 600 /etc/postgrest/partyplot.conf

# Services.
services/build.sh                            # tests, builds and installs partyplot-passkeyd
(cd worker && npm ci --omit=dev)
cp deploy/systemd/*.service /etc/systemd/system/ && systemctl daemon-reload
systemctl enable --now postgrest-partyplot partyplot-passkey partyplot-worker
curl -s 127.0.0.1:3021/health                # {"status":"ok"}
admin/build.sh                               # tests, builds and publishes the admin
```

Caddy: `caddy/partyplot.caddy` is appended to `/etc/caddy/Caddyfile` (`caddy validate`, then `systemctl reload
caddy`). The Cloudflare DNS record `studio` must be **proxied**: the firewall lets only Cloudflare reach ports 80 and 443.

The first certificate cannot be had through the proxy. Once only:

1. Set the `studio` record to DNS only (grey).
2. Open port 80 for a few minutes, with an undo that runs even if you forget:
   ```bash
   RULE="INPUT -i eth0 -p tcp --dport 80 -m comment --comment first-cert -j ACCEPT"
   iptables -I $RULE && systemd-run --on-active=10min /bin/sh -c "iptables -D $RULE"
   systemctl reload caddy      # then wait for "certificate obtained successfully" in journalctl -u caddy
   iptables -D $RULE
   ```
3. Set the record back to proxied. Renewals then work through Cloudflare.

## The first workspace and account

```bash
sudo -u postgres psql -d partyplot -c "INSERT INTO plot.workspace (name) VALUES ('Studio')"
sudo -u postgres psql -d partyplot -c "SELECT auth_private.set_user('EMAIL', 'Your Name', 'superadmin', 'Studio')"
sudo -u postgres psql -d partyplot -Atc "SELECT auth_private.invite(id, 'psql') ->> 'url' FROM auth_private.users WHERE email = lower('EMAIL')"
```

Open the link (good once, for 24 hours) and create a passkey. Then, on the Storage screen, enter the workspace's
bucket and press Test upload. Later accounts are made on the Users screen.

## Updating

```bash
git pull
db/test.sh && sudo -u postgres db/migrate.sh partyplot
admin/build.sh
(cd worker && npm ci --omit=dev) && systemctl restart partyplot-worker
services/build.sh && systemctl restart partyplot-passkey     # only when services/ changed
```

The worker can be restarted at any time: a take it was in the middle of sending is marked failed, never sent twice.
