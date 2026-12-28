import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { fetchStoryManifest, loadStoryStore, StoryPlayer, StorySession, SimpleStorySession, createStoryUILayers,
  StoryCommandError } from "ournotes-player/story";
import { STORY_UI_METHODS } from "../../src/story/interfaces.js";
import { setVideoSource } from "../../src/story/video-source.js";

const root = "https://assets.example.test/release/story-pool/";
const src = { pool: root.slice(0, -1), region: "jp", advId: 7 };
const mapPath = "meta/media-maps/jp/7.json";
const settings = { playerSettings: { _initializeEpisodes: [], _finalizeEpisodes: [], _focusDataSettingsMap: { _list: [] } },
  masterIdSettings: {} };

// Same logical paths and descriptors as updater.story_assembly.build_story_media_map. No game data.
function fixture(mode = 0) {
  const files = new Map(), requested = [];
  const put = (doc, ext = "json", gzip = false) => {
    const raw = Buffer.isBuffer(doc) ? doc : Buffer.from(JSON.stringify(doc));
    const asset = `assets/${createHash("sha256").update(raw).digest("hex")}.${ext}${gzip ? ".gz" : ""}`;
    const wire = gzip ? gzipSync(raw) : raw;
    files.set(asset, wire);
    return { asset, size: raw.length, ...(gzip && { stored: wire.length }) };
  };
  const master = { _playbackMode: mode, _titleTextId: "0" };
  const episode = { advId: 7, master, text: { 1: { japanese: "Test", simplifiedChinese: "测试" } },
    commands: [{ cmd: "Motion", i: 1, MotionName: "Wave" }], sounds: {}, cuesheets: {} };
  const fonts = put({ language: "ja" }), chinese = put({ language: "zh-Hans" });
  const stage = put({ nodes: [] });
  const ui = put({ nodes: [], chatStatusTexts: { idle: "old" } });
  const movie = put(Buffer.from([0]), "mp4");
  const image = put(Buffer.from([1, 2, 3]), "png");
  const data = put(Buffer.from("[1.0]"), "json", true);
  const motion = put({ format: "moenotes.live2d-motion-pack/1", name: "Wave", clip: { clip: "Wave" },
    order: 1, instanceId: 10, fade: { m_Name: "Wave" } }, "json", true);
  const unused = put({ name: "not needed" });
  const model = { id: "actor_1", format: 3, files: { "model.json": put({ format: 2, prefab: "a.prefab.json" }),
    "a.prefab.json": put({ _motionList: [{ clip: "Idle" }], motionIndex: { Wave: motion, Other: unused } }),
    "texture.png": image } };
  const map = { format: "moenotes.story-media-map/1", advId: 7, asset: "story_7", playbackMode: mode, master,
    resources: [], models: { actor_1: "models/actor_1.json" }, storyModels: { "Character/Live2D/example": "actor_1" },
    audioIndex: { sheet: "audio/sheet" }, media: { videos: "movies.json" }, stages: { stage },
    baseTemplates: { sceneBase: put({ settings, stages: { base: {} } }), uiBase: ui,
      fontsByLang: { ja: fonts, "zh-Hans": chinese } },
    commonMediaFiles: { "film.mp4": movie, "shared.png": image, "parts.json": { parts: [["x", data.asset, data.size, data.stored]], size: 11 } },
    languageFilesByLang: { ja: { "ui/atlas.png": unused }, "zh-Hans": { "ui/atlas.png": image } },
    titlesByLang: { ja: "Example" }, chatStatusTextsByLang: { "zh-Hans": { idle: "空闲" } },
    requires: { baseCommands: [] }, episodeFile: put(episode, "json", true), audio: true };
  if (mode) map.overlay = { hostKind: "afterlive", hostDoc: put({ kind: "afterlive" }),
    simpleUiByLang: { ja: ui }, simpleFontsByLang: { ja: fonts, "zh-Hans": chinese } };
  files.set(mapPath, map);
  files.set("models/actor_1.json", model);
  const fetch = async (url, init) => {
    init.signal?.throwIfAborted();
    assert.equal(init.credentials, "omit"); assert.equal(init.redirect, "error");
    assert.ok(url.startsWith(root), url);
    const key = url.slice(root.length);
    requested.push(key);
    const value = files.get(key);
    if (!value) return new Response(null, { status: 404 });
    return Buffer.isBuffer(value) ? new Response(value) : Response.json(value);
  };
  return { files, map, model, fetch, requested, put, episode, image, movie, unused, fonts, data };
}

