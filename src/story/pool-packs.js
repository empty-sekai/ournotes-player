import { mnpkFetch } from "../data/mnpk.js";

// Apply lower-priority packs first; later declarations break ties independently of download order.
const KINDS = ["shared", "template", "story", "model"];

export async function storyPackFetch(packs, root, fetch, signal) {
  if (packs == null) return fetch;
  if (packs.version !== 1 || !Array.isArray(packs.items) || packs.items.length > 256
      || !packs.items.every(item => KINDS.includes(item?.kind))) throw new Error("invalid story packs manifest");
  const items = [...packs.items].sort((a, b) => KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind));
  return mnpkFetch(items, root, fetch, signal, { modelShards: true });
}
