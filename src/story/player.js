import { StoryControls, STORY_PLAYER_CSS } from "./controls.js";
import { fetchStoryManifest, loadStoryStore } from "./assets.js";
import { cubismCore } from "../live2d/cubism.js";
import { advScreenSize } from "./field.js";
import { parseFilmGrain, parseStoryQuality } from "./params.js";
import { STORY_FRAME_RATE, StorySession } from "./session.js";

// StoryPlayer: a StorySession on a canvas inside a host element. It creates the canvas and its WebGL2 context, keeps
// the drawing buffer at the element's size in device pixels, drives the session with requestAnimationFrame at 30 steps
// per second of game time, turns clicks on the story screen into taps, and reports its state as events. Everything it
// adds lives in one <div> appended to the host, with its styles in that div's shadow root.
//
//   const player = await StoryPlayer.create(host, { src: "stories/10462.json", lang: "en" });
//   player.play();                      // from a user gesture: audio starts with it
//
// Events (CustomEvent, `detail` as noted): progress {loaded, total} (bytes, while loading), ready, play, pause,
// line {index, lineCount, speaker, text}, log {row, speaker, text, voiceIds} (a talk log entry: Talk, Location,
// subtitles, chat; the lines before the start line too), command {index, cmd}, ended {reason}, error {error}.

// Time.maximumDeltaTime (Unity's default; the game does not set it): the game time a late animation frame catches up
// at most
const MAX_DELTA_TIME = 1 / 3;

export class StoryPlayer extends EventTarget {
  // host: an Element or a ShadowRoot. opts:
  //   src          URL of a story manifest (stories/<advId>.json), or
  //   assets       an AssetStore of the story (one language)
  //   lang         the language ("ja" "en" "zh-Hant" "zh-Hans" "ko"; default: the manifest's)
  //   auto         auto mode (default false, the game's fresh-profile preference); speed: AdvPlaybackSpeed 10
  //                (default), 15, 17, 20
  //   quality      "best" (default), "high", "middle" (the game's quality option) or a BaseQualityMode 0..4
  //   resolution   "game" (default): the drawing buffer is the screen the game renders at for the quality (the
  //                element's device pixels scaled down to 1920 pixels on the longer side at Best and High, 1440 at
  //                Middle; the browser scales it to the element); "native": the element's device pixels
  //   filmGrain    multiplier of the film grain's intensity (true: 1, the game's; default none)
  //   line         start at this line (default 0)
  //   autoplay     play as soon as the story is loaded (audio may still wait for a user gesture)
  //   controls     show the control bar (default true); uiLang: the control labels' language (default: the language
  //                the story plays in, after a language switch too)
  //   voice        false: no voices; sound: false: no Web Audio (silent, same timing); volumes {Bgm, Se, Voice, Movie}
  //                (0..1; Movie: the videos' own sound)
  //   seed         seed of UnityEngine.Random (eye blinks, pseudo lip sync)
  //   fetch, signal, pixelRatio, on {type: listener}
  static async create(host, opts = {}) {
    const p = new StoryPlayer(host, opts);
    for (const [type, fn] of Object.entries(opts.on || {})) p.addEventListener(type, fn);
    await p.load();
    return p;
  }

  constructor(host, opts = {}) {
    super();
    if (!host || typeof host.append !== "function") throw new TypeError("StoryPlayer: host must be an Element or a ShadowRoot");
    this.host = host;
    this.opts = opts;
    this.session = null;
    this.store = null;
    this.disposed = false;
    this._paused = false;
    this._auto = !!opts.auto;
    this._speed = opts.speed || 10;
    this._volumes = { Bgm: 1, Se: 1, Voice: 1, ...(opts.volumes || {}) };
    this._lang = opts.lang || null;
    this._uiLang = opts.uiLang || null;
    this._quality = parseStoryQuality(opts.quality);
    this._nativeResolution = opts.resolution === "native";
    this._clipSeek = null;
    this._abort = new AbortController();
    const doc = host.ownerDocument || document;
    const root = this.root = doc.createElement("div");
    root.className = "ournotes-story";
    root.tabIndex = 0;
    root.style.cssText = "display:block;position:relative;width:100%;height:100%;overflow:hidden;outline:none;";
    const shadow = this.shadow = root.attachShadow({ mode: "open" });
    const style = doc.createElement("style");
    style.textContent = STORY_PLAYER_CSS;
    const stage = doc.createElement("div");
    stage.className = "stage";
    const canvas = this.canvas = doc.createElement("canvas");
    canvas.className = "canvas";
    const status = this.statusEl = doc.createElement("div");
    status.className = "status";
    stage.append(canvas, status);
    shadow.append(style, stage);
    host.append(root);
    this._autoHeight = root.clientHeight === 0;
    if (this._autoHeight) root.style.aspectRatio = "13 / 6";      // a host without a height: the ADV aspect
    this.controls = opts.controls === false ? null : new StoryControls(this, { lang: opts.uiLang || opts.lang });
  }

