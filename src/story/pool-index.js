// A pool publishes one lightweight ready index per region. Only the region and a numeric ID determine a media-map
// path; never follow a root or manifest supplied by the index.
import { STORY_LANGUAGES } from "./params.js";

export const STORY_POOL_INDEX_FORMAT = "moenotes.story-index-lite/1";
const supported = Object.keys(STORY_LANGUAGES);
const validId = (n) => Number.isSafeInteger(n) && n > 0;
const mediaMap = (region, advId) => `meta/media-maps/${region}/${advId}.json`;

const poolRoot = (pool, region) => {
  if (region !== "tw" && region !== "jp") throw new Error("invalid story pool region");
  const raw = pool instanceof URL ? pool.href : pool;
  // Check segments before URL parsing, which normalizes away dot segments.
  if (typeof raw !== "string" || !/^https?:\/\/[^/]/i.test(raw) || /[\\?#\s]/.test(raw) || raw.split("/").some((part) => {
    const segment = decodeURIComponent(part);
    return segment === "." || segment === ".." || /[\\/%?#]/.test(segment);
  })) throw new Error("invalid story pool URL");
  const root = new URL(raw);
  if (root.username || root.password) throw new Error("invalid story pool URL");
  root.pathname = root.pathname.replace(/\/+$/, "") + "/";
  return root.href;
};

// Constructs a URL only; use fetchStoryIndex to check whether the pool lists an episode.
export const storyPoolUrl = ({ pool, region = "tw", advId }) => {
  if (!validId(advId)) throw new Error("invalid story pool advId");
  return new URL(mediaMap(region, advId), poolRoot(pool, region)).href;
};

const text = (s) => typeof s === "string" && s.trim() ? s : "";
const bytes = (n) => Number.isSafeInteger(n) && n >= 0;
const poolEntry = (row, region) => {
  const { advId } = row;
  const listed = Array.isArray(row.languages) ? row.languages.filter((l) => supported.includes(l)) : [];
  const languages = listed.length ? [...new Set(listed)] : [...supported];
  const language = languages.includes(row.language) ? row.language : languages[0];
  const titles = {};
  for (const l of supported) if (text(row.titles?.[l])) titles[l] = row.titles[l];
  if (!titles[language] && text(row.title) && !Object.values(titles).includes(row.title)) titles[language] = row.title;
  const size = bytes(row.size?.common) ? { common: row.size.common, languages: {} } : null;
  if (size) for (const l of languages) {
    const n = row.size.languages?.[l];
    if (bytes(n)) size.languages[l] = n;
  }
  return { advId, regions: [region], manifest: mediaMap(region, advId), language, languages, titles,
    subtitle: text(row.subtitle), playbackMode: row.playbackMode === 1 ? 1 : 0, audio: row.audio !== false, size };
};

export const fetchStoryIndex = async (pool, { region = "tw", fetch = globalThis.fetch, signal } = {}) => {
  const root = poolRoot(pool, region);
  const url = new URL(`meta/pool-ready-${region}.json`, root).href;
  signal?.throwIfAborted();
  const response = await fetch(url, { signal, credentials: "omit", redirect: "error", headers: { Accept: "application/json" } });
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  const doc = await response.json();
  if (doc?.format !== STORY_POOL_INDEX_FORMAT || !Array.isArray(doc.stories) ||
      (doc.region !== undefined && doc.region !== region) || (doc.count !== undefined && doc.count !== doc.stories.length)) {
    throw new Error(`invalid pool-ready index for ${region}`);
  }
  const seen = new Set(), stories = [];
  for (const row of doc.stories) {
    if (!validId(row?.advId) || seen.has(row.advId)) continue;
    seen.add(row.advId);
    stories.push(poolEntry(row, region));
  }
  const languages = [...new Set(stories.flatMap((s) => s.languages))];
  return { format: STORY_POOL_INDEX_FORMAT, root, region, regions: [{ id: region }], language: stories[0]?.language ?? null,
    languages, stories };
};
