import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { gzipSync } from "node:zlib";
import { AssetStore } from "../../src/data/assets.js";
import { mnpkFetch } from "../../src/data/mnpk.js";
import { storyPackFetch } from "../../src/story/pool-packs.js";

const root = "https://example.test/site/story-pool/", model = "models/test_1.json";
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const asset = `assets/${hash("abc")}.glsl`, other = `assets/${hash("extra")}.bin`;
const manifest = (...items) => ({ version: 1, items });

// Synthetic MNPK/1 writer: two little-endian fields, a space-padded header and individually aligned wire blobs.
const pack = (kind, files, edit = () => {}) => {
  const entries = {}, parts = [];
  let offset = 0;
  for (const key of Object.keys(files).sort()) {
    const data = Buffer.from(files[key]), pad = Buffer.alloc((4 - data.length % 4) % 4);
    entries[key] = [offset, data.length];
    parts.push(data, pad);
    offset += data.length + pad.length;
  }
  const header = { entries, format: "moenotes.static-pack/1", kind };
  edit(header);
  const json = JSON.stringify(header), padded = Math.ceil(json.length / 4) * 4;
  const prefix = Buffer.alloc(16 + padded, 32);
  prefix.write("MNPK0001");
  prefix.writeUInt32LE(padded, 8);
  prefix.writeUInt32LE(Object.keys(files).length, 12);
  prefix.write(json, 16);
  const bytes = Buffer.concat([prefix, ...parts]), sha256 = hash(bytes);
  const provides = Object.keys(files).filter(key => key.startsWith("assets/"));
  return { bytes, item: { kind, path: `packs/${sha256}.pack`, size: bytes.length, sha256, provides } };
};

const site = (...packs) => {
  const requests = [], responses = new Map(packs.map(p => [root + p.item.path, p.bytes]));
  const fetch = async (input, init) => {
    requests.push({ input, init });
    return new Response(responses.get(String(input)) ?? "loose");
  };
  return { requests, fetch };
};

test("MNPK: absent/empty declarations preserve fetch; reject invalid declarations before network access", async () => {
  const { requests, fetch } = site(), { item } = pack("story", { [asset]: "abc" });
  assert.equal(await storyPackFetch(undefined, root, fetch), fetch);
  assert.equal(await storyPackFetch(manifest(), root, fetch), fetch);
  await assert.rejects(storyPackFetch({ version: 2, items: [] }, root, fetch), /packs/);
  await assert.rejects(storyPackFetch(manifest(...Array(257).fill(item)), root, fetch), /packs/);
  for (const change of [{ path: `../${item.path}` }, { sha256: "0".repeat(64) }, { size: 70_000_000 }, { size: 1.5 },
    { kind: "model-shared" }, { kind: "model", modelId: "../x" }, { provides: [] }, { provides: [model] },
    { provides: [asset.replace("glsl", "webm.gz")] }])
    await assert.rejects(storyPackFetch(manifest(item, { ...item, ...change }), root, fetch), /invalid/);
  assert.equal(requests.length, 0);
});

test("MNPK: model shards and encoded assets survive language switches without refetching", async () => {
  const data = Buffer.from('{"name":"test"}'), wire = gzipSync(data), key = `assets/${hash(data)}.json.gz`;
  const files = { "test.json": { asset: key, size: data.length, stored: wire.length } };
  const head = pack("model", { [model]: JSON.stringify({ files }) });
  const shard = pack("model", { [key]: wire, [asset]: "abc" });
  const packs = manifest({ ...head.item, modelId: "test_1" }, { ...shard.item, modelId: "test_1", provides: undefined });
  const { fetch, requests } = site(head, shard), first = new AbortController(), next = new AbortController();
  const get = await storyPackFetch(packs, root, fetch, first.signal);
  assert.equal(requests.length, 2);
  assert.ok(requests.every(r => r.init.signal === first.signal && r.init.redirect === "error" && r.init.credentials === "omit"));
  first.abort();
  const res = await get(new URL(key, root), { signal: next.signal });
  assert.equal(res.headers.get("content-length"), String(wire.length));
  assert.equal(res.headers.get("content-type"), "application/json");
  assert.deepEqual(Buffer.from(await res.arrayBuffer()), wire);
  assert.equal(await (await get(new Request(root + asset))).text(), "abc");
  const store = await AssetStore.fromManifest(root + model, { fetch: get, signal: next.signal });
  assert.deepEqual(store.json("test.json"), { name: "test" });
  next.abort(new Error("language changed"));
  await assert.rejects(get(root + model, { signal: next.signal }), /language changed/);
  await assert.rejects(get(new Request(root + model, { signal: next.signal })), /language changed/);
  assert.equal(requests.length, 2);
});

