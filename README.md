# Party Plot

A self-hosted studio for vertical microdramas. Import an episode's script, keep a library of the cast, locations and
props, generate every clip with up to three video models at once through OpenRouter, keep the best take, and see what
each model costs per kept take.

What the words mean (series, episode, clip, take, look…) and how to do common things: [FAQ.md](FAQ.md).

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

The worker spends money: it sends what people queue, paid with the key saved in that workspace's Settings (the dev
workspace has none). Its tests use a fake OpenRouter.

## People and roles

Nobody signs up: people are invited to a workspace and sign in with a passkey. One person can be in several
workspaces, with a role in each. A role is a set of permissions, and each workspace makes its own roles:

| Permission | Allows |
| --- | --- |
| (none) | seeing the workspace's series, library, takes and people |
| edit | series, scripts, clips and the library; keeping and rejecting takes; removing a clip with no takes yet |
| generate | sending takes and library images to OpenRouter, within the person's monthly limit |
| delete | deleting anything in the workspace |
| members | inviting people, their roles and monthly limits, and the roles themselves |
| settings | the workspace's name, its OpenRouter key and its bucket |

A new workspace starts with Owner (everything), Editor (edit, generate) and Viewer (nothing). Each workspace pays
with its own OpenRouter key and keeps its files in its own bucket. A platform admin runs the server: starts
workspaces for other people, and turns off or deletes accounts and workspaces, without seeing inside them.
