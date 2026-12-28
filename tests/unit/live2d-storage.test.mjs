// Synthetic chart site and a stand-in Cubism Core; no game data, network or GPU.
import assert from "node:assert/strict";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { AssetStore, ModelPlayer, loadModelStore } from "ournotes-player/live2d";
import { headlessGL } from "../../scripts/lib/headless.mjs";
import { legacyFiles, withCore } from "./live2d-fixture.mjs";
import { sha256 } from "./site-fixture.mjs";

const root = "https://example.test/release/chart-site/", model = "models/model.json";
const source = { site: root.slice(0, -1), modelId: "model" };
const path = (body, ext = "json") => `assets/${sha256(body)}.${ext}`;
const doc = { format: 2, id: "model", files: { "model.json": { asset: path("{}"), size: 2 } } };
const index = { format: "moenotes.chart-pack-index/1", version: 1, items: [], charts: {}, modelShared: [], models: {} };

function site(files) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    const value = files[String(url).slice(root.length)];
    if (typeof value === "function") return value();
    if (value === undefined) return new Response(null, { status: 404 });
    return value instanceof Uint8Array || typeof value === "string" ? new Response(value) : Response.json(value);
  };
  return { calls, fetch, paths: () => calls.map(call => String(call.url).slice(root.length)) };
}

// One wire blob in an MNPK/1 file.
function pack(kind, asset, body) {
  const json = JSON.stringify({ format: "moenotes.static-pack/1", kind, entries: { [asset]: [0, body.length] } });
  const padded = Math.ceil(json.length / 4) * 4;
  const bytes = Buffer.alloc(16 + padded + Math.ceil(body.length / 4) * 4);
  bytes.write("MNPK0001");
  bytes.writeUInt32LE(padded, 8);
  bytes.writeUInt32LE(1, 12);
  bytes.write(json.padEnd(padded), 16);
  bytes.set(body, 16 + padded);
  const digest = sha256(bytes);
  return { bytes, item: { kind, path: `packs/${digest}.pack`, sha256: digest, size: bytes.length, provides: [asset] } };
}

test("manifest URL preserves AssetStore's custom base, arbitrary asset names and request behaviour", async () => {
  const s = site({ [model]: { files: { "model.json": { asset: "x", size: 2 } } }, "elsewhere/x": "{}" });
  const store = await loadModelStore(new URL(root + model), { fetch: s.fetch, base: root + "elsewhere/" });
  assert.ok(store instanceof AssetStore);
  assert.deepEqual(store.json("model.json"), {});
  assert.deepEqual(s.paths(), [model, "elsewhere/x"]);
  assert.equal(s.calls[0].init.credentials, undefined);
});

test("site loads only referenced model packs, counts stored bytes once and uses loose files for other assets", async () => {
  const wire = gzipSync("{}"), sharedKey = path("{}", "json.gz"), ownKey = path("true"), looseKey = path("xyz", "bin");
  const shared = pack("model-shared", sharedKey, wire), own = pack("model", ownKey, Buffer.from("true"));
  const unused = pack("model-shared", path("unused"), Buffer.from("unused"));
  const other = pack("model", ownKey, Buffer.from("null"));
  const files = { "model.json": { asset: sharedKey, size: 2, stored: wire.length },
    "prefab.json": { size: 10, parts: [["a", ownKey, 4]] }, "copy.json": { asset: ownKey, size: 4 },
    "extra.bin": { asset: looseKey, size: 3 } };
  const s = site({ [model]: { ...doc, files }, [looseKey]: "xyz", [shared.item.path]: shared.bytes, [own.item.path]: own.bytes,
    "packs.json": { ...index, modelShared: [unused.item, shared.item], models: { model: [own.item], other: [other.item] } } });
  const progress = [];
  const store = await loadModelStore({ ...source, site: new URL(root + "//") }, { fetch: s.fetch, concurrency: 1,
    base: "https://elsewhere.test/", onProgress: (n, total) => progress.push([n, total]) });
  assert.deepEqual(store.json("model.json"), {});
  assert.deepEqual(store.json("prefab.json"), { a: true });
  assert.equal(store.text("extra.bin"), "xyz");
  assert.deepEqual(s.paths(), [model, "packs.json", shared.item.path, own.item.path, looseKey]);
  for (const { url, init } of s.calls) {
    assert.ok(url.startsWith(root));
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof AbortSignal);
  }
  const total = wire.length + 7;
  assert.deepEqual(progress, [[wire.length, total], [wire.length + 4, total], [total, total]]);
});