  // Loads the story (the manifest, the files of the language) and prepares the session; resolves once it is ready.
  async load() {
    if (this._loaded) return this._loaded;
    this._loaded = (async () => {
      try {
        await this._init();
      } catch (e) {
        if (!this.disposed) { this._fail(e); await this.dispose(); }
        throw e;
      }
    })();
    return this._loaded;
  }

  async _init() {
    const o = this.opts, signal = o.signal ? anySignal([o.signal, this._abort.signal]) : this._abort.signal;
    const t = this.controls ? this.controls.t : null;
    this._status(t ? `${t.loading}…` : "loading…");
    await cubismCore();                              // a page without the Core fails before downloading the story
    if (o.assets) this.store = o.assets;
    else {
      if (o.pool != null && o.src != null) throw new Error("StoryPlayer: specify either pool or src");
      const source = o.pool != null ? { pool: o.pool, region: o.region, advId: o.advId } : o.src;
      this._manifest = await fetchStoryManifest(source, { fetch: o.fetch, signal });
      this._lang ||= this._manifest.manifest.language || (this.languages.includes("ja") ? "ja" : this.languages[0]);
      this._labels();
      this.store = await this._loadStore(this._lang, signal);
    }
    if (this.disposed) throw abortError();
    const gl = this.canvas.getContext("webgl2", { alpha: false, antialias: false, depth: false, stencil: false,
                                                  premultipliedAlpha: false, preserveDrawingBuffer: false });
    if (!gl) throw new Error("WebGL2 is not available");
    this.gl = gl;
    this._onLost = (e) => { e.preventDefault(); this._fail(new Error("the WebGL context was lost")); };
    this.canvas.addEventListener("webglcontextlost", this._onLost);
    // one AudioContext for every session of the player (a seek or a language switch starts a new session); the cues
    // are 48 kHz: at that rate they decode without resampling
    const AC = this.root.ownerDocument.defaultView.AudioContext;
    if (AC && o.sound !== false) this._audioContext = new AC({ sampleRate: 48000 });
    await this._startSession(o.line || 0, !!o.autoplay);
    this._observe();
    this._status("");
    this._drive();
    this._emit("ready");
    if (this.controls && !o.autoplay) this.controls.showStart(true);
  }

  _loadStore(lang, signal) {
    const mb = (n) => (n / 1048576).toFixed(1);
    const t = this.controls ? this.controls.t : null;
    return loadStoryStore(this.opts.src, {
      lang, fetch: this.opts.fetch, signal, manifest: this._manifest,
      onProgress: (loaded, total) => {
        this._status(`${t ? t.loading : "loading"} ${mb(loaded)} / ${mb(total)} MB`);
        this._emit("progress", { loaded, total });
      },
    });
  }

  // line: the line to start at; row: the Index of a row to start at instead (a clip seek), drawn once the caller has
  // played on to its time (draw false)
  async _startSession(line, autoplay, { row = null, draw = true } = {}) {
    const [w, h] = this._pixelSize();
    const o = this.opts;
    const session = await StorySession.create(this.gl, this.store, {
      lang: this._lang || undefined, quality: this._quality, seed: o.seed, auto: this._auto, speed: this._speed, line,
      row: row === null ? undefined : row,
      voice: o.voice, sound: this._audioContext ? undefined : false, audioContext: this._audioContext || null, autoplay,
      width: w, height: h, filmGrain: parseFilmGrain(o.filmGrain),
      onCommand: (c) => this._emit("command", { index: c.i, cmd: c.cmd }),
      onLine: (e) => { this._emit("line", { index: e.index, lineCount: session.lineCount, speaker: e.speaker, text: e.text });
                       this._sync(); },
      onLog: (e) => this._emit("log", e),
      onEnded: (e) => { this._emit("ended", e); this._sync(); },
    });
    if (this.disposed) { await session.dispose(); throw abortError(); }
    this.session = session;
    this._lang = session.lang;
    this._startLine = row === null ? Math.max(0, Math.min(line, session.lineCount - 1)) : Math.max(0, session.line);
    if (this._paused && session.setPaused) session.setPaused(true);          // its videos wait for the play
    for (const [cat, v] of Object.entries(this._volumes)) session.setVolume(cat, v);
    session.resize(w, h);
    if (draw) session.render();
    this._labels();
    this._sync();
  }

