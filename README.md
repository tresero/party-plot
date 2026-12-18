# Party Plot

A self-hosted studio for vertical microdramas. Import an episode's script, keep a library of the cast, locations and
props, generate every clip with up to three video models at once through OpenRouter, keep the best take, and see what
each model costs per kept take.

Not a service: run your own copy. Each workspace brings its own S3-compatible bucket and the server's owner pays
OpenRouter.

| Part | What |
| --- | --- |
| `db/` | Postgres schema, row security per workspace, presigned S3 links, the job queue; pgTAP tests |
| `admin/` | The studio: React, [Shadcn Admin Kit](https://marmelab.com/shadcn-admin-kit/), served by PostgREST |
| `worker/` | Node: sends queued takes and images to OpenRouter, saves results to the workspace's bucket |
| `services/` | `passkeyd`: passkey sign-in, issues the same tokens the database checks |
| `deploy/` | Caddy, systemd and config for one Linux server; see `deploy/README.md` |
| `dev/` | Local stack in Docker: Postgres, PostgREST and an S3 store |

## Running it locally

```bash
docker compose -f dev/docker-compose.yml up -d --build
dev/reset.sh                     # fresh database, a Dev workspace and a sign-in link
dev/test.sh                      # database tests
(cd worker && npm install && npm test)
(cd admin && npm install && npm test && npm run dev)     # http://localhost:5173
```

The worker spends money: it only runs when you start it (`cd worker && npm start`) with `OPENROUTER_API_KEY` set.
Its tests use a fake OpenRouter.

## Roles

- **Superadmin**: everything in their workspace, plus accounts, workspaces and the storage settings.
- **Editor**: makes series, imports scripts, generates and keeps takes. Cannot delete.