test("optional indexes and packs fall back to loose files; disabled packs do not probe the index", async () => {
  const key = path("{}"), { item, bytes } = pack("model", key, Buffer.from("{}"));
  const withItem = changes => ({ ...index, models: { model: [{ ...item, ...changes }] } });
  for (const [packs, metadata, broken] of [
    [false, withItem()], [true, undefined], [true, "not json"], [true, () => { throw new Error("network"); }],
    [true, { ...withItem(), version: 2 }], [true, { ...withItem(), format: "other" }], [true, withItem({ kind: "chart-diff" })],
    [true, withItem({ path: `../${item.path}` })], [true, withItem({ provides: [key, "../bad"] })],
    [true, withItem(), true],
  ]) {
    const s = site({ [model]: doc, "packs.json": metadata, [key]: "{}", [item.path]: Buffer.alloc(bytes.length) });
    assert.deepEqual((await loadModelStore(source, { fetch: s.fetch, packs })).json("model.json"), {});
    assert.deepEqual(s.paths(), [model, ...(packs ? ["packs.json"] : []), ...(broken ? [item.path] : []), key]);
  }
});

test("site rejects unsafe roots, ids and raw asset references (including parts and object roles) before fetching them", async () => {
  const s = site({});
  for (const site of ["file:///site", "https://user@example.test/", root + "?q", root + "#x", root + "../bad", root + "%2e%2e/x"])
    await assert.rejects(loadModelStore({ ...source, site }, { fetch: s.fetch }), /site/);
  for (const modelId of ["", "../model", "a/b", "m%2F1", "M", "m?x", undefined, 42])
    await assert.rejects(loadModelStore({ ...source, modelId }, { fetch: s.fetch }), /modelId/);
  assert.deepEqual(s.paths(), []);
  const key = path("{}");
  for (const manifest of [
    { ...doc, id: "other" }, { files: { file: { asset: `foo/../${key}`, size: 2 } } },
    { files: { file: { parts: [["x", `https://elsewhere.test/${key}`, 2]], size: 8 } } },
    { ...doc, objects: { obj: { files: { json: { asset: `${key}?q`, size: 2 } } } } },
  ]) {
    const t = site({ [model]: manifest });
    await assert.rejects(loadModelStore(source, { fetch: t.fetch }), /model/);
    assert.deepEqual(t.paths(), [model]);
  }
});

test("aborting before or during a manifest, index, pack or loose fetch preserves the reason and stops fallback", async () => {
  const key = path("{}"), { item } = pack("model", key, Buffer.from("{}"));
  for (const stop of [null, model, "packs.json", item.path, key]) {
    const controller = new AbortController(), reason = new Error("cancelled");
    const files = { [model]: doc, "packs.json": { ...index, models: { model: stop === key ? [] : [item] } } };
    if (!stop) controller.abort(reason);
    else files[stop] = () => { controller.abort(reason); throw new Error("network"); };
    const s = site(files);
    await assert.rejects(loadModelStore(source, { fetch: s.fetch, signal: controller.signal }), error => error === reason);
    assert.equal(s.paths().at(-1) ?? null, stop);
  }
});

test("ModelPlayer opens format 3 / model.json 2 by site and can reuse the store without network", () => withCore(async () => {
  const fixture = legacyFiles(), files = {}, data = {};
  for (const name of fixture.list()) {
    const bytes = name === "model.json" ? Buffer.from(JSON.stringify({ ...fixture.json(name), format: 2, motionSync: false }))
      : fixture.bytes(name);
    const asset = path(bytes, name.split(".").pop());
    files[name] = { asset, size: bytes.length };
    data[asset] = bytes;
  }
  const s = site({ ...data, [model]: { ...fixture.info, format: 3, files } });
  const ownerDocument = { defaultView: {}, createElement: () => ({ ownerDocument, style: {}, clientHeight: 100,
    attachShadow: () => ({ append() {} }), getBoundingClientRect: () => ({ width: 100, height: 100 }),
    addEventListener() {}, removeEventListener() {}, remove() {}, getContext: () => headlessGL() }) };
  const host = { ownerDocument, append() {} };
  const bitmap = globalThis.createImageBitmap, raf = globalThis.requestAnimationFrame;
  globalThis.createImageBitmap = async () => ({ width: 4, height: 4, close() {} });
  globalThis.requestAnimationFrame = () => 0;
  try {
    const progress = [], events = [];
    const player = await ModelPlayer.create(host, { ...source, fetch: s.fetch, packs: false,
      onProgress: (loaded, total) => progress.push({ loaded, total }), on: { progress: e => events.push(e.detail) } });
    assert.equal(player.motion, "mtn_idle");
    assert.deepEqual(player.motions, ["mtn_idle", "mtn_turn"]);
    assert.equal(player.info.subject, fixture.info.key);
    assert.deepEqual(progress, events);
    assert.equal(events.length, Object.keys(data).length);
    const assets = player.session.assets, count = s.calls.length;
    await player.dispose();
    const reused = await ModelPlayer.create(host, { assets, fetch: s.fetch });
    assert.equal(reused.motion, "mtn_idle");
    assert.equal(s.calls.length, count);
    await reused.dispose();
  } finally {
    if (bitmap) globalThis.createImageBitmap = bitmap; else delete globalThis.createImageBitmap;
    if (raf) globalThis.requestAnimationFrame = raf; else delete globalThis.requestAnimationFrame;
  }
}));