  // the control labels: the host's language, else the one the story plays in (known from the manifest on)
  _labels() {
    const lang = this._uiLang || this._lang || (this._manifest ? this._manifest.manifest.language : null);
    if (this.controls && lang) this.controls.setLanguage(lang);
  }

  // ------------------------------------------------------------------------------------------------ public API
  get line() { return this.session ? this.session.line : -1; }
  get lineCount() { return this.session ? this.session.lineCount : 0; }
  get speaker() { return this.session ? this.session.speaker : ""; }
  get text() { return this.session ? this.session.text : ""; }
  get auto() { return this._auto; }
  get speed() { return this._speed; }
  get paused() { return this._paused; }
  get ended() { return !!this.session && this.session.ended; }
  get lang() { return this._lang; }
  get languages() {
    if (!this._manifest) return [this._lang].filter(Boolean);
    return Object.keys(this._manifest.story.parts?.ui ?? this._manifest.manifest.languages);
  }
  get info() { return this.store ? this.store.info : null; }
  // while a seek within a clip runs, the position it goes to
  get video() {
    const j = this._clipSeek;
    if (j) return { kind: "clip", time: j.target, duration: j.duration, row: j.row, seekable: true };
    return (this.session && this.session.video) || null;
  }

  // starts the episode (the first call; call it from a user gesture so that audio may start) or resumes it
  play() {
    const s = this._need();
    if (s.audio && s.audio.resume) s.audio.resume().catch(() => {});
    if (this.controls) this.controls.showStart(false);
    if (!s.started) s.play();
    if (this._paused) {
      this._paused = false;
      if (s.audio && s.audio.resume) s.audio.resume().catch(() => {});
      if (s.setPaused) s.setPaused(false);
      if (this._idle && this._running && !this._replacing) this._drive();   // the frame loop rested while paused
    }
    this._emit("play");
    this._sync();
  }

  // stops the frames (the player's pause; the game has none): game time, sound and the videos stop together
  pause() {
    if (this._paused) return;
    this._paused = true;
    const s = this.session;
    if (s && s.audio && s.audio.suspend) s.audio.suspend().catch(() => {});
    if (s && s.setPaused) s.setPaused(true);
    this._emit("pause");
    this._sync();
  }

  // a tap on the story screen (AdvPlayerUIEventHandler.OnNextButtonTapped); before the first play it starts it
  next() {
    const s = this._need();
    if (!s.started) { this.play(); return; }
    s.tap();
  }

  // the story menu's Auto button: turning auto off at a speed other than x1 resets the speed to x1
  setAuto(on) {
    this._auto = !!on;
    if (this.session) { this.session.setAuto(this._auto); this._speed = this.session.speed; }
    this._sync();
  }

  // the story menu's Fast-forward button, set to AdvPlaybackSpeed 10, 15, 17 or 20: a speed other than x1 turns auto
  // on, x1 brings the player's auto choice back
  setSpeed(speed) {
    const v = Number(speed);
    if (![10, 15, 17, 20].includes(v)) throw new RangeError(`speed ${speed}: one of 10, 15, 17, 20`);
    this._speed = v;
    if (this.session) { this.session.setSpeed(v); this._auto = this.session.isAuto; }
    this._sync();
  }

  // the game's Skip: the playback stops, the finalize rows are not played
  skip() { this._need().skip(); }

  // category "Bgm" | "Se" | "Voice" (the app's options) | "Movie" (the videos' own sound), v 0..1 (not a number: 0)
  setVolume(category, v) {
    this._volumes[category] = Math.min(1, Math.max(0, Number(v) || 0));
    if (this.session) this.session.setVolume(category, this._volumes[category]);
    this._sync();
  }

