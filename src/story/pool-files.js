import { decodeAsset, TEXT_FILE } from "../data/assets.js";

// story_pool.sanitize_descriptor: sizes are optional, parts are raw JSON values, and hashes name
// *decoded* bytes (two gzip writers need not produce the same wire size).
const ASSET = /^assets\/([0-9a-f]{64})\.[a-z0-9]+(?:\.gz)?$/;
const text = new TextDecoder("utf-8", { fatal: true }), encoder = new TextEncoder();
export const record = (v) => !!v && typeof v === "object" && !Array.isArray(v);
export const logical = (p) => typeof p === "string" && !/[\\?#%]/.test(p) && p.split("/").every(s => s && s !== "." && s !== "..");
const sizeOk = (n) => n == null || (Number.isSafeInteger(n) && n >= 0);

export function blobs(d) {
  if (record(d) && sizeOk(d.size)) {
    if (typeof d.asset === "string" && ASSET.test(d.asset) && !("parts" in d) && sizeOk(d.stored)) return [d];
    if (!("asset" in d) && Array.isArray(d.parts) && d.parts.length && d.parts.every(p => Array.isArray(p) &&
      p.length >= 2 && p.length <= 4 && typeof p[0] === "string" && typeof p[1] === "string" && ASSET.test(p[1]) &&
      sizeOk(p[2]) && sizeOk(p[3])) && new Set(d.parts.map(p => p[0])).size === d.parts.length)
      return d.parts.map(([, asset, size, stored]) => ({ asset, size, stored }));
  }
  throw new Error("invalid story pool asset descriptor");
}

export function validateFiles(files) {
  if (!record(files)) throw new Error("missing story pool files");
  for (const [path, d] of Object.entries(files)) {
    if (!logical(path)) throw new Error(`invalid story file: ${path}`);
    blobs(d);
  }
}

// The cache belongs to one fetched story, not the page. A language switch can reuse all common bytes.
export function poolReader(root, fetch, decode = decodeAsset) {
  const cache = new Map();
  const download = async (asset, signal) => {
    const url = new URL(asset, root).href;
    const r = await fetch(url, { signal, credentials: "omit", redirect: "error" });
    if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
    let data = new Uint8Array(await r.arrayBuffer());
    signal?.throwIfAborted();
    if (asset.endsWith(".gz") && data[0] === 31 && data[1] === 139) data = new Uint8Array(await decode(data, "gzip"));
    if (!globalThis.crypto?.subtle) throw new Error("story pool needs Web Crypto (use HTTPS or localhost)");
    const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    const hash = Array.from(digest, b => b.toString(16).padStart(2, "0")).join("");
    if (hash !== ASSET.exec(asset)[1]) throw new Error(`${asset}: SHA-256 mismatch`);
    return data;
  };
  const load = async (files, { signal, concurrency = 6, onProgress } = {}) => {
    validateFiles(files);
    signal?.throwIfAborted();
    const jobs = new Map();
    for (const d of Object.values(files)) for (const b of blobs(d)) {
      const old = jobs.get(b.asset);
      if (old?.size != null && b.size != null && b.size !== old.size) throw new Error(`${b.asset}: conflicting sizes`);
      if (!old || old.size == null) jobs.set(b.asset, b);
    }
    const data = new Map(), pending = jobs.values();
    const weight = b => b.stored ?? b.size ?? 0;
    const total = [...jobs.values()].reduce((n, b) => n + weight(b), 0);
    let loaded = 0;
    const abort = new AbortController();
    const request = signal ? AbortSignal.any([signal, abort.signal]) : abort.signal;
    const worker = async () => {
      for (const b of pending) {
        request.throwIfAborted();
        const bytes = cache.get(b.asset) ?? await download(b.asset, request);
        request.throwIfAborted();
        if (b.size != null && bytes.length !== b.size) throw new Error(`${b.asset}: ${bytes.length} bytes, expected ${b.size}`);
        data.set(b.asset, bytes);
        cache.set(b.asset, bytes);
        loaded += weight(b);
        onProgress?.(loaded, total);
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(jobs.size, Math.max(1, Math.floor(concurrency) || 1)) }, worker));
    } catch (error) { abort.abort(error); throw error; }
    signal?.throwIfAborted();
    const strings = new Map(), bytes = new Map();
    for (const [path, d] of Object.entries(files)) {
      if (d.parts) {
        const s = `{${d.parts.map(([k, asset]) => `${JSON.stringify(k)}:${text.decode(data.get(asset))}`).join(",")}}`;
        if (d.size != null && encoder.encode(s).length !== d.size) throw new Error(`${path}: wrong rebuilt size`);
        strings.set(path, s);
      } else if (TEXT_FILE.test(path)) strings.set(path, text.decode(data.get(d.asset)));
      else bytes.set(path, data.get(d.asset));
    }
    return { text: strings, bytes };
  };
  return load;
}
