# Party Plot — Microdrama Studio

The best of TopView's Drama Studio and Higgsfield's Cinema Studio, made for vertical
microdramas, running on OpenRouter. Script in → library → clips → takes → Resolve.

Any genre: nothing is romance-specific. The script format is the vertical-microdrama-script
reading copy (clips of 15–30s, cast list, dialogue in `{}`), whatever the story.

## Why

Current path is buying capped subscriptions (TopView Ultimate tiers) and farming free
generations across multiple accounts. The cap is the problem, not the tooling.

At ~600 generations/month:

| Route | Monthly cost |
|---|---|
| TopView, at ~$5/generation implied | ~$3,000 |
| OpenRouter, 600 × 25s on HappyWan 720p ($0.10/s) | ~$1,500 |
| OpenRouter, 600 × 25s on Muse Video 2 ($0.08/s) | ~$1,200 |

Clips are now 15–45s single-pass instead of 8–10s stitched shots, so one generation does
the work of 2–4 old ones. Plus OpenRouter's 5.5% credit-purchase fee. No cap, one key.

## What it borrows

| From | Idea |
|---|---|
| TopView Drama Studio | Series → episodes → clips; characters/locations/props as reusable entities; versions per clip |
| Higgsfield Cinema Studio | Library elements attached to shots by name; text-to-image to build the library; storyboard before video (later) |
| Neither | Real per-take cost, same clip through 2–3 models side by side, cost per *kept* take by model, re-import a revised script without losing takes |

## Built

- **Series** with an aspect ratio (default 9:16).
- **Script import** — paste reading copy. Header → episode number/title; `CAST` → character
  elements; sluglines → location elements; each `CLIP n — TITLE — … (about 25 s)` → a clip
  named by its beat title with that target length. Characters/locations are attached to the
  clips they appear in. Re-importing the same episode updates clips in place and keeps takes.
- **Library** per series — characters, locations, props. Each has a description, reference
  images (uploaded, dropped or pasted onto a look's gallery — files, or a picture dragged from another tab such as
  Topview when that site allows it; or made in the image panel), a primary image, and for characters an optional voice
  sample. Each image has a name the image panel uses ("Jo front"); a new one's name is ready to type. Dragging a
  library image to another look moves it; to another element, adds it there too. **Looks** (Suit,
  Wet from the rain, Night) group an element's images; the rest are general. Each element is a
  main, supporting or extra part: main and supporting ones show in full, extras fold to one line. A search
  covers names, descriptions, looks and image names.