  // restarts the episode at line i with the game's shortcut (the rows before it run instantly)
  async seekToLine(i) {
    this._need();
    const n = this.session.lineCount, line = Math.max(0, Math.min(Math.trunc(i), n - 1));
    const playing = this.session.started;
    this._stopClipSeek();
    await this._replace(async () => this._startSession(line, playing));
  }

  // moves the playing video to `sec` seconds of it (the player's own seek, as its pause) -> false when no video can be
  // seeked now (`video.seekable`). A movie moves in place. A clip plays on without drawing until it is at `sec`
  // (StorySession.fastForwardClip), so that the rows under it are where they would be: forward from where the session
  // is, backward in a new session started at the clip's row. A seek asked for meanwhile moves the target (one behind
  // the time reached starts over), and the promise of the first resolves when the last is done.
  async seekVideo(sec) {
    const job = this._clipSeek;
    if (job) { job.target = Math.min(Math.max(0, Number(sec) || 0), job.duration); return job.done; }
    const s = this._need(), pos = s.video;
    if (pos && pos.seekable && pos.kind === "clip") return this._seekClip(pos, sec);
    if (typeof s.seekVideo !== "function" || !await s.seekVideo(sec)) return false;
    if (this._paused && this.session === s && !s.busy) s.render();           // no step follows while paused: draw now
    return true;
  }

  _seekClip(pos, sec) {
    const job = this._clipSeek = { target: Math.min(Math.max(0, Number(sec) || 0), pos.duration), duration: pos.duration,
                                   row: pos.row, stop: false, done: null };
    this._sync();
    job.done = (async () => {
      try {
        for (let back = true, restart = false; back && !job.stop; restart = true) {
          back = false;
          await this._exclusive(async () => {
            // the session playing the clip goes on from its time; a seek behind it starts again at the clip's row
            const at = this.session && this.session.video;
            if (restart || !at || at.kind !== "clip" || at.row !== job.row || !at.seekable || job.target < at.time - 1e-6)
              await this._swap(() => this._startSession(0, false, { row: job.row, draw: false }));
            const s = this.session;
            ({ back } = await s.fastForwardClip(() => job.target, { row: job.row, paused: () => this._paused }));
            if (this.session === s) s.render();
          });
        }
        return true;
      } finally { this._clipSeek = null; this._sync(); }
    })();
    return job.done;
  }

  // a seek to a line or a language switch ends a seek within a clip (after the replacement running)
  _stopClipSeek() { if (this._clipSeek) this._clipSeek.stop = true; }

  // the control labels' language (null: the one the story plays in)
  setUiLanguage(lang) { this._uiLang = lang || null; this._labels(); }

  // loads another language of the story and restarts at the current line (the session's start line while the
  // shortcut to it has not shown it yet: a seek before the first play)
  async setLanguage(lang) {
    if (lang === this._lang) return;
    if (!this._manifest) throw new Error("StoryPlayer: setLanguage needs a story manifest (src)");
    const store = await this._loadStore(lang, this._abort.signal);
    const line = Math.max(0, this._startLine || 0, this.line), playing = this.session && this.session.started;
    this._stopClipSeek();
    await this._replace(async () => { this.store = store; this._lang = lang; await this._startSession(line, playing); });
    this._status("");
  }

  // replaces the session (fn starts the new one)
  _replace(fn) { return this._exclusive(() => this._swap(fn)); }

  // one change of the session at a time (a replacement, a seek within a clip): a later one waits for the one running;
  // the frame loop stops meanwhile, after the step it may be in
  async _exclusive(fn) {
    const prev = this._replacing;
    const run = this._replacing = (async () => {
      if (prev) await prev.catch(() => {});
      this._running = false;
      if (this._raf) cancelAnimationFrame(this._raf);
      const s = this.session;
      if (s && s.busy) { try { await s._stepping; } catch (_) { /* reported */ } }
      try { await fn(); } catch (e) { this._fail(e); throw e; }
      this._drive();
    })();
    try { await run; } finally { if (this._replacing === run) this._replacing = null; }
  }

  async _swap(fn) {
    const old = this.session;
    this.session = null;
    this._sync();
    if (old) await old.dispose();
    await fn();
  }

