# Party Plot FAQ

## Words

How a show is built, biggest to smallest: **workspace → series → episode → clip → take**.

| Word | What it is |
| --- | --- |
| **Workspace** | A studio: its people, series, OpenRouter key and S3 bucket. Nothing is shared between workspaces. |
| **Series** | One show, with its aspect ratio (9:16 for phones) and its library. A spinoff is its own series. |
| **Episode** | One episode of a series, made by importing its script. Shown as E01, E02… |
| **Script** | The episode's reading copy in the vertical-microdrama-script format: a cast list, then clips with dialogue in `{}`. |
| **Clip** | One beat of an episode, 15–45 seconds, made in one generation. Named from the script (`CLIP 2 — BRADY CALLS IT`), with its prompt, target length and who and where is in it. |
| **Take** | One attempt at a clip by one model: v1, v2, v3… You keep the best one. |
| **Kept** | The take you chose for a clip (thumbs up). "3 of 8 kept" means 3 clips have one. |
| **Library** | A series' characters, locations and props, with their pictures, so every clip looks the same. |
| **Element** | One entry in the library: a character, location or prop. |
| **Part** | How big an element's role is: main, supporting or extra. Extras fold to one line. |
| **Look** | One appearance of an element, like Suit, Wet from the rain or Night. It groups that element's images; the rest are General. |
| **Image** | A picture in the library, with a name ("Jo front") that prompts use. |
| **Primary image** | The image (starred) used first for an element. |
| **Reference** | An image or voice sent with a request, so the model copies a face, outfit or place. |
| **Image panel** | The panel beside the library where you make new images from a prompt and references. |
| **Save to** | In the image panel, the element and look the new images go to. |
| **Voice sample** | An optional recording of a character's voice, sent to the models that take audio. |
| **Model** | The AI that makes a take or image, such as HappyWan or Nano Banana 3, reached through OpenRouter. |
| **Estimate** | What a take or image should cost (≈ $1.00), worked out before you generate. |
| **Cost** | What OpenRouter actually charged, shown next to the estimate. |
| **Took** | How long a render took, from Generate to done ("took 2m 14s"). |
| **Free** | A model that costs nothing right now. |
| **Trains on your data** | A model whose every host may keep and train on what it is sent. Party Plot asks for hosts that don't first. |
| **Continues** | A take that starts from the previous clip's last frame, for a clean cut. |
| **Role** | A set of permissions in a workspace: Owner (everything), Editor (edit and generate), Viewer (look only), or your own. |
| **Monthly limit** | The most a person may spend on generating in a month. |

## Takes and episodes

**How do I make a new take of a clip?**
On the episode page, pick one to three models in the bar at the top, then **Generate take** on the clip. On any
take, **Again** makes another take with that take's model and settings.

**How do I add a clip?**
On the episode page, **Add another clip** (top right): paste the clip's script, with or without its `CLIP` line. It
shows the title, length, who's in it and where, then adds it after the last clip. A location new to the library is
added to it.

**What are the yellow warnings when I add a clip or import a script?**
- **Not in the library:** someone in the clip isn't a library character. Add them to the library with the clip, or
  add the clip without them. Someone is in a clip when their name is written in capitals, the way the script
  introduces them (`JO (12, small…)`) or has them speak (`JO (quick): "Up."`); a name only mentioned ("Mum would
  hate it") doesn't count. Names must match exactly: "Jo" isn't "Jo Ward".
- **No location:** the clip has no place line (`INT.`/`EXT.`). Add one to the script, or pick the place on the clip
  afterwards.

**How do I make a new episode?**
Import its script: on the series page, or from any episode with **New episode** (top right). It goes to the new
episode when it's done.

**I revised a script. Will I lose my takes?**
No. Import it again with the same episode number: the clips are updated in place and their takes stay.

**Why does a take have no time or cost yet?**
It's still being made. The time and the charge appear when it's done; until then it shows the estimate.

## Library and images

**How do I add pictures of a character?**
Drop or paste them onto a look's gallery (files, or a picture dragged from another tab), or use the upload tile.
Name each one: the image panel puts the names in the prompt.

**How do I make a new image of a character?**
**Make an image** on the character, or drag images into the image panel's tray. Write the prompt, pick the model and
where the results go (**Save to**), then Generate.

**Can I use a picture from another series?**
Yes: the image panel takes references from any series in the workspace, so a spinoff can use its parent's cast.

## Money and files

**Who pays?**
Each workspace, with its own OpenRouter key (Settings). Party Plot never generates anything unless someone presses
Generate.

**Where are the videos and images?**
In the workspace's own S3 bucket (Settings). A take downloads as `E03-C02-v4-alibaba-happywan.mp4`, ready for
Resolve. When a series, image or take is deleted, its files are removed from the bucket.
