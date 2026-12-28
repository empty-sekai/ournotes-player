import { bindAssets, unbindAssets } from "../data/assets.js";
import { trackGL } from "../engine/gltrack.js";
import { ShaderLib } from "../engine/glsl.js";
import { PlayerLoop } from "../engine/loop.js";
import { mat4 } from "../engine/math.js";
import { UnityRandom } from "../engine/random.js";
import { GLTex } from "../engine/texture.js";
import { Live2DCharacter } from "./character.js";
import { cubismCore } from "./cubism.js";
import { Live2DClip, Live2DFadeMotion } from "./motion.js";
import { Live2DDrawing } from "./drawing.js";
import { isLegacyModel, legacyModel } from "./legacy.js";
import { modelIndex } from "./model.js";

// ModelSession: one Live2D model of the game's ADV, running idle as the story shows a character (auto eye blink,
// breath, physics, the default motion replayed, motions and expressions on request), drawn into a WebGL2 context. It
// has no DOM access: the caller owns the context and its canvas, calls step() at 30 steps per second of game time
// (ModelPlayer drives it with requestAnimationFrame) and render() / resize() as needed.
//
// Game flow reproduced:
//   load   the episode loader's LoadCharacter: Live2DCharacter.Init, Live2DCharacterController.Warmup (standby) and
//          the hide that ends it, with the player loop running (create() steps the loop until the warmup is done)
//   In     AdvInCommand (AddSpeaker) at the next frame's Update: Show with the requested motion and expression (or the
//          defaults) and fade 0, the field renderer's registration (no lighting for multiply-blend drawables,
//          brightness applied after compositing), SetIgnoreAllUpdate(false), lighting, physics and breath switches
//   frames Live2DCharacterController.OnUpdate, the Animator, OnLateUpdate and CubismModel.OnModelUpdate in Unity's
//          phase order at the ADV's 30 fps; the default motion is replayed whenever it ends (HandlingLoopMotion)
//   requests  playMotion() / setExpression() run at the next frame's Update, where the ADV runs its story commands
//          (Live2DCharacterController.PlayMotion / PlayExpression with the given fade time)
//
// Viewer choices (not the game's; docs/fidelity.md):
//   view      the model's canvas (moc3 canvas info) fitted into the drawing buffer by an orthographic camera, on a
//             transparent background; the story's stage, camera, field compositing and post-processing are not drawn
//   lighting  off (_LightingEnabled 0), as the game draws characters without Unity lighting and for an "unlit" In; the
//             main light, ambient probe and multiply texture get the neutral values below
//   return    after a motion other than the default one, the controller's next motion (NextMotionName) is the default
//             motion, so the character returns to its idle; `loop` replays the motion instead (LoopMotion)

export const MODEL_FRAME_RATE = 30;             // AdvPlayerSettings target frame rate (Application.targetFrameRate)

// neutral scene values of the Lit shader (the story's stage would provide them); unused while lighting is off
export const NEUTRAL_LIGHT = {
  _MainLightPosition: [0, 0, 1, 0],             // no visible directional light: URP's default
  _MainLightColor: [0, 0, 0, 0],
};
// ambient probe of a Flat white environment: SH(N) = 1
export const NEUTRAL_AMBIENT = {
  unity_SHAr: [0, 0, 0, 1], unity_SHAg: [0, 0, 0, 1], unity_SHAb: [0, 0, 0, 1],
  unity_SHBr: [0, 0, 0, 0], unity_SHBg: [0, 0, 0, 0], unity_SHBb: [0, 0, 0, 0], unity_SHC: [0, 0, 0, 0],
  unity_LightData: [0, 0, 0, 0],
};
export const CAMERA_NEAR = 0.3, CAMERA_FAR = 1000, CAMERA_DISTANCE = 10;   // Unity's camera defaults; camera at z = -10
const MOTION_PACK_FORMAT = "moenotes.live2d-motion-pack/1";