- **Image panel** beside the library: drag or paste images into its tray (or "Use as reference"), from this series or
  another one of the workspace (a spinoff's cast), or from outside (a file, another tab: saved to the "Save to"
  element's library first, since references are library images), write the prompt, pick model, shape, count and where the results
  go (element and look). References go in order and are named in the prompt ("References — image 1: Jo front");
  the job records what it sent, and "Reuse" on a generated image loads it again.
- **Clips** — from the script, or one more on the episode page ("Add another clip": its script block, read the same
  way, after the last clip; `api.add_clip`); editable title and prompt, element chips to attach/detach (and the look each one is
  in: that look's images and the general ones go to the model), generate with 1–3 models at once. Optional: start from the previous clip's last frame (ffmpeg) for clean cuts.
- **Takes** — v1, v2, … per clip; keep/reject; "Again" re-runs the same request as a new version.
- **Per-model requests** (`worker/src/compile.ts`): target length snapped to what each model allows;
  `generate_audio` only where the model lists it; reference-image budget per model (HappyWan
  50, others 4 until proven); voice links only to models that take audio; first frame only
  where supported; a reference legend appended to the prompt.
- **Costs**: every model picker shows each model's price (per second of video at its default resolution, per image),
  Free, and "Trains on your data". Generate shows the estimate; each take and image then shows what OpenRouter
  charged next to it. Prices come from OpenRouter's lists; a model priced by tokens is estimated from what the
  workspace has already paid for it (`api.model_cost`). When an answer carries no cost, the worker looks it up by
  generation id (`GET /api/v1/generation`). A series shows its spending, split into takes and library images.
- **Training**: every request asks first for hosts that don't train on what they're sent (`data_collection: deny`);
  a model with none is marked "Trains on your data" and sent again allowing them. Nothing is refused.
- **Files** go to each workspace's own S3-compatible bucket, named by their SHA-256, and are
  read through presigned links. Names are in the app: a take downloads as `E03-C02-v4-alibaba-happywan.mp4` for
  Resolve, a library image under the name it is given (`Jon-3-4-body.png`). When nothing refers to a file any more
  (its series, image or take was deleted), the worker deletes it from the bucket.
- **Workspaces and people**: invite-only, passkey sign-in. A person can be in several workspaces with a role in
  each; roles are made per workspace from a fixed list of permissions (edit, generate, delete, members, settings),
  and each member can have a monthly spending limit. Each workspace brings its own OpenRouter key and bucket.
  Platform admins start workspaces and manage accounts but never see inside a workspace they aren't in.
  See README.md and `db/migrations/002-workspaces.sql`, `006-people.sql`.

## Data model

`series → episodes → clips → takes`, plus `elements → element_images`, `clip_elements` and
`image_jobs`, all kept per workspace by row security. See `db/migrations/`. `take` is also the queue (`FOR UPDATE SKIP LOCKED`). A take records exactly
what was sent (prompt, params, inputs), its estimate, and what came back (job id, generation id, cost, file). Takes
and image jobs keep when they were queued and when they finished (`finished_at`, stamped by the database); the api
views give how long that was (`render_seconds`), shown as "took 2m 14s" on each take and library image (issue #5).

Persistence exists because generation is async and takes minutes: losing a `job_id` to a
restart means paying for a clip you can't retrieve. A take interrupted mid-submit is marked
failed, never resubmitted blindly.

## OpenRouter

```
GET  /api/v1/videos/models          video models + capabilities (public)
POST /api/v1/videos                 submit; 202 + job id
GET  /api/v1/videos/{id}            poll
GET  unsigned_urls[0]               download (authenticated)
GET  /api/v1/images/models          image models (public)
GET  /api/v1/images/models/{id}/endpoints   each image model's prices (public)
POST /api/v1/images                 text/image → image, synchronous; X-Generation-Id header
GET  /api/v1/generation?id=…        what a generation cost, when its answer didn't say
```

- Every reference (image, audio, first frame) is sent as a presigned link to the workspace's
  bucket. Audio and video must be `https://` URLs; images could be base64 data URLs, but
  OpenRouter refuses a request body over 32 MB (413), which a handful of photos passes.
- If both `frame_images` and `input_references` are sent, some models treat it as
  image-to-video and may ignore the references. Watch this with "start from previous clip".

### Models that matter (Dec 2026)

| Model | Length | Rate | Notes |
|---|---|---|---|
| `alibaba/happywan` | 2–45s | $0.10/s 720p | Up to 50 images + 10 video + 10 audio refs; first+last frame; edit/extend. Default |
| `meta/muse-video-2` | 4–30s | $0.08/s 720p | Always has audio (rejects the flag); image + video refs; no frames, no seed |
| `bytedance/seedance-2.5` | up to 30s | per token | Frames, refs, edit/extend |
| `alibaba/happywan-prime` | 2–45s | $0.14/s 720p | Faster HappyWan; 4K |
| `minimax/hailuo-3` | 5–15s | $0.13/s + $0.04/ref | |
| `google/veo-3.1-lite` | 4–8s | $0.05/s 720p | Too short for whole clips |

Kling is not on OpenRouter.

## Stack

Postgres 19 holds the rules (row security, presigning, the queue) and PostgREST serves it. The
studio is React with Shadcn Admin Kit (ra-core). passkeyd (Go) signs people in. The worker is
TypeScript run directly by Node, with `pg` and no framework. Self-hosted: one Linux server
behind Caddy and Cloudflare (see `deploy/`), files in each workspace's own bucket.

## Conventions

- DRY: one concept, one place
- Files over ~200 lines are probably wrong
- No speculative abstraction — no layer with a single implementation
- Model differences stay visible; routing between them is the point

## Success

Cost per *kept* take, by model. Quality judged by eye.

## Next

- First live run: confirm reference handling per model, raise image budgets that hold up
- Storyboard frame per clip (image) before paying for video
- Series-level visual style appended to library image prompts
- Extend a take (`task: extend` / `previous_job_id`) instead of regenerating
- Export an episode's kept takes in order for Resolve

## Later — spin-offs (notes, not plans)

- **Music videos** — a track instead of a script; clips cut to sections/beats; the audio
  reference is the song. Same library/clips/takes core.
- **Facebook/Meta ads** — product as a library element, variants instead of episodes,
  1:1 / 4:5 / 9:16 outputs, hook variants side by side.

## Out (for now)

| Not building | Why |
|---|---|
| Script writing | The vertical-microdrama-script skill does it |
| Assembly, editing, subtitles | DaVinci Resolve |
| Music | Suno, by hand (and the dramas are dialogue + foley only) |
| Quality scoring | Human judgement |
| Billing, a hosted service | Self-hosted: each install pays its own OpenRouter bill |