test("public pool source loads the frozen episode, scoped models, parts, motions and selected language only", async () => {
  const f = fixture(), progress = [];
  const head = await fetchStoryManifest(src, { fetch: f.fetch });
  assert.equal(head.url, root + mapPath);
  assert.equal(head.root, root);
  assert.deepEqual(f.requested, [mapPath, f.map.episodeFile.asset]);
  const store = await loadStoryStore(src, { manifest: head, lang: "zh-Hans", onProgress: (n, t) => progress.push([n, t]) });
  assert.equal(store.info.loadedLanguage, "zh-Hans");
  assert.deepEqual(store.json("episode.json"), f.episode);
  assert.deepEqual(store.json("scene.json").stages, { base: {}, stage: { nodes: [] } });
  assert.deepEqual(store.json("story.json").audio, f.map.audioIndex);
  assert.deepEqual(store.json("story.json").models, f.map.storyModels);
  assert.equal(store.json("ui/languages.json").field, "simplifiedChinese");
  assert.equal(store.json("ui/ui.json").chatStatusTexts.idle, "空闲");
  assert.equal(store.json("ui/fonts.json").language, "zh-Hans");
  assert.equal(store.text("parts.json"), '{"x":[1.0]}');
  assert.deepEqual(store.bytes("live2d/actor_1/texture.png"), store.bytes("ui/atlas.png"));
  const prefab = store.json("live2d/actor_1/a.prefab.json");
  assert.deepEqual(prefab._motionList.map(m => m.clip), ["Idle", "Wave"]);
  assert.deepEqual(prefab.MotionInstanceIds, [10]);
  assert.equal(prefab.CubismFadeMotionObjects[0].m_Name, "Wave");
  assert.equal(store.has("film.mp4"), false);
  assert.equal(store.externalFiles["film.mp4"], root + f.movie.asset);
  for (const key of [f.unused.asset, f.fonts.asset, f.movie.asset]) assert.ok(!f.requested.includes(key), key);
  assert.deepEqual(StorySession.requirements(store).unsupported, []);
  assert.ok(progress.length && progress.at(-1)[0] === progress.at(-1)[1]);
  const player = Object.assign(Object.create(StoryPlayer.prototype), { _manifest: head });
  assert.ok(player.languages.includes("zh-Hans"));
  const ja = await loadStoryStore(head.url, { manifest: head, lang: "ja" });
  assert.equal(ja.json("ui/fonts.json").language, "ja");
  assert.equal(new Set(f.requested).size, f.requested.length, "no common download repeats");
});

test("media-map URLs include the Overlay host and simple UI even when only one UI language is exported", async () => {
  const f = fixture(1);
  const store = await loadStoryStore(root + mapPath, { fetch: f.fetch, lang: "zh-Hans" });
  assert.equal(SimpleStorySession.isSimpleStory(store), true);
  assert.equal(store.json("host/host.json").kind, "afterlive");
  assert.equal(store.json("ui/simple/fonts.json").language, "zh-Hans");
  assert.ok(store.has("ui/simple/ui.json"));
  assert.equal(StorySession.requirements(store).invalid, null);
});

test("virtual /2 and explicit thin manifests keep their own base and do not download external videos", async () => {
  for (const path of ["stories/7.json", "meta/manifests/jp/7.json"]) {
    const f = fixture();
    f.files.set(path, { format: "ournotes.story-manifest/2", root: "../", advId: 7, models: {},
      story: { advId: 7, playbackMode: 0 }, language: "ja", languages: { ja: { files: {} } },
      files: { "episode.json": f.map.episodeFile, "story.json": f.put({ advId: 7, episode: "episode.json", scene: "scene.json" }),
        "scene.json": f.map.baseTemplates.sceneBase, "film.mp4": f.movie }, externalFiles: { "film.mp4": root + f.movie.asset } });
    const store = await loadStoryStore(root + path, { fetch: f.fetch });
    assert.deepEqual(StorySession.requirements(store).unsupported, []);
    assert.ok(!f.requested.includes(f.movie.asset));
    const el = { set src(url) { assert.equal(this.crossOrigin, "anonymous"); assert.equal(url, root + f.movie.asset); } };
    setVideoSource(el, store, "film.mp4")();
  }
});

