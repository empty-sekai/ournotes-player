// Synthetic pool and site responses only. Resolving a story must never probe candidate manifests or runtime assets.
import assert from "node:assert/strict";
import { test } from "node:test";
import { fetchStoryIndex, storyPoolUrl } from "../../src/story/pool-index.js";
import { firstLoad, languagesFor, loadStoryList, manifestFor, pickLanguage, pickRegion, playbackLanguage, queryString,
  storiesFor, storyTitle } from "../../examples/story-list/listing.js";

const pool = "https://cdn.example.test/pool/story-pool";
const page = "https://example.test/examples/story-list/index.html";
const format = "moenotes.story-index-lite/1";
const query = (params) => new URLSearchParams(queryString(params));

test("a ready index supplies only valid, unique IDs and supported language, title and size metadata", async () => {
  const stories = [
    { advId: 15, languages: ["zh-Hant", "en", "zh-Hant", "unknown"], language: "zh-Hant", title: "標題",
      titles: { en: "Title", ja: " ", unknown: "ignored" }, subtitle: "副標題", playbackMode: 1, audio: false,
      root: "https://other.example.test", manifest: "../wrong.json",
      size: { common: 100, languages: { "zh-Hant": 50, en: -3, other: 999 }, models: 123 } },
    null, {}, { advId: 0 }, { advId: -5 }, { advId: "6" }, { advId: 2.5 }, { advId: 2 ** 53 },
    { advId: 15, title: "duplicate" }, { advId: 4, languages: ["ja"], size: { common: -10 } },
  ];
  const signal = new AbortController().signal;
  const index = await fetchStoryIndex(`${pool}///`, { signal, fetch: async (url, init) => {
    assert.equal(url, `${pool}/meta/pool-ready-tw.json`);
    assert.equal(init.signal, signal);
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    return Response.json({ format, region: "tw", count: stories.length, stories });
  } });
  assert.equal(index.root, `${pool}/`);
  assert.equal(index.region, "tw");
  assert.equal(pickRegion(index), "tw");
  assert.equal(pickLanguage(index, "tw"), "zh-Hant");
  assert.deepEqual(languagesFor(index, "tw"), ["zh-Hant", "en", "ja"]);
  assert.deepEqual(storiesFor(index, "tw").map((s) => s.advId), [15, 4]);
  assert.deepEqual(storiesFor(index, "jp"), []);
  const [first, second] = index.stories;
  assert.equal(manifestFor(index, "15", "tw"), "meta/media-maps/tw/15.json");
  assert.throws(() => manifestFor(index, 15, "jp"), /not in pool-ready/);
  assert.equal(storyTitle(first, "en"), "Title");
  assert.equal(storyTitle(first, "ja"), "標題");
  assert.equal(first.subtitle, "副標題");
  assert.equal(first.playbackMode, 1);
  assert.equal(first.audio, false);
  assert.equal(firstLoad(first, "zh-Hant"), 150);
  assert.deepEqual(first.size.languages, { "zh-Hant": 50 });
  assert.equal(storyTitle(second, "ja"), "#4");
  assert.equal(playbackLanguage(second, "en"), "ja");
  assert.equal(second.size, null);
});

test("explicit pool wins over site and only the selected region's index can authorize playback", async () => {
  const requests = [];
  const fetch = async (url) => {
    requests.push(String(url));
    return Response.json({ format, stories: [{ advId: 9, manifest: "https://other.example.test/9.json" }] });
  };
  const params = { pool, site: "../other/", region: "jp" };
  const { index } = await loadStoryList(query(params), page, fetch);
  assert.equal(index.region, "jp");
  const { src, entry } = await loadStoryList(query({ ...params, story: 9 }), page, fetch);
  assert.equal(entry.advId, 9);
  assert.equal(src, `${pool}/meta/media-maps/jp/9.json`);
  assert.equal(src, storyPoolUrl({ pool: new URL(pool), region: "jp", advId: 9 }));
  assert.equal(storyPoolUrl({ pool, advId: 9 }), `${pool}/meta/media-maps/tw/9.json`);
  await assert.rejects(loadStoryList(query({ ...params, story: 10 }), page, fetch), /not in pool-ready/);
  assert.deepEqual(requests, Array(3).fill(`${pool}/meta/pool-ready-jp.json`));
});

test("invalid pools, regions, IDs and pre-aborted requests fail before fetching", async () => {
  const fetch = () => assert.fail("unexpected network request");
  for (const bad of ["", "../pool", "//cdn.example.test/pool", "file:///pool", "https://u:p@host/", `${pool}?q=1`,
    `${pool}#x`, `${pool}/../x`, `${pool}/%2e%2e/x`, `${pool}/%2f`, `${pool}/%5c`, `${pool}/%252f`, `${pool}\\x`]) {
    assert.throws(() => storyPoolUrl({ pool: bad, advId: 1 }), /invalid story pool/);
    await assert.rejects(loadStoryList(new URLSearchParams({ pool: bad, story: "1" }), page, fetch), /invalid story pool/);
  }
  for (const region of ["", "kr", "JP", "../tw"]) {
    assert.throws(() => storyPoolUrl({ pool, region, advId: 1 }), /region/);
    await assert.rejects(fetchStoryIndex(pool, { region, fetch }), /region/);
  }
  for (const advId of ["1", "../x", null, 0, -1, 0.2, 2 ** 53, NaN]) {
    assert.throws(() => storyPoolUrl({ pool, advId }), /advId/);
  }
  await assert.rejects(loadStoryList(query({ pool, story: "../1" }), page, fetch), /unknown story/);
  await assert.rejects(fetchStoryIndex(pool, { fetch, signal: AbortSignal.abort() }), { name: "AbortError" });
});

test("bad, mismatched and unavailable ready indices never fall back to direct files, another region or a site", async () => {
  for (const response of [Response.json({ format: "other", stories: [] }), Response.json({ format, stories: {} }),
    Response.json({ format, region: "jp", stories: [] }), Response.json({ format, count: 2, stories: [] }),
    new Response("not JSON"), new Response(null, { status: 404 })]) {
    const requests = [];
    await assert.rejects(loadStoryList(query({ pool, site: "../other/", story: 5 }), page, async (url) => {
      requests.push(String(url));
      return response;
    }), /invalid pool-ready|JSON|HTTP 404/);
    assert.deepEqual(requests, [`${pool}/meta/pool-ready-tw.json`]);
  }
});

test("site mode keeps its indexed path, missing-index playback fallback and visible list errors", async () => {
  const { src } = await loadStoryList(query({ site: "../site/", story: 1 }), page, async (url) => {
    assert.equal(String(url), "https://example.test/examples/site/stories.json");
    return Response.json({ stories: [{ advId: 1, manifest: "stories/jp/1.json" }] });
  });
  assert.equal(src, "https://example.test/examples/site/stories/jp/1.json");
  const missing = async () => new Response(null, { status: 404 });
  const fallback = await loadStoryList(query({ story: 2 }), page, missing);
  assert.equal(fallback.src, "https://example.test/examples/stories/2.json");
  await assert.rejects(loadStoryList(query({}), page, missing), /stories.json: HTTP 404/);
});
