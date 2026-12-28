import { AssetStore } from "../data/assets.js";
import { STORY_LANGUAGES } from "./params.js";
import { checkStoryCommands } from "./store.js";
import { blobs, logical, poolReader, record, validateFiles } from "./pool-files.js";
import { storyPackFetch } from "./pool-packs.js";
import { completeMotions } from "./pool-motions.js";
import { normalizePoolUiText } from "./pool-ui.js";

export const MEDIA_MAP = "moenotes.story-media-map/1";
export const INLINE_MANIFEST = "ournotes.story-manifest/2";
const VIDEO = /\.(webm|mp4)$/i;
const MODEL = /^models\/([a-z0-9_]+)\.json$/;
const LANGS = Object.keys(STORY_LANGUAGES);
const DYNAMIC = ["story.json", "scene.json", "ui/ui.json", "ui/languages.json", "ui/fonts.json",
  "ui/simple/ui.json", "ui/simple/fonts.json"];

function siteRoot(url, base, manifest) {
  const src = new URL(url);
  const match = /\/meta\/(media-maps|manifests)\/[a-z0-9_-]+\/(\d+)\.json$/.exec(src.pathname);
  if (match && Number(match[2]) !== manifest.advId) throw new Error(`${url}: wrong story advId`);
  if (!base && !match && manifest.format === MEDIA_MAP) throw new Error(`${url}: relocated media map needs base`);
  const rel = match ? "../../../" : manifest.root;
  if (!base && !/^(?:\.\.\/)+$/.test(rel)) throw new Error(`${url}: invalid story root`);
  const root = new URL(base ?? rel, src);
  if (!["http:", "https:", "file:"].includes(root.protocol) || root.username || root.password || root.search || root.hash)
    throw new Error(`${url}: invalid story root`);
  if (!root.pathname.endsWith("/")) root.pathname += "/";
  return root.href;
}

function fromMediaMap(map) {
  const { advId, asset, playbackMode, overlay, baseTemplates: base } = map;
  if (!logical(asset) || ![0, 1].includes(playbackMode) || map.master?._playbackMode !== playbackMode ||
      !Array.isArray(map.resources) || !record(map.stages) || !record(base?.fontsByLang))
    throw new Error(`story ${advId}: invalid media map`);
  if (!map.episodeFile) throw new Error(`story ${advId}: media map needs episodeFile (backfill-episode-files)`);
  blobs(base.sceneBase); blobs(base.uiBase);
  for (const d of Object.values(map.stages)) blobs(d);
  validateFiles(map.commonMediaFiles);
  const files = { ...map.commonMediaFiles, "episode.json": map.episodeFile };
  for (const key of DYNAMIC) delete files[key];
  if (playbackMode === 1) {
    if (!overlay?.hostKind || !record(overlay.simpleUiByLang) || !record(overlay.simpleFontsByLang))
      throw new Error(`story ${advId}: incomplete Overlay templates`);
    files["host/host.json"] ??= overlay.hostDoc;
  }
  const languages = {};
  for (const lang of LANGS) {
    const group = { ...map.languageFilesByLang?.[lang] };
    for (const key of [...DYNAMIC, "episode.json"]) delete group[key];
    if (base.fontsByLang[lang]) group["ui/fonts.json"] = base.fontsByLang[lang];
    if (playbackMode === 1) {
      const pick = m => m[lang] ?? m.ja ?? Object.values(m)[0];
      group["ui/simple/ui.json"] = pick(overlay.simpleUiByLang);
      group["ui/simple/fonts.json"] = pick(overlay.simpleFontsByLang);
    }
    languages[lang] = { files: group };
  }
  return { format: INLINE_MANIFEST, advId, asset, models: map.models, audio: map.audio, audioFormat: map.audioFormat,
    language: "ja", languages, files, fonts: "open", requires: { ...map.requires, commands: map.requires?.baseCommands ?? [] },
    story: { advId, asset, playbackMode, titles: map.titlesByLang ?? {} },
    ...(playbackMode === 1 && { host: { kind: overlay.hostKind, doc: "host/host.json", ui: "ui/simple/ui.json" } }) };
}

function validate(man, root) {
  if (!record(man.models) || !record(man.languages) || !Object.keys(man.languages).length ||
      man.story?.advId !== man.advId || ![0, 1].includes(man.story.playbackMode))
    throw new Error(`story ${man.advId}: invalid story manifest`);
  for (const [id, path] of Object.entries(man.models)) {
    if (!/^[a-z0-9_]+$/.test(id) || typeof path !== "string" || !MODEL.test(path)) throw new Error(`invalid story model: ${id}`);
  }
  validateFiles(man.files);
  for (const [lang, group] of Object.entries(man.languages)) {
    if (!Object.hasOwn(STORY_LANGUAGES, lang)) throw new Error(`invalid story language ${lang}`);
    validateFiles(group?.files);
  }
  if (man.externalFiles != null && !record(man.externalFiles)) throw new Error("invalid externalFiles");
  for (const [file, url] of Object.entries(man.externalFiles ?? {})) {
    if (!logical(file) || !VIDEO.test(file) || typeof url !== "string" || !url.startsWith(root) ||
        !/^assets\/[0-9a-f]{64}\.(?:webm|mp4)$/.test(url.slice(root.length))) throw new Error(`invalid external video ${file}`);
  }
}

