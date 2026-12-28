# Getting started

ournotes-player 0.3.x reads static releases published by [moenotes-assets](https://github.com/StarMoe-org/moenotes-assets) (`chart-site/` charts and models, and `pool/story-pool/` regional story pools), format 2/3 chart and model sites, and nnnotes 0.3.x products. Use Node.js 22+ for package
tools. Browser playback requires WebGL2, WebAudio and the audio/video codecs used by your data.

## Install

```sh
npm install ournotes-player@0.3.1
```

The npm package includes source modules, types, schemas, browser bundles and site tools. Use its directory,
`node_modules/ournotes-player`, as nnnotes' `--player` argument. The browser ZIP in a GitHub release is useful for
embedding bundles; a site build needs the complete package, including scripts, metadata and example pages.

## Serve moenotes-assets releases

A `moenotes-assets` deployment publishes a versioned release root (for example
`https://storage-next.bdon.moe/moenotes-assets/current/`) with `chart-site/` beside it, and story pools at
`.../pool/story-pool/`:

```text
chart-site/charts.json, charts/<id>.json       chart listings and format 2 chart manifests
chart-site/models.json, models/<id>.json       model listings and format 3 model manifests
chart-site/packs.json, packs/<sha>.pack        optional MNPK/1 packs (charts and models)
pool/story-pool/meta/pool-ready-<region>.json  pool index (`moenotes.story-index-lite/1`, region `tw` or `jp`)
pool/story-pool/meta/media-maps/<region>/<advId>.json  story media map (`moenotes.story-media-map/1` with `episodeFile`)
pool/story-pool/packs/<sha>.pack               MNPK/1 packs for pool media, models and motion packs
```

Load stories straight from the pool and models straight from the site:

```js
import { fetchStoryIndex, StoryPlayer } from "ournotes-player/story";
import { ModelPlayer } from "ournotes-player/live2d";

const pool = "https://storage-next.bdon.moe/moenotes-assets/pool/story-pool/";
const index = await fetchStoryIndex(pool, { region: "tw" });
await StoryPlayer.create(document.querySelector("#story"), { pool, region: "tw", advId: index.stories[0].advId });
await ModelPlayer.create(document.querySelector("#model"), { site: "https://example.org/chart-site/", modelId: "<modelId>" });
```

Pools are read by the player itself (media maps, packs, motion packs and streamed external videos); callers do not
assemble documents or download master tables. Loose non-video files may be pruned in favour of packs, which is fine
for playback.

## Prepare a site with nnnotes

Configure [nnnotes](https://metasekailab.github.io/nnnotes/quickstart/) with your own input files first:

```sh
pip install 'nnnotes[fonts]==0.3.0'
nnnotes site build --name example -o out/site --pair 100001:expert --fonts game --player node_modules/ournotes-player
node node_modules/ournotes-player/scripts/validate-data.mjs out/site
python -m http.server 8000 --directory out/site
```

Open `http://localhost:8000/` for charts. Add `--story ID` to select a story, or `--live2d KEY` for a model.
The respective pages are `story/` and `live2d/`. Use IDs available in the configured catalog and master data.

Site builds reuse the named selection's depot results. Keep its indexes, manifests and assets together when
hosting it. See [embedding](embedding.md#hosting-the-data) for paths, caching and compression headers.

## Browser runtimes

| Feature | Runtime loaded by the page |
|---|---|
| Live chart playback | Browser WebGL2 and WebAudio |
| Live2D models and story characters | Live2D Cubism Core |
| Models with MotionSync lip sync | Live2D MotionSync Core, in addition to Cubism Core |
| Home conversations | Spine runtime, in addition to the story's other requirements |

Obtain these runtimes under their respective licenses and load them before creating the relevant player.
The example story page accepts `?core=URL&motionsync=URL&spine=URL`; pass the URLs needed by that story.
The model page accepts `?core=URL`. These files are provided separately from the player package.

## Embed a chart

```html
<script type="module" src="https://cdn.jsdelivr.net/npm/ournotes-player@0.3.1/dist/ournotes-player.element.min.js"></script>
<ournotes-player src="https://example.org/site/charts/100001_expert.json" controls></ournotes-player>
```

For stories, load the required runtime scripts and `ournotes-player.story.element.min.js`, then use
`<ournotes-story src="https://example.org/site/stories/10462.json" lang="ja"></ournotes-story>`.
For models, load Cubism Core and `ournotes-player.live2d.element.min.js`, then use `<ournotes-live2d src="...">`.
Use a language declared by the story product. The [embedding guide](embedding.md) covers JavaScript and iframe APIs.

## Validate and diagnose

Run the validator against the complete exported directory. It checks manifests, object references, asset sizes,
chart facts and declared languages. In a browser, inspect failed network requests, required runtimes and decode
errors. For a cross-origin page, return CORS headers on every manifest and asset. Chromium playback of `.br`
assets requires `Content-Encoding: br`.