test("MNPK: rank packs by kind then declaration order and fetch each path once", async () => {
  const shared = pack("shared", { [asset]: "abc" }), template = pack("template", { [asset]: "abc" });
  const a = pack("story", { [asset]: "abc" }), b = pack("story", { [asset]: "abc", [other]: "extra" });
  const { fetch, requests } = site(shared, template, a, b);
  const get = await storyPackFetch(manifest(a.item, b.item, shared.item, template.item, shared.item), root, fetch);
  assert.equal(requests.length, 4);
  assert.equal((await get(root + asset)).headers.get("x-moenotes-pack"), root + b.item.path);
  assert.equal(await (await get(root + other)).text(), "extra");
});

test("MNPK: standalone model sites use only advertised assets and pass unrelated requests through unchanged", async () => {
  const p = pack("model", { [asset]: "abc", [other]: "extra", [model]: "{}" });
  const { fetch, requests } = site(p);
  const get = await mnpkFetch([{ ...p.item, provides: [asset] }], root, fetch);
  assert.equal(await (await get(root + asset)).text(), "abc");
  for (const [input, init] of [[root + model], [root + other], [root + asset + "?rev=1"], ["https://other.test/" + asset],
    [root + asset, { method: "HEAD" }], [root + asset, { headers: { range: "bytes=0-1" } }],
    [new Request(root + asset, { headers: { Range: "bytes=1-" } })]]) {
    assert.equal(await (await get(input, init)).text(), "loose");
    assert.equal(requests.at(-1).input, input);
    assert.equal(requests.at(-1).init, init);
  }
});

test("MNPK: headless file fetches need not expose HTTP headers or streams", async () => {
  const { item, bytes } = pack("template", { [asset]: "abc" }), base = "file:///test/";
  const fetch = async url => url === base + item.path
    ? { status: 200, ok: true, arrayBuffer: async () => Uint8Array.from(bytes).buffer }
    : new Response("loose");
  const get = await storyPackFetch(manifest(item), base, fetch);
  assert.equal(await (await get(base + asset)).text(), "abc");
});

test("MNPK: ignore only the failed pack on HTTP, size, digest, header or span failures", async () => {
  const valid = pack("template", { [other]: "extra" }), p = pack("story", { [asset]: "abc" });
  const badHash = Buffer.from(p.bytes);
  badHash[badHash.length - 4] ^= 1;
  for (const bad of [{ ...p, bytes: badHash }, { ...p, bytes: p.bytes.subarray(1) },
    { ...p, bytes: Buffer.concat([p.bytes, Buffer.alloc(1)]) }, { ...p, status: 503 },
    pack("story", { [asset]: "abc" }, h => { h.kind = "shared"; }),
    pack("story", { [asset]: "abc" }, h => { h.entries[asset][1] = 9999; }),
    pack("story", { [asset]: "abc" }, h => { h.entries[asset][0] = 1; }),
    pack("story", { [asset]: "abc", "../invalid": "x" })]) {
    const { fetch } = site(valid);
    const get = await storyPackFetch(manifest(bad.item, valid.item), root, async (u, init) =>
      u === root + bad.item.path ? new Response(bad.bytes, { status: bad.status }) : fetch(u, init));
    assert.equal(await (await get(root + asset)).text(), "loose");
    assert.equal(await (await get(root + other)).text(), "extra");
  }
});

test("MNPK: aborting prefetch propagates the reason, not a loose-file fallback", async () => {
  const { item } = pack("story", { [asset]: "abc" }), controller = new AbortController();
  const reason = new Error("cancelled");
  const fetch = async () => { controller.abort(reason); throw new TypeError("fetch failed"); };
  await assert.rejects(storyPackFetch(manifest(item), root, fetch, controller.signal), error => error === reason);
  const abort = new DOMException("stop", "AbortError");
  await assert.rejects(storyPackFetch(manifest(item), root, async () => { throw abort; }), error => error === abort);
});
