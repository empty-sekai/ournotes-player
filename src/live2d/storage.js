import { AssetStore } from "../data/assets.js";
import { mnpkFetch } from "../data/mnpk.js";

const record = value => value !== null && typeof value === "object" && !Array.isArray(value);

const siteRoot = site => {
  const raw = typeof site === "string" ? site.trim() : site instanceof URL ? site.href : "";
  if (!raw || /[?#\\]/.test(raw) || /(?:^|\/)\.\.(?:\/|$)|\\/.test(decodeURIComponent(raw)))
    throw new Error("invalid model site root");
  const url = new URL(raw, globalThis.document?.baseURI ?? globalThis.location?.href);
  if (!/^https?:$/.test(url.protocol) || url.username || url.password)
    throw new Error("model site must be an HTTP(S) URL without credentials");
  return url.href.replace(/\/+$/, "") + "/";
};

// Check raw references before URL resolution (including JSON parts and product object files). The same set limits
// downloads to packs the model actually uses, rather than all the shared packs of a site.
const modelAssets = (manifest, modelId) => {
  if (!record(manifest?.files) || (manifest.id !== undefined && manifest.id !== modelId)
      || (manifest.objects !== undefined && !record(manifest.objects)))
    throw new Error(`models/${modelId}.json: invalid model manifest or mismatched id`);
  const keys = new Set();
  const add = key => {
    if (typeof key !== "string" || !/^assets\/[0-9a-f]{64}\.[a-z0-9]+(?:\.(?:gz|br))?$/.test(key))
      throw new Error(`models/${modelId}.json: invalid model asset path`);
    keys.add(key);
  };
  const collect = files => {
    if (!record(files)) throw new Error(`models/${modelId}.json: invalid file table`);
    for (const file of Object.values(files)) {
      if (Array.isArray(file?.parts)) {
        for (const part of file.parts) add(part?.[1]);
      } else add(file?.asset);
    }
  };
  collect(manifest.files);
  for (const obj of Object.values(manifest.objects || {})) collect(obj?.files);
  return keys;
};

// The index is optional and independent of the model manifest. Only model-shared and this model's own entries
// participate; mnpkFetch checks the declarations, verifies pack bytes and falls back per damaged/missing pack.
const modelPackFetch = async (root, id, keys, fetch, signal) => {
  try {
    const response = await fetch(root + "packs.json", { signal });
    if (!response.ok) return fetch;
    const index = await response.json();
    signal.throwIfAborted();
    if (index?.format !== "moenotes.chart-pack-index/1" || index.version !== 1 || !record(index.models)) return fetch;
    const shared = index.modelShared, own = Object.hasOwn(index.models, id) ? index.models[id] : [];
    if (!Array.isArray(shared) || !shared.every(item => item?.kind === "model-shared")
        || !Array.isArray(own) || !own.every(item => item?.kind === "model")) return fetch;
    const items = [...shared, ...own].filter(item => item.provides.some(key => keys.has(key)));
    return await mnpkFetch(items, root, fetch, signal);
  } catch (error) {
    signal.throwIfAborted();
    if (error?.name === "AbortError") throw error;
    return fetch;
  }
};

// A plain manifest URL keeps AssetStore's original base resolution and fetch behaviour. Only the explicit site
// source probes packs.json; AssetStore owns cancellation, decoding, deduplication and byte progress in both modes.
export async function loadModelStore(src, options = {}) {
  if (typeof src === "string" || src instanceof URL) return AssetStore.fromManifest(src, options);
  const { site, modelId } = src ?? {}, { fetch = globalThis.fetch, packs = true } = options;
  if (typeof modelId !== "string" || !/^[a-z0-9_]+$/.test(modelId)) throw new Error("invalid modelId");
  if (typeof fetch !== "function") throw new Error("no fetch function");
  const root = siteRoot(site), href = `${root}models/${modelId}.json`;
  const loose = (url, init) => fetch(url, { ...init, credentials: "omit", redirect: "error" });
  let assets = loose;
  return AssetStore.fromManifest(href, { ...options, base: root, fetch: async (url, init) => {
    if (url !== href) return assets(url, init);
    const response = await loose(url, init);
    if (!response.ok) return response;
    const manifest = await response.json();
    init.signal.throwIfAborted();
    const keys = modelAssets(manifest, modelId);
    if (packs && keys.size) assets = await modelPackFetch(root, modelId, keys, loose, init.signal);
    return { ok: true, json: () => manifest };
  } });
}