  // stops the player and removes it from the host; the WebGL context is released
  async dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this._running = false;
    this._abort.abort();
    if (this._raf) cancelAnimationFrame(this._raf);
    if (this._ro) this._ro.disconnect();
    if (this.controls) this.controls.dispose();
    if (this.session) await this.session.dispose();
    if (this._audioContext && this._audioContext.close) this._audioContext.close().catch(() => {});
    if (this.gl) {
      this.canvas.removeEventListener("webglcontextlost", this._onLost);
      const lose = this.gl.getExtension("WEBGL_lose_context");
      if (lose && lose.loseContext) lose.loseContext();
    }
    this.root.remove();
    this.session = null; this.gl = null;
  }

  // ------------------------------------------------------------------------------------------------ internals
  _need() {
    if (!this.session) throw new Error(this.disposed ? "StoryPlayer: disposed" : "StoryPlayer: not ready");
    return this.session;
  }

  _emit(type, detail = null) { this.dispatchEvent(new CustomEvent(type, { detail })); }
  _sync() { if (this.controls) this.controls.update(); }

  _status(msg) { this.statusEl.textContent = msg; this.statusEl.hidden = !msg; }

  _fail(e) {
    this._running = false;
    const t = this.controls ? this.controls.t : null;
    this._status(`${t ? t.error : "error"}: ${e && e.message ? e.message : e}`);
    this._emit("error", { error: e });
  }

  // the drawing buffer size: the canvas in device pixels (pixelRatio: that many per CSS pixel), capped at the game's
  // screen for the quality unless the resolution is "native"
  _pixelSize(entry = null) {
    const [w, h] = this._devicePixels(entry);
    return this._nativeResolution ? [w, h] : advScreenSize(w, h, this._quality);
  }

  _devicePixels(entry) {
    const dpr = this.opts.pixelRatio || this.root.ownerDocument.defaultView.devicePixelRatio || 1;
    if (entry && entry.devicePixelContentBoxSize && !this.opts.pixelRatio) {
      const b = entry.devicePixelContentBoxSize[0];
      return [Math.max(1, b.inlineSize), Math.max(1, b.blockSize)];
    }
    const r = entry ? entry.contentRect : this.canvas.getBoundingClientRect();
    return [Math.max(1, Math.round(r.width * dpr)), Math.max(1, Math.round(r.height * dpr))];
  }

  _observe() {
    const Ro = this.root.ownerDocument.defaultView.ResizeObserver;
    if (!Ro) return;
    this._ro = new Ro((entries) => {
      const s = this.session;
      if (!s || this.disposed) return;
      const [w, h] = this._pixelSize(entries[entries.length - 1]);
      s.resize(w, h);
      if (this._paused && !s.busy) s.render();                  // no step follows while paused: draw now
    });
    try { this._ro.observe(this.canvas, { box: "device-pixel-content-box" }); } catch (_) { this._ro.observe(this.canvas); }
  }

  // requestAnimationFrame paces the session; every step advances one frame of game time (1/30 s). An animation frame
  // runs the steps that are due (up to MAX_DELTA_TIME of game time, drawing only the last), so game time keeps real
  // time on any display rate and through a late frame, as the game's does.
  // While paused no frame is requested (play() starts the loop again); a resize or a video seek draws meanwhile.
  _drive() {
    const dt = 1 / STORY_FRAME_RATE;
    let acc = 0, last = performance.now();
    this._running = true;
    this._idle = false;
    const tick = async (now) => {
      const s = this.session;
      if (!this._running || this.disposed || !s) return;
      if (this._paused) { this._raf = 0; this._idle = true; return; }
      acc = Math.min(acc + (now - last) / 1000, MAX_DELTA_TIME);
      last = now;
      let n = 0;
      try {
        while (acc >= dt && this._running && !this._paused && !this.disposed && this.session === s) {
          acc -= dt; n++;
          await s.step({ draw: !(acc >= dt) });                     // a further step follows: no draw for this one
        }
      } catch (e) { if (!this.disposed && this.session === s) this._fail(e); return; }
      if (!this._running || this.disposed || this.session !== s) return;
      if (n && this.controls) this.controls.tick();
      this._raf = requestAnimationFrame(tick);
    };
    this._raf = requestAnimationFrame(tick);
  }
}

const abortError = () => new DOMException("the player was disposed", "AbortError");

const anySignal = (signals) => {
  if (AbortSignal.any) return AbortSignal.any(signals);
  const c = new AbortController();
  for (const s of signals) {
    if (s.aborted) { c.abort(s.reason); break; }
    s.addEventListener("abort", () => c.abort(s.reason), { once: true });
  }
  return c.signal;
};