function motionIndexEntry(index, name) {
  if (!index) return null;
  if (index instanceof Map) return index.get(name) ?? null;
  if (Array.isArray(index)) return index.find((entry) => entry && (entry.name === name || entry.motionName === name)) ?? null;
  return typeof index === "object" && Object.hasOwn(index, name) ? index[name] : null;
}

async function gunzipMotionPack(bytes) {
  if (typeof DecompressionStream === "undefined") throw new Error("DecompressionStream(gzip) is unavailable");
  const copy = new Uint8Array(bytes.byteLength);
  copy.set(bytes);
  const stream = new Blob([copy]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

export class ModelSession {
  constructor() {
    this.disposed = false;
    this.character = null; this.drawing = null; this.loop = null; this.gl = null; this.assets = null;
    this._gl = null; this._stepping = null; this._pending = []; this._noDraw = false;
    this._motions = null; this._motionNames = null; this._motionIndex = null; this._motionBase = null;
    this._motionFetch = null; this._prefab = null; this._modelIndexDoc = null; this._motionInFlight = new Map();
    this._motionAbort = new AbortController();
    // onmotion(type, detail): "motionstart" {name, loop} when a motion starts, "motionend" {name} when one ends
    this.onmotion = null;
  }

  // opts:
  //   gl           WebGL2RenderingContext (required); used by this session alone while it lives
  //   assets       AssetStore of the model (required): model.json and the objects it names, or the files of a model
  //                manifest of format 2 (read through legacy.js; `info` is then the product form)
  //   motion, expression   shown first (default: the model's default motion / expression); loop: replay that motion
  //   physics, breath      CubismPhysicsController and the harmonic breath on (default true)
  //   seed         seed of the auto eye blink's random intervals (default: from the clock)
  //   width, height  drawing buffer size in pixels (default: the canvas size)
  //   onMotion     the `onmotion` callback, set before the model is shown (so the first motion's start is reported)
  // Resolves once the model is loaded and shown (one frame stepped after the load).
  static async create(opts = {}) {
    const s = new ModelSession();
    try {
      await s._load(opts);
    } catch (e) {
      await s.dispose().catch(() => {});
      throw e;
    }
    return s;
  }

  async _load({ gl, assets, motion = "", expression = "", loop: loopMotion = false, physics = true, breath = true, seed,
                width, height, onMotion = null, motionFetch = null, motionBase = null, assetBase = null,
                fetch: fetchOption = null, signal = null } = {}) {
    if (!gl) throw new Error("ModelSession: a WebGL2 context is required");
    if (!assets) throw new Error("ModelSession: an AssetStore is required");
    if (isLegacyModel(assets.info)) assets = legacyModel(assets);
    await cubismCore();
    bindAssets(gl, assets);
    this.gl = gl; this.assets = assets;
    this._gl = trackGL(gl);
    const model = modelIndex(assets);
    this.info = assets.info;
    this._modelIndexDoc = model;
    this._prefab = assets.hasObject(model.prefab) ? assets.objectJson(model.prefab) : assets.json(model.prefab);
    this._motionIndex = model.motionIndex ?? this._prefab.motionIndex ?? assets.info?.motionIndex ?? null;
    this._motionNames = model.motionNames ?? this._prefab.motionNames ?? null;
    this._motionFetch = motionFetch ?? fetchOption ?? globalThis.fetch.bind(globalThis);
    this._motionBase = motionBase ?? assetBase ?? model.motionBase ?? this._prefab.motionBase
      ?? assets.info?.assetBase ?? assets.info?.manifestUrl ?? null;
    if (signal?.aborted) this._motionAbort.abort(signal.reason);
    else if (signal) {
      const abort = () => this._motionAbort.abort(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
      this._removeMotionAbort = () => signal.removeEventListener("abort", abort);
    }
    this.seed = seed ?? (Date.now() >>> 0);
    const loop = this.loop = new PlayerLoop(MODEL_FRAME_RATE);
    const ch = this.character = new Live2DCharacter(assets, model, loop, { random: new UnityRandom(this.seed) });
    this._motions = [...ch.clips.keys()];
    if (motion && !ch.clips.has(motion)) await this.ensureMotion(motion);
    this.expressions = ch.expressions.map((e) => e.name);
    if (motion && !this.motions.includes(motion)) throw new Error(`${ch.name}: no motion "${motion}"`);
    if (expression && !this.expressions.includes(expression)) throw new Error(`${ch.name}: no expression "${expression}"`);
    const lib = ShaderLib.fromObjects(gl, model.shaders, assets);
    gl.frontFace(gl.CW);                          // Unity's front-face convention with its world-to-camera matrix
    this.white = GLTex.solid(gl, [255, 255, 255, 255], "white");
    const drawing = this.drawing = new Live2DDrawing(gl, lib, ch, { model, white: this.white, assets });
    await drawing.loadTextures();
    drawing.prepare();
    const c = gl.canvas;
    this._wantSize = { w: Math.max(1, Math.round(width ?? (c ? c.width : 300))),
                       h: Math.max(1, Math.round(height ?? (c ? c.height : 150))) };
    this.size = null;

    // player-loop hooks in Unity phase order; requests run in Update before the controller, as story commands do
    loop.on("update", () => {
      const p = this._pending;
      this._pending = [];
      for (const f of p) f();
      ch.update();
    });
    loop.on("animation", () => ch.animatorUpdate());
    loop.on("lateUpdate", () => ch.lateUpdate());
    loop.on("preLateEnd", () => ch.modelUpdate());
    loop.on("render", () => { if (!this._noDraw) this.render(); });

    // load: Init + Warmup (standby) + hide, with the loop running
    let done = false, error = null;
    ch.load().then(() => { done = true; }, (e) => { error = e; done = true; });
    this._noDraw = true;
    for (let n = 0; !done; n++) {
      if (n > 10 * MODEL_FRAME_RATE) throw new Error(`${ch.name}: the warmup did not finish`);
      await loop.step();
    }
    if (error) throw error;
    // motion notifications from the In on (the warmup's motions are not reported)
    this.onmotion = onMotion;
    ch.onMotion = (type, detail) => { if (this.onmotion) this.onmotion(type === "start" ? "motionstart" : "motionend", detail); };
    // In
    this._pending.push(() => {
      ch.show(motion, expression, 0);
      this._follow(motion || ch.defaultMotionName, loopMotion);
      ch.setDisableLightingForMultiplyBlendDrawables(true);     // AdvFieldRendererFeature.RegisterCharacterEntry
      ch.setUsePostCompositeBrightness(true);
      ch.setIgnoreAllUpdate(false);
      ch.setLightingEnabled(false);
      ch.setPhysicsEnabled(!!physics);
      ch.setBreathMotionEnabled(!!breath);
    });
    await loop.step();
    this._noDraw = false;
  }

  get motions() {
    const loaded = this._motions ?? (this.character?.clips ? [...this.character.clips.keys()] : []);
    const names = this._motionNames ?? this._prefab?.motionNames ?? (this._motionIndex && typeof this._motionIndex === "object" && !(this._motionIndex instanceof Map)
      ? Object.keys(this._motionIndex) : []);
    return [...new Set([...loaded, ...names])];
  }

  async ensureMotion(name) {
    const character = this.character;
    if (!name || character?.clips?.has(name) || this.disposed || !character) return;
    const index = this._getMotionIndex();
    const entry = motionIndexEntry(index, name);
    if (!entry) return;
    const existing = this._motionInFlight.get(name);
    if (existing) return existing;
    const task = this._fetchAndRegisterMotion(name, entry).finally(() => {
      if (this._motionInFlight.get(name) === task) this._motionInFlight.delete(name);
    });
    this._motionInFlight.set(name, task);
    return task;
  }

  _getMotionIndex() {
    return this._motionIndex ?? this._prefab?.motionIndex ?? this._modelIndexDoc?.motionIndex ?? this.assets?.info?.motionIndex ?? null;
  }

  async _fetchAndRegisterMotion(name, entry) {
    const asset = typeof entry === "string" ? entry : entry && (entry.asset ?? entry.url ?? entry.path);
    if (typeof asset !== "string" || !asset) throw new Error(`${this.name || "model"}: invalid motionIndex entry for "${name}"`);
    const base = this._motionBase ?? globalThis.location?.href;
    if (!base) throw new Error(`${this.name || "model"}: no base URL for motion "${name}"`);
    const url = new URL(asset, base).href;
    const response = await this._motionFetch(url, { credentials: "omit", signal: this._motionAbort.signal });
    if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
    let bytes = new Uint8Array(await response.arrayBuffer());
    if (this._motionAbort.signal.aborted) throw this._motionAbort.signal.reason ?? new DOMException("Aborted", "AbortError");
    if (bytes.length >= 2 && bytes[0] === 0x1f && bytes[1] === 0x8b) bytes = await gunzipMotionPack(bytes);
    let pack;
    try { pack = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch (error) { throw new Error(`${url}: invalid motion pack JSON`, { cause: error }); }
    if (!pack || typeof pack !== "object" || Array.isArray(pack) ||
        (pack.format !== undefined && pack.format !== MOTION_PACK_FORMAT))
      throw new Error(`${url}: unsupported motion pack format`);
    if (!this.disposed && this.character) this._registerMotionPack(name, pack);
  }

  _registerMotionPack(name, pack) {
    const character = this.character;
    const rawClip = pack.clip && typeof pack.clip === "object" && !Array.isArray(pack.clip) ? pack.clip : null;
    const fade = pack.fade && typeof pack.fade === "object" && !Array.isArray(pack.fade) ? pack.fade : null;
    if (rawClip) {
      const clipName = rawClip.name ?? rawClip.clip ?? name;
      const clipDoc = rawClip.name ? rawClip : { ...rawClip, name: clipName };
      const clipNames = Array.isArray(rawClip.bindings)
        ? rawClip.bindings.map(({ path, attribute }) => ({ path, attribute }))
        : [];
      const clip = new Live2DClip(clipDoc, clipNames, character.params);
      const instanceId = pack.instanceId ?? clip.instanceId;
      if (!character.fadeById.has(instanceId) && !fade)
        throw new Error(`${character.name}: motion pack "${name}" has no fade motion for id ${instanceId}`);
      character.clips.set(clipName, clip);
      if (clipName !== name && !character.clips.has(name)) character.clips.set(name, clip);
      if (fade && !character.fadeById.has(instanceId)) character.fadeById.set(instanceId, new Live2DFadeMotion(fade, character.params));
      if (Array.isArray(character.paramLoop?.fadeMotions) && fade &&
          !character.paramLoop.fadeMotions.some((item) => item === fade || (item.m_Name && item.m_Name === fade.m_Name)))
        character.paramLoop.fadeMotions.push(fade);
      if (this._motions && !this._motions.includes(clipName)) this._motions.push(clipName);
      return;
    }
    if (fade) {
      const instanceId = pack.instanceId ?? null;
      if (instanceId !== null && !character.fadeById.has(instanceId))
        character.fadeById.set(instanceId, new Live2DFadeMotion(fade, character.params));
      if (Array.isArray(character.paramLoop?.fadeMotions) &&
          !character.paramLoop.fadeMotions.some((item) => item === fade || (item.m_Name && item.m_Name === fade.m_Name)))
        character.paramLoop.fadeMotions.push(fade);
      return;
    }
    throw new Error(`${this.name || "model"}: motion pack "${name}" has no clip or fade data`);
  }
  // ------------------------------------------------------------------------------------------------ state
  get name() { return this.character.name; }
  get defaultMotion() { return this.character.defaultMotionName; }
  get defaultExpression() { return this.character.defaultExpressionName; }
  // the motion / expression last requested of the controller (CurrentMotionName / CurrentExpressionName)
  get motion() { return this.character.ctl.currentMotion; }
  get expression() { return this.character.ctl.currentExpression; }
  get looping() { return this.character.ctl.loopMotion; }
  // a motion other than the default one is playing (the controller's current motion has not ended); onmotion reports
  // each start and end as it happens
  get motionPlaying() { return this.character.anyMotionPlaying() && !this.character.isCurrentMotionDefault; }
  get physics() { return this.character.physicsEnabled; }
  // the model has physics (a CubismPhysicsController); without it the physics switch has no effect
  get hasPhysics() { return this.character.hasPhysics; }
  get breath() { return this.character.breathMotionEnabled; }
  // game time in seconds since the session was created
  get time() { return this.loop.time; }
  get busy() { return !!this._stepping; }

  // ------------------------------------------------------------------------------------------------ requests
  // Plays a motion (Live2DCharacterController.PlayMotion) at the next step. fade: fade-in time in seconds, -1 for the
  // motion's own (FadeInTime of its fade data); loop: replay it whenever it ends. Without loop, the default motion
  // follows it (the controller's next motion).
  playMotion(name, { fade = -1, loop = false } = {}) {
    const ch = this._need();
    if (!ch.clips.has(name)) throw new Error(`${ch.name}: no motion "${name}"`);
    const f = Number(fade);
    this._pending.push(() => { this._follow(name, loop); ch.playMotion(name, f); });
  }

  // what follows a motion when it ends (HandlingLoopMotion): the motion again (LoopMotion), else the default motion
  // (NextMotionName, its own fade-in time); the default motion itself is replayed by the controller
  _follow(name, loop) {
    const ch = this.character, c = ch.ctl, isDefault = name === ch.defaultMotionName;
    c.loopMotion = !!loop && !isDefault;
    c.nextMotion = loop || isDefault ? "" : ch.defaultMotionName;
    c.nextMotionFade = -1;
  }

  // Sets an expression (Live2DCharacterController.PlayExpression) at the next step; fade: fade-in time in seconds,
  // -1 for the expression's own.
  setExpression(name, { fade = -1 } = {}) {
    const ch = this._need();
    if (!ch.expressionIndex.has(name)) throw new Error(`${ch.name}: no expression "${name}"`);
    const f = Number(fade);
    this._pending.push(() => ch.playExpression(name, f));
  }

  setPhysics(on) { const ch = this._need(); this._pending.push(() => ch.setPhysicsEnabled(!!on)); }
  setBreath(on) { const ch = this._need(); this._pending.push(() => ch.setBreathMotionEnabled(!!on)); }

  // ------------------------------------------------------------------------------------------------ frames
  // One frame of game time (1/30 s), drawn unless draw is false. The caller paces the steps (ModelPlayer:
  // requestAnimationFrame, drawing only the last step of an animation frame). No step may start while one runs.
  async step({ draw = true } = {}) {
    if (this.disposed) throw new Error("ModelSession: disposed");
    if (this._stepping) throw new Error("ModelSession: a step is in progress");
    this._noDraw = !draw;
    this._stepping = this.loop.step();
    try { await this._stepping; } finally { this._stepping = null; this._noDraw = false; }
  }

  // Drawing buffer size in pixels, applied by the next render(): the canvas is resized and drawn in the same task.
  resize(width, height) {
    this._wantSize = { w: Math.max(1, Math.round(width)), h: Math.max(1, Math.round(height)) };
  }

  _applySize() {
    const { w, h } = this._wantSize, c = this.gl.canvas;
    if (c && (c.width !== w || c.height !== h)) { c.width = w; c.height = h; }
    this.size = { w, h };
  }

  // world-space rectangle of the model's canvas: the moc3 canvas info in model units through the model's root
  _canvasRect() {
    const cv = this.character.core.canvas, ppu = cv.PixelsPerUnit;
    const x0 = -cv.CanvasOriginX / ppu, x1 = (cv.CanvasWidth - cv.CanvasOriginX) / ppu;
    const y0 = -(cv.CanvasHeight - cv.CanvasOriginY) / ppu, y1 = cv.CanvasOriginY / ppu;
    const M = this.character.root.localToWorld();
    const p = (x, y) => [M[0] * x + M[4] * y + M[12], M[1] * x + M[5] * y + M[13]];
    const [ax, ay] = p(x0, y0), [bx, by] = p(x1, y1);
    return { x0: Math.min(ax, bx), x1: Math.max(ax, bx), y0: Math.min(ay, by), y1: Math.max(ay, by) };
  }

  // Camera globals: an orthographic camera looking along +z at the canvas rectangle, fitted into w x h (centred).
  _globals(w, h) {
    const r = this._canvasRect();
    const cx = (r.x0 + r.x1) / 2, cy = (r.y0 + r.y1) / 2;
    const aspect = w / h;
    let hh = (r.y1 - r.y0) / 2, hw = (r.x1 - r.x0) / 2;
    if (hw / hh > aspect) hh = hw / aspect; else hw = hh * aspect;
    const n = CAMERA_NEAR, f = CAMERA_FAR, d = CAMERA_DISTANCE;
    // worldToCameraMatrix of a camera at (cx, cy, -d) with no rotation (z negated), then the GL orthographic projection
    const V = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, -1, 0, -cx, -cy, -d, 1]);
    const P = new Float32Array([1 / hw, 0, 0, 0, 0, 1 / hh, 0, 0, 0, 0, -2 / (f - n), 0, 0, 0, -(f + n) / (f - n), 1]);
    const VP = mat4.mul(P, V);
    const t = this.loop.time;
    return {
      _ProjectionParams: [1, n, f, 1 / f], unity_MatrixVP: VP, unity_MatrixV: V,
      _Time: [t / 20, t, t * 2, t * 3], _GlobalMipBias: [0, 0], _ScreenParams: [w, h, 1 + 1 / w, 1 + 1 / h],
      ...NEUTRAL_LIGHT,
    };
  }

  // draws the current state: the mask texture when flagged, then the drawables in sorting order
  render() {
    if (this.disposed) return;
    this._applySize();
    const gl = this.gl, { w, h } = this.size;
    this.drawing.renderMasks();
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.viewport(0, 0, w, h);
    gl.disable(gl.SCISSOR_TEST);
    gl.colorMask(true, true, true, true);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const frame = { globals: this._globals(w, h),
                    perObject: (tr) => ({ unity_ObjectToWorld: tr.localToWorld(), ...NEUTRAL_AMBIENT }) };
    // SortingCriteria.CommonTransparent: sorting order, then back to front (every drawable at the same distance)
    // ENGINE: the renderer sort is native; sorting order first, equal distances keep the submission (Core index) order.
    const items = this.drawing.items([]).sort((a, b) => a.sortingOrder - b.sortingOrder);
    Live2DDrawing.drawItems(items, (it, prev) => ({ ...frame, prev }));
  }

  // Releases the session: waits for a step in progress, deletes the GL objects it created, releases the Cubism model
  // and drops its state. The context and its canvas stay the caller's.
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this._motionAbort.abort(new DOMException("The operation was aborted.", "AbortError"));
    this._removeMotionAbort?.();
    try { if (this._stepping) await this._stepping; } catch (_) { /* reported by step */ }
    if (this.loop) this.loop.cancelDelays();
    if (this.character) this.character.release();
    if (this.gl) {
      if (this._gl) this._gl.release();
      unbindAssets(this.gl, this.assets);
    }
    for (const k of ["character", "drawing", "loop", "_gl", "_pending"]) this[k] = null;
  }

  _need() {
    if (this.disposed || !this.character) throw new Error("ModelSession: disposed");
    return this.character;
  }
}