// Both the exporter and the front-end assembly fetch use the same flat logical paths. Do not fetch a thin
// manifest, master data, or a second region when a frozen media map is missing or inconsistent.
export async function readPoolStory({ url, manifest: raw, fetch }, options) {
  const { signal, base, decode } = options;
  const root = siteRoot(url, base, raw), map = raw.format === MEDIA_MAP ? raw : null;
  if (!Number.isSafeInteger(raw.advId) || raw.advId <= 0) throw new Error(`${url}: invalid story advId`);
  const manifest = map ? fromMediaMap(map) : raw;
  validate(manifest, root);
  const { advId, files } = manifest;
  const request = (u, init) => fetch(u, { ...init, credentials: "omit", redirect: "error" });
  const get = await storyPackFetch(map?.packs, root, request, signal);
  const load = poolReader(root, get, decode);
  const first = { "episode.json": files["episode.json"] };
  if (!map) first["story.json"] = files["story.json"];
  const { text } = await load(first, { signal });
  const episode = JSON.parse(text.get("episode.json"));
  const story = map ? { ...map.media, advId, episode: "episode.json", scene: "scene.json", ui: "ui/ui.json",
    models: map.storyModels ?? {}, audio: map.audioIndex ?? {} } : JSON.parse(text.get("story.json"));
  if (story?.advId !== advId || episode?.advId !== advId || !Array.isArray(episode.commands) || !record(episode.text) ||
      !record(episode.master) || (episode.master._playbackMode ?? 0) !== manifest.story.playbackMode)
    throw new Error(`${url}: story and episode do not match the manifest`);
  checkStoryCommands(episode, advId, manifest.requires?.commands);
  return { url, manifest, root, story, episode, fetch: get, pool: { load, map, models: new Map() } };
}

async function modelFiles(head, files, signal) {
  const { models } = head.pool;
  if (Object.keys(files).some(path => path.startsWith("live2d/"))) throw new Error("live2d/ is reserved for models");
  await Promise.all(Object.entries(head.manifest.models).map(async ([id, path]) => {
    signal?.throwIfAborted();
    if (!models.has(id)) {
      const url = new URL(path, head.root).href;
      const r = await head.fetch(url, { signal });
      if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
      const m = await r.json();
      signal?.throwIfAborted();
      if (![2, 3].includes(m?.format) || (m.id != null && m.id !== MODEL.exec(path)[1]))
        throw new Error(`${url}: wrong model format or id (expected ${id})`);
      validateFiles(m.files);
      models.set(id, m);
    }
    for (const [k, d] of Object.entries(models.get(id).files)) files[`live2d/${id}/${k}`] = d;
  }));
}

export async function loadPoolStore(head, options) {
  const { manifest, root, pool: { load, map }, story } = head;
  const { languages, files: common, externalFiles: urls, ...info } = manifest;
  const language = options.lang || manifest.language || Object.keys(languages)[0];
  if (!Object.hasOwn(languages, language)) throw new Error(`story ${manifest.advId}: no language ${language}`);
  const files = { ...common, ...languages[language].files }, external = { ...urls };
  for (const file of Object.keys(external)) delete files[file];
  if (map) {
    for (const [file, d] of Object.entries(files)) if (VIDEO.test(file) && VIDEO.test(d.asset)) {
      external[file] = new URL(d.asset, root).href;
      delete files[file];
    }
    files["scene.json"] = map.baseTemplates.sceneBase;
    files["ui/ui.json"] = map.baseTemplates.uiBase;
    Object.values(map.stages).forEach((d, i) => { files[`@stage/${i}.json`] = d; });
  }
  await modelFiles(head, files, options.signal);
  const { text, bytes } = await load(files, options);
  if (map) {
    for (const key of [...Object.values(story).filter((v) => typeof v === "string" && v.endsWith(".json")), "ui/ui.json", "ui/fonts.json"]) {
      if (text.has(key)) text.set(key, normalizePoolUiText(key, text.get(key)));
    }
  }
  if (map) {
    const scene = JSON.parse(text.get("scene.json"));
    const stages = Object.keys(map.stages).map((key, i) => {
      const path = `@stage/${i}.json`, doc = JSON.parse(text.get(path));
      text.delete(path);
      return [key, doc];
    });
    scene.stages = { ...scene.stages, ...Object.fromEntries(stages) };
    text.set("scene.json", JSON.stringify(scene));
    text.set("story.json", JSON.stringify(story));
    const ui = JSON.parse(text.get("ui/ui.json"));
    ui.chatStatusTexts = map.chatStatusTextsByLang?.[language] ?? {};
    text.set("ui/ui.json", JSON.stringify(ui));
    const mode = LANGS.indexOf(language);
    text.set("ui/languages.json", JSON.stringify({ format: "ournotes.story-language/1", language, mode,
      field: STORY_LANGUAGES[language], lineSpacing: [0, -100, 5, 5, 5][mode], fonts: "open", roles: {} }));
    await completeMotions(head, text, options);
  }
  options.signal?.throwIfAborted();
  const store = new AssetStore({ text, bytes, info: { ...info, loadedLanguage: language,
    languages: Object.fromEntries(Object.keys(languages).map(code => [code, {}])) } });
  if (Object.keys(external).length) store.externalFiles = external;
  return store;
}
