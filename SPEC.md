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
  images (uploaded, or generated from text via OpenRouter's image API, optionally matching
  existing images), a primary image, and for characters an optional voice-sample link.
- **Clips** — editable title and prompt, element chips to attach/detach, generate with 1–3
  models at once. Optional: start from the previous clip's last frame (ffmpeg) for clean cuts.
- **Takes** — v1, v2, … per clip; keep/reject; "Again" re-runs the same request as a new version.
- **Per-model requests** (`src/compile.ts`): target length snapped to what each model allows;
  `generate_audio` only where the model lists it; reference-image budget per model (HappyWan
  50, others 4 until proven); voice links only to models that take audio; first frame only
  where supported; a reference legend appended to the prompt.
- **Files laid out for Resolve**: `data/media/<series>/E03/E03-C02-v4-alibaba-happywan.mp4`.

## Data model

`series → episodes → clips → takes`, plus `elements → element_images` and `clip_elements`.
See `schema.sql`. `takes` is also the queue (`FOR UPDATE SKIP LOCKED`). A take records exactly
what was sent (prompt, params, inputs) and what came back (job id, cost, file).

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
POST /api/v1/images                 text/image → image, synchronous
```

- Reference images can be base64 data URLs. **Audio and video references must be public
  `https://` URLs** — hence voice samples are links, not uploads.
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

TypeScript run directly by Node 24 (no build), `pg`, Postgres 17 in Docker, vanilla JS UI.
No ORM, no queue library, no framework. Local only, bound to 127.0.0.1.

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
- Local voice files: needs somewhere public to host them (e.g. R2 signed URLs)
- Export an episode's kept takes in order for Resolve

## Later — spin-offs (notes, not plans)

- **Music videos** — a track instead of a script; clips cut to sections/beats; the audio
  reference is the song. Same library/clips/takes core.
- **Facebook/Meta ads** — product as a library element, variants instead of episodes,
  1:1 / 4:5 / 9:16 outputs, hook variants side by side.
- **Subscription product** — needs everything currently out of scope: accounts and auth,
  hosting, billing (e.g. Stripe), per-user spend limits (OpenRouter Management API keys per
  customer, or resell credits with a margin), terms for generated content, and storage.
  Worth deciding before the data model hardens: series would need an owner.

## Out (for now)

| Not building | Why |
|---|---|
| Script writing | The vertical-microdrama-script skill does it |
| Assembly, editing, subtitles | DaVinci Resolve |
| Music | Suno, by hand (and the dramas are dialogue + foley only) |
| Quality scoring | Human judgement |
| Multi-user, auth, billing | Single user until the subscription question is decided |
