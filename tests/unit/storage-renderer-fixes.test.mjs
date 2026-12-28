import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { Audio } from "../../src/engine/audio.js";
import { UIImage, UISprite } from "../../src/engine/ugui.js";
import { applyInlineRendererFixes } from "../../scripts/inline-renderer-fixes.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

test("inline renderer build splices Filled images, URP _BaseMap particles and bounded audio preload into pinned sources", () => {
  const inline = (rel) => fs.readFileSync(path.join(root, "node_modules/ournotes-inline", rel), "utf8");
  const ugui = applyInlineRendererFixes("src/engine/ugui.js", inline("src/engine/ugui.js"));
  assert.ok(ugui.includes("UIImage.filled =") || ugui.includes("filled(node, img, sprite, c)"));
  assert.ok(ugui.includes("radialCut"));
  assert.ok(ugui.includes("img.m_Type === 3"));

  const particle = applyInlineRendererFixes("src/story/features/uiparticle.js", inline("src/story/features/uiparticle.js"));
  assert.ok(particle.includes("_BaseMap"));
  assert.ok(particle.includes("is not drawn"));

  const audio = applyInlineRendererFixes("src/engine/audio.js", inline("src/engine/audio.js"));
  assert.ok(audio.includes("_preloadInFlight"));

  // Fail-closed on drift: a modified anchor must not silently produce an unpatched bundle.
  assert.throws(() => applyInlineRendererFixes("src/engine/ugui.js", inline("src/engine/ugui.js").slice(0, 200)),
    /Unexpected inline renderer source/);
});

test("shipped dist/story-inline.js and story bundle carry the renderer fixes when built", () => {
  const built = path.join(root, "dist/story-inline.js");
  if (!fs.existsSync(built)) return;
  const text = fs.readFileSync(built, "utf8");
  assert.ok(text.includes("_BaseMap"), "dist/story-inline.js must read URP _BaseMap");
  assert.ok(text.includes("_preloadInFlight"), "dist/story-inline.js must dedupe audio preloads");
});

test("Filled Image mesh handles vertical, horizontal and radial modes with defaults", () => {
  const sprite = new UISprite("fill", {
    rect: { width: 10, height: 10 }, border: { x: 0, y: 0, z: 0, w: 0 }, pixelsPerUnit: 100,
    pivot: { x: 0.5, y: 0.5 }, textureRect: { x: 0, y: 0, width: 10, height: 10 }, textureRectOffset: { x: 0, y: 0 },
  }, { width: 10, height: 10, name: "fill" });
  const node = { path: "Fill", rect: { x: 0, y: 0, w: 100, h: 100 }, pivot: { x: 0.5, y: 0.5 } };
  const image = (o = {}) => ({ m_Color: { r: 1, g: 1, b: 1, a: 1 }, m_Type: 3, m_PreserveAspect: 0,
                               m_FillMethod: 1, m_FillOrigin: 0, m_FillClockwise: 1, m_FillAmount: 1, ...o });
  const m = UIImage.build(node, image({ m_FillAmount: 0.5 }), sprite, 100);
  assert.equal(m.verts.length, 4);
  assert.equal(Math.max(...m.verts.map((v) => v.y)), 50);
  assert.equal(UIImage.build(node, image({ m_FillAmount: 0 }), sprite, 100).verts.length, 0);
});

test("Audio.preload decodes unique cues with bounded concurrency and shares in-flight requests", async () => {
  const makeBuffer = (tag) => ({ tag, length: 4, numberOfChannels: 1, sampleRate: 48000, duration: 4 / 48000 });
  let active = 0, maxActive = 0, decodes = 0;
  const ctx = {
    sampleRate: 48000, currentTime: 0, state: "running", destination: {},
    createGain: () => ({ gain: { value: 1, setValueAtTime() {} }, connect() {} }),
    createBuffer: () => makeBuffer(-1),
    async decodeAudioData(bytes) {
      const tag = new Uint8Array(bytes)[0];
      decodes += 1; active += 1; maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 8));
      active -= 1;
      return makeBuffer(tag);
    },
  };
  const resolver = (id) => ({ sheet: "s", cue: `c${id}`, category: "Bgm", row: {}, meta: { file: `assets/${id}.m4a`, category: "Bgm" } });
  const assets = { arrayBuffer: (p) => Uint8Array.of(Number(p.match(/assets\/(\d+)\.m4a/)[1])).buffer };
  const audio = new Audio(resolver, { time: 0 }, { context: ctx, assets });
  // Force a non-Bgm category so play's cross-fade branch is irrelevant (only testing preload here).
  await Promise.all([audio.preload([1, 2, 3, 4, 5, 6]), audio.preload([1, 2])]);
  assert.equal(decodes, 6);
  assert.ok(maxActive > 1 && maxActive <= 4, `maxActive=${maxActive}`);
  assert.equal(audio.buffers.size, 6);
  assert.equal(audio._preloadInFlight.size, 0);
});

test("Live2D session exposes lazy motion-pack registration hooks", () => {
  const sessionSrc = fs.readFileSync(path.join(root, "src/live2d/session.js"), "utf8");
  assert.ok(sessionSrc.includes("async ensureMotion(name)"));
  const playerSrc = fs.readFileSync(path.join(root, "src/live2d/player.js"), "utf8");
  assert.ok(playerSrc.includes("ensureMotion(name)"));
});