test("pool reads handle server-decoded gzip, reject corrupted bytes, and stop on abort", async () => {
  const f = fixture();
  f.files.set(f.data.asset, Buffer.from("[1.0]"));
  assert.equal((await loadStoryStore(src, { fetch: f.fetch })).text("parts.json"), '{"x":[1.0]}');
  f.files.set(f.data.asset, Buffer.from("[2.0]"));
  await assert.rejects(loadStoryStore(src, { fetch: f.fetch }), /SHA-256/);
  const signal = AbortSignal.abort(new Error("cancelled"));
  const count = f.requested.length;
  await assert.rejects(loadStoryStore(src, { fetch: f.fetch, signal }), /cancelled/);
  assert.equal(f.requested.length, count);
});

test("bad paths, missing frozen scripts, mismatched ids and unsupported commands never probe a legacy fallback", async () => {
  for (const [change, reason] of [
    [f => { f.map.advId++; }, /advId/],
    [f => { delete f.map.episodeFile; }, /episodeFile/],
    [f => { f.map.models.actor_1 = "../other.json"; }, /model/],
    [f => { f.map.languageFilesByLang.ja["bad.json"] = { asset: "https://other.test/a" }; }, /descriptor/],
    [f => { f.map.episodeFile = f.put({ ...f.episode, advId: 42 }); }, /do not match/],
    [f => { f.map.requires.baseCommands = ["NotSupported"]; }, StoryCommandError],
    [f => { f.model.id = "wrong"; }, /model format or id/],
  ]) {
    const f = fixture(); change(f);
    await assert.rejects(loadStoryStore(src, { fetch: f.fetch }), reason);
    assert.ok(f.requested.every(k => [mapPath, f.map.episodeFile?.asset, "models/actor_1.json"].includes(k)));
  }
});

// Exercise the actual inline session, not just its loader, with a synthetic scene, empty cast and stub UI.
test("an assembled store starts and completes an inline StorySession headlessly", async () => {
  const f = fixture();
  const node = (path, ...components) => ({ path, name: path.split("/").at(-1), components, active: true });
  const scene = { settings, stages: {}, shaders: { cameraRenderers: [0] }, postTextures: [{}],
    cameraManager: { nodes: [node("CameraManager/MainCamera", { type: "Camera", m_BackGroundColor: {}, "field of view": 60 })] },
    characterField: { nodes: [node("C", { type: "AdvCharacterField", _field: { transform: "C" }, _characterStages: [], _focusAnchors: [] })] },
    backgroundField: { nodes: [node("B", { type: "AdvBackgroundField", _field: { transform: "B" }, _renderer: { gameObject: "B" } },
      { type: "SpriteRenderer" }), node("B/BaseRenderer", { type: "MeshRenderer" }, { type: "MeshFilter" })] },
    globalVolume: { nodes: [node("V", { type: "AdvGlobalVolume", _allVolume: { gameObject: "V" },
      _warmupObjects: { gameObject: "V" } }, { type: "Volume" }), node("V/VolumeAll", { type: "Volume" })] } };
  Object.assign(f.map, { models: {}, storyModels: {}, audioIndex: {}, media: {}, stages: {},
    episodeFile: f.put({ ...f.episode, commands: [{ cmd: "Delay", i: 0, Duration: 0.1 }] }) });
  f.map.baseTemplates.sceneBase = f.put(scene);
  const store = await loadStoryStore(src, { fetch: f.fetch, lang: "zh-Hans" });
  const old = globalThis.Live2DCubismCore;
  globalThis.Live2DCubismCore = { Moc: {}, Model: {}, Version: { csmGetVersion: () => 1 } };
  const ui = () => ({ ...Object.fromEntries(STORY_UI_METHODS.map(k => [k, () => {}])), isTyping: false, layers: createStoryUILayers() });
  let session;
  try {
    session = await StorySession.create(null, store, { ui, sound: false, title: false, autoplay: true });
    assert.equal(session.ctx.localize(1), "测试");
    for (let i = 0; i < 60 && !session.ended; i++) await session.step();
    assert.equal(session.endReason, 0);
  } finally {
    await session?.dispose();
    if (old === undefined) delete globalThis.Live2DCubismCore; else globalThis.Live2DCubismCore = old;
  }
});
