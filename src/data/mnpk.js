// MNPK/1 contains the original wire bytes. In particular, a .gz entry still needs AssetStore's decoder.
const MAX_ENTRIES = 20_000;
const isAsset = key => typeof key === "string" && /^assets\/[0-9a-f]{64}\.[a-z0-9]+(?:\.gz)?$/.test(key)
  && !/\.(?:webm|mp4)(?:\.gz)?$/.test(key);
const mime = key => {
  if (/\.json(?:\.gz)?$/.test(key)) return "application/json";
  if (/\.glsl(?:\.gz)?$/.test(key)) return "text/plain";
  if (key.endsWith(".m4a")) return "audio/mp4";
  if (key.endsWith(".png")) return "image/png";
  if (key.endsWith(".webp")) return "image/webp";
  if (/\.jpe?g$/.test(key)) return "image/jpeg";
  return "application/octet-stream";
};

// Validate the entire declaration before issuing requests. A model shard can contain just its manifest or just assets.
const packQueue = (items, modelShards) => {
  if (!Array.isArray(items) || items.length > 256) throw new Error("invalid MNPK pack list");
  const unique = new Map();
  for (const item of items) {
    const { kind, sha256, path, size, modelId, provides } = item ?? {};
    if (typeof kind !== "string" || !/^[a-z0-9-]{1,32}$/.test(kind)
        || typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256) || path !== `packs/${sha256}.pack`
        || !Number.isSafeInteger(size) || size < 80 || size > 64 * 1024 * 1024)
      throw new Error("invalid MNPK pack kind, path, SHA-256 or size");
    const shard = modelShards && kind === "model";
    if (shard && (typeof modelId !== "string" || !/^[a-z0-9_]+$/.test(modelId)))
      throw new Error(`${path}: invalid modelId`);
    if ((!shard || provides !== undefined) && (!Array.isArray(provides) || provides.length > MAX_ENTRIES
        || (!shard && !provides.length) || !provides.every(isAsset)))
      throw new Error(`${path}: invalid provides`);
    const previous = unique.get(path);
    if (previous && (size !== previous.size || kind !== previous.kind)) throw new Error(`${path}: conflicting declarations`);
    unique.set(path, item);
  }
  return [...unique.values()];
};

const parsePack = (bytes, kind) => {
  const decoder = new TextDecoder("utf-8", { fatal: true }), view = new DataView(bytes.buffer);
  const padded = view.getUint32(8, true), count = view.getUint32(12, true), base = 16 + padded;
  if (decoder.decode(bytes.subarray(0, 8)) !== "MNPK0001" || padded < 64 || padded > 8 * 1024 * 1024
      || padded % 4 || base > bytes.length || !count || count > MAX_ENTRIES) return null;
  const header = JSON.parse(decoder.decode(bytes.subarray(16, base)));
  const entries = header?.entries;
  if (header?.format !== "moenotes.static-pack/1" || header.kind !== kind
      || !entries || typeof entries !== "object" || Array.isArray(entries)) return null;
  const keys = Object.keys(entries).sort();
  if (keys.length !== count) return null;
  // Offsets are relative to the end of the padded JSON, contiguous in key order with 4-byte alignment.
  let cursor = 0;
  for (const key of keys) {
    const span = entries[key];
    if (!isAsset(key) && !/^models\/[a-z0-9_]+\.json$/.test(key)) return null;
    if (!Array.isArray(span) || span.length !== 2 || span[0] !== cursor
        || !Number.isSafeInteger(span[1]) || span[1] <= 0) return null;
    cursor = Math.ceil((cursor + span[1]) / 4) * 4;
    if (cursor > bytes.length - base) return null;
  }
  return { entries, base, blob: new Blob([bytes]) };
};

// Bound network reads even without Content-Length. Headless file fetches expose only arrayBuffer().
const packBytes = async (response, size) => {
  if (!response.body?.getReader) return new Uint8Array(await response.arrayBuffer());
  const reader = response.body.getReader(), bytes = new Uint8Array(size);
  let offset = 0;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    if (offset + value.length > bytes.length) { await reader.cancel(); return null; }
    bytes.set(value, offset);
    offset += value.length;
  }
  return bytes.subarray(0, offset);
};

const readPack = async (item, url, fetch, signal) => {
  const response = await fetch(url, { method: "GET", credentials: "omit", redirect: "error", signal });
  const length = response.headers?.get("content-length");
  if (response.status !== 200 || /text\/html/i.test(response.headers?.get("content-type"))
      || (length != null && Number(length) !== item.size)) {
    await response.body?.cancel();
    return null;
  }
  const bytes = await packBytes(response, item.size);
  if (bytes?.length !== item.size) return null;
  signal?.throwIfAborted();
  const digest = await globalThis.crypto.subtle.digest("SHA-256", bytes);
  const hash = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, "0")).join("");
  return hash === item.sha256 ? parsePack(bytes, item.kind) : null;
};

// Preload selected packs in priority order (lowest first). Missing or damaged packs fall back to loose files.
// Only story-pool model shards carry models/<id>.json; chart-site model manifests always stay loose.
export async function mnpkFetch(items, root, fetch, signal, { modelShards = false } = {}) {
  const queue = packQueue(items, modelShards);
  if (!queue.length) return fetch;
  signal?.throwIfAborted();
  if (!globalThis.crypto?.subtle) return fetch;
  const loaded = new Map();
  let next = 0;
  const worker = async () => {
    while (next < queue.length) {
      signal?.throwIfAborted();
      const item = queue[next++];
      try {
        const pack = await readPack(item, root + item.path, fetch, signal);
        if (pack) loaded.set(item.path, pack);
      } catch (error) {
        signal?.throwIfAborted();
        if (error?.name === "AbortError") throw error;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(queue.length, 3) }, worker));
  signal?.throwIfAborted();

  // Use declaration order rather than download order. Shared packs may advertise only a subset of their entries.
  const files = new Map();
  for (const item of items) {
    const pack = loaded.get(item.path);
    if (!pack || item.provides?.some(key => !Object.hasOwn(pack.entries, key))) continue;
    const keys = modelShards && item.kind === "model" ? Object.keys(pack.entries) : item.provides;
    for (const key of keys) {
      if (key.startsWith("models/") && key !== `models/${item.modelId}.json`) continue;
      const [offset, length] = pack.entries[key], start = pack.base + offset;
      files.set(root + key, { blob: pack.blob.slice(start, start + length, mime(key)), url: root + item.path });
    }
  }
  // Language switches reuse the verified slices but supply a new request signal, never the preload signal.
  return async (input, init) => {
    const request = input instanceof Request ? input : null;
    const file = files.get(request?.url ?? String(input));
    if (!file || (init?.method ?? request?.method ?? "GET").toUpperCase() !== "GET"
        || new Headers(init?.headers ?? request?.headers).has("range")) return fetch(input, init);
    (init?.signal ?? request?.signal)?.throwIfAborted();
    return new Response(file.blob, { headers: { "content-length": String(file.blob.size), "x-moenotes-pack": file.url } });
  };
}