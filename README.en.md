# ournotes-player

[简体中文](README.md) | [English](README.en.md)

Play BanG Dream! Our Notes live charts, story episodes and Live2D models in a browser. The player renders the
data's game shaders with WebGL2 and plays sound with WebAudio. Embed a custom element, use the JavaScript API,
or host a player page in an iframe.

Version **0.3.1** reads static releases published by **[moenotes-assets](https://github.com/StarMoe-org/moenotes-assets)** directly: regional story pools (`story-pool/` with `moenotes.story-media-map/1` media maps, `moenotes.story-index-lite/1` indexes and MNPK/1 packs) and chart/Live2D sites (`chart-site/`). It also supports format 2/3 chart and model sites and shared object products from nnnotes 0.3.x. Game data is served over HTTP(S) from static sites exported by moenotes-assets.

## Install and embed

```sh
npm install ournotes-player@0.3.1
```

With a bundler, import `ournotes-player/element`. For a plain HTML page:

```html
<script type="module" src="https://cdn.jsdelivr.net/npm/ournotes-player@0.3.1/dist/ournotes-player.element.min.js"></script>
<ournotes-player src="https://example.org/site/charts/100001_expert.json" controls></ournotes-player>
```

Start with [installation and your first site](docs/getting-started.md), then read [embedding and hosting](docs/embedding.md).
Audio begins from a user gesture. Serve game data over HTTP(S).

## Components

| Content | Custom element | JavaScript module | API |
|---|---|---|---|
| Live charts | `<ournotes-player>` | `ournotes-player` | [ChartPlayer](docs/api.md) |
| Stories | `<ournotes-story>` | `ournotes-player/story` | [StoryPlayer](docs/story.md) |
| Live2D models | `<ournotes-live2d>` | `ournotes-player/live2d` | [ModelPlayer](docs/live2d.md) |
| Experimental UI preview | `<ournotes-ui>` | `ournotes-player/ui` | [UIPlayer](docs/ui-preview.md) |

Each module has an `/element` entry that registers its custom element. Browser bundles in `dist/` provide ESM,
element-registering ESM and classic scripts, with minified files and source maps. The classic script globals are
`OurnotesPlayer`, `OurnotesStory`, `OurnotesLive2D` and `OurnotesUI`.

Live2D requires Cubism Core. Story lip sync can require MotionSync Core; home conversations require the Spine
runtime. The embedding page loads these separately under their respective licenses before creating the player.
The [runtime setup](docs/getting-started.md#browser-runtimes) describes each dependency.

## Playback

- **Live charts:** auto-perfect playback, stage and note rendering, effects, judgment UI, audio, seek, speed and
  supported Live settings. Simulation uses a fixed 60 Hz clock and float32 arithmetic.
- **Stories:** ADV commands, scene and camera effects, Live2D, localized text, video and audio. Home and afterlive
  conversations use their host products. The language selector offers languages supplied by the product.
- **Live2D:** idle animation, expressions, blinking, breathing and physics using the model's shader data; model-site `packs.json` pre-packing and lazy `ensureMotion` motion packs.
- **Direct story pools:** `StoryPlayer.create(host, { pool, region, advId })` reads media maps, MNPK packs, motion packs and external videos straight from `story-pool/` without frontend assembly.
- **UI preview:** Canvas 2D layout and a subset of UI animation from `nnnotes export ui` products.

See [fidelity](docs/fidelity.md), [story features](docs/story-features.md) and [simple stories](docs/story-simple.md)
for supported behavior.

## Story author (experimental)

`scripts/story-author.mjs` is a command-line tool in this repository that makes custom dialogue stories from a JSON
script. The script names a base story (its backgrounds, music, talk window and player settings), Live2D models of the
site and the lines of the story. The tool checks the script, draws every line with the story player into PNG pictures,
and builds the story into the site, where the player plays it. Each command prints one JSON object on stdout and
progress on stderr, so programs and agents can drive it. The script format and the commands may change between versions.

It runs straight from a clone; no build step is needed:

```sh
git clone https://github.com/empty-sekai/ournotes-player.git
cd ournotes-player
S=--site=path/to/site                                         # a site with stories.json and models.json; or set OURNOTES_SITE
node scripts/story-author.mjs bases $S                         # stories a script can take its scene from
node scripts/story-author.mjs new stories/10002.json $S > story.json   # a starter script; edit story.json
node scripts/story-author.mjs check story.json $S              # errors and warnings with JSON pointers
node scripts/story-author.mjs render story.json $S --out shots # one picture per line and a contact sheet, shots/sheet.png
node scripts/story-author.mjs build story.json $S --name my-story   # into the site's custom-stories/
node scripts/story-author.mjs serve $S                         # URLs that play each built story in examples/story
```

It needs Node.js 22+. The commands that draw pictures (`render`, and `base` and `model` with `--out`) need Chrome,
Chromium or Edge on the machine (`--chrome <path>` or `CHROME_PATH` names it), and by default load Cubism Core from
Live2D's distribution (network access; `--core` names another copy). The site's stories must be in the story product
format (`nnnotes.product/1`, see [story data](docs/story-data-format.md)).
All commands, the script format, error codes and automatic fixes are in [Story author](docs/story-author.md).
To have an agent use the tool, give it the [working procedure](skills/story-author/SKILL.md), a `SKILL.md` in the Agent Skills format.

## Generate and validate data

With nnnotes configured for your inputs and the required fonts/audio tools installed:

```sh
nnnotes site build --name example -o out/site --pair 100001:expert --fonts game --player node_modules/ournotes-player
node node_modules/ournotes-player/scripts/validate-data.mjs out/site
```

A moenotes-assets release provides `chart-site/` (charts, models, `packs.json`) and a separate `pool/story-pool/` pool. For example: `StoryPlayer.create(host, { pool: "https://storage-next.bdon.moe/moenotes-assets/pool/story-pool/", region: "tw", advId: 10000 })` and `ModelPlayer.create(host, { site: "https://example.org/chart-site/", modelId: "adv_live2d_..." })` (load `fetchStoryIndex(pool, { region })` from `ournotes-player/story` to list pool episodes).

With nnnotes builds, a site contains chart/model/story listings, public entry manifests, immutable product manifests and shared assets.
Standalone product layouts are supported too. [Data formats](docs/data-format.md) and
[story formats](docs/story-data-format.md) describe the contracts. The validator checks their schemas and references;
browser playback checks rendering and the chosen hosting setup.

## Documentation and examples

| Topic | Documentation |
|---|---|
| Installation and first site | [Getting started](docs/getting-started.md) |
| Embedding, runtimes, CORS, caching and compression | [Embedding](docs/embedding.md) |
| Live API and settings | [API](docs/api.md) |
| Stories, language, media and controls | [Story API](docs/story.md) |
| Custom dialogue from the command line (experimental) | [Story author](docs/story-author.md) |
| Live2D API | [Live2D](docs/live2d.md) |
| Product and site contracts | [Data format](docs/data-format.md), [story data](docs/story-data-format.md) |
| UI and lip sync | [UI preview](docs/ui-preview.md), [CRI Lips](docs/crilips.md) |
| Profiling | [Performance](docs/performance.md) |

Example pages: [charts](examples/chart-list), [models](examples/live2d), [stories](examples/story-list),
[one story](examples/story), [song statistics](examples/songs) and [UI](examples/ui).

## Development

Node.js 22+:

```sh
npm ci
npm test
npm run typecheck
npm run lint
npm run contract:check
npm run build
```

Unit tests use synthetic inputs. To check a supplied data directory, run
`npm run validate-data -- path/to/site`; optional data tests use `OURNOTES_DATA` and `npm run test:data`.
See [CONTRIBUTING.md](CONTRIBUTING.md) and [CHANGELOG.md](CHANGELOG.md).

## Browser support and license

WebGL2, WebAudio, ES2022 modules, Custom Elements and ResizeObserver are required. The browser must decode the
audio/video formats present in the data. Chromium browsers are the primary playback target; brotli hosting needs
the headers described in [embedding](docs/embedding.md#hosting-the-data).

This unofficial fan project is unaffiliated with the game's developer or operator. Game resources and trademarks
belong to their respective owners. The project uses [AGPL-3.0-only](LICENSE), with a
[browser embedding exception](LICENSE-EXCEPTION) for the unmodified npm browser bundles. Modifications and
server-side use remain subject to the full license.
