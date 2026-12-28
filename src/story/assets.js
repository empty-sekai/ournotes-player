import { PRODUCT_MANIFEST } from "../data/assets.js";
import { MODEL_PRODUCT } from "../live2d/model.js";
import { readStorySource, readStoryProduct, loadStoryProducts } from "./store.js";
import { storyPoolUrl } from "./pool-index.js";
import { MEDIA_MAP, INLINE_MANIFEST, readPoolStory, loadPoolStore } from "./pool.js";

// The storage pool is the default contract. A /2 assembly fetch or a product site can still be played by URL.
export const STORY_MANIFEST_FORMAT = MEDIA_MAP;
export const STORY_MANIFEST_FORMATS = Object.freeze([MEDIA_MAP, INLINE_MANIFEST, PRODUCT_MANIFEST]);
export { MODEL_PRODUCT };

// Checks that `mm` (fetched from `where`) is the model manifest of model `id`: a product manifest of live2d.model whose
// subject is a model key Character/Live2D/<group>/<id>/model/<id>.
export const checkModelManifest = (mm, id, where) => {
  if (!mm || mm.schema !== PRODUCT_MANIFEST || mm.product !== MODEL_PRODUCT || !mm.files || typeof mm.files !== "object"
      || !mm.objects || typeof mm.objects !== "object")
    throw new Error(`${where}: not a model manifest (${PRODUCT_MANIFEST} of ${MODEL_PRODUCT})`);
  const name = String(mm.subject).split("/").pop();
  if (name !== id) throw new Error(`${where}: model ${name}, the story names it ${id}`);
};

export const fetchStoryManifest = async (src, options = {}) => {
  const pool = src && typeof src === "object" && "pool" in src;
  const source = await readStorySource(pool ? storyPoolUrl(src) : src, options);
  const format = source.manifest?.format;
  if (pool && format !== MEDIA_MAP) throw new Error(`${source.url}: expected ${MEDIA_MAP}`);
  if (format === MEDIA_MAP || format === INLINE_MANIFEST) return readPoolStory(source, options);
  return readStoryProduct(source, options);
};

// A fetched index can be reused across language switches through the public `manifest` option.
export const loadStoryStore = async (src, { manifest = null, ...options } = {}) => {
  const head = manifest ?? await fetchStoryManifest(src, options);
  return head.pool ? loadPoolStore(head, options) : loadStoryProducts(src, { ...options, head });
};
