// Audio: sound playback with the game's SoundManager semantics over decoded CRI cues
// and SoundCategoryVolumes (the CRI category volumes).
//
// A master sound id resolves to {sheet, cue, category, row, meta} through the resolver
// passed to the constructor (LiveSoundManager: the sounds of live-audio.json; a story: Audio.episodeResolver over
// the episode's -Sound / -SoundCueSheet rows). The row is a MasterSound record ({_category, _soundCueSheetID,
// _cueName, ...}).
// Fades are linear on the source volume and advanced once per
// frame from the player loop's time (SoundPlayer.UpdateSound / UpdateFade). A playback speed other than 1 plays the
// cue time-stretched (timestretch.js; the pitch is kept).
// Category bus gains are SoundVolumeSettings.DefaultVolume x option volume
// (Bgm 0.7, Se 1.0, Voice 1.0 with default options).
// The sound of a story video has a bus of its own outside the categories (connectMedia, movie volume below).
// A fast-forward of the host's (setFastForward) mutes the output and ends each sound by the game time played.

import { timeStretch } from "./timestretch.js";

export const SOUND_CATEGORY = { Bgm: 0, Se: 1, Voice: 2, NotesSe: 3, All: 9999 };

// Sample frames at another sample rate. The cue data counts frames at the waveform's own rate (48 kHz in the data);
// decodeAudioData resamples to the AudioContext's rate, so n frames at `from` are n x to / from frames of the decoded
// buffer (rounded by `round`). At equal rates the count is n itself. Times in seconds (loop points, start offsets, the
// audio-synced time) do not depend on the rate.
export const framesAt = (n, from, to, round = Math.round) => (from === to ? n : round(n * to / from));
export const SOUND_CATEGORY_NAME = { 0: "Bgm", 1: "Se", 2: "Voice" };        // SoundCategory enum names
export const SOUND_BUS_GAIN = { 0: 0.7, 1: 1.0, 2: 1.0 };

// The bus of a cue. ENGINE: the game never attaches a category to a sound (SoundCache.CreateSoundSource and
// SoundPlayer.Play call no CriAtomExPlayer.SetCategory), so the CRI category volumes reach a cue through the
// categories its sheet puts it in (cues.json `categories`: the CRI category names of the cue in the ACB), whatever
// category its -Sound row names. The row's category decides which sounds StopAll and the BGM crossfade reach
// (SoundInfo.Category). A cue without categories plays on its row's.
export const busOf = (meta, category) => {
  for (const name of (meta && meta.categories) || [])
    for (const k of Object.keys(SOUND_CATEGORY_NAME)) if (SOUND_CATEGORY_NAME[k] === name) return Number(k);
  return category;
};

// Fwk.Sound.SoundVolume over the CRI category volumes. SoundVolumeSettings gives each category name its
// DefaultVolume; SoundManager.Boot calls ChangeVolume("All", 1.0), so every category starts at DefaultVolume.
//   ChangeVolume: "All" (SoundCategoryNames.All) -> ChangeVolumeAll (every settings entry);
//     a settings name (exact, case-sensitive dictionary lookup, SoundVolumeSettings.Get) ->
//     CriAtomExCategory.SetVolume(name, DefaultVolume x v); any other name -> LogWarning, no change.
//   GetVolume = CriAtomExCategory.GetVolume(name): the category's current volume, i.e. DefaultVolume x v.
//   RestoreVolume = ChangeVolume(name, 1).
// ENGINE: CriAtomExCategory keeps its volumes in the native CRI library; GetVolume returns the float last set.
// The bus of a category plays at category volume x the option volume ("<Cat>Config", 1.0 with default options).
// ENGINE: CRI combines the category and option volumes natively; they are multiplied here.
//   ChangeConfigVolume (the app's volume options): "All" -> every settings name's "<name>Config" = DefaultVolume x v;
//     any other name -> CriAtomExCategory.SetVolume(name + "Config", v); RestoreConfigVolume = ChangeConfigVolume(1).
export const SOUND_VOLUME_SETTINGS = { Bgm: 0.7, Se: 1.0, Voice: 1.0, LiveBgm: 1.0, LiveSe: 1.0, LiveNotesSe: 1.0, LiveVoice: 1.0 };
export class SoundCategoryVolumes {
  constructor(onChange) {
    this.onChange = onChange;               // (name, volume) after a CRI category volume changed
    this.volumes = {};
    for (const [name, d] of Object.entries(SOUND_VOLUME_SETTINGS)) this.volumes[name] = Math.fround(d);
  }

  // an unknown name has no managed value (the native getter's result for it is unknown): NaN; its only
  // caller (the SoundVolume fade) hands it back to change(), which ignores unknown names
  get(name) { return Object.prototype.hasOwnProperty.call(this.volumes, name) ? this.volumes[name] : NaN; }

  change(name, v) {
    if (name === "All") { for (const n of Object.keys(SOUND_VOLUME_SETTINGS)) this._set(n, v); return; }
    if (!Object.prototype.hasOwnProperty.call(SOUND_VOLUME_SETTINGS, name)) {
      console.warn(`Sound category ${name} not found in settings`);
      return;
    }
    this._set(name, v);
  }

  _set(name, v) {
    this.volumes[name] = Math.fround(Math.fround(SOUND_VOLUME_SETTINGS[name]) * Math.fround(v));
    if (this.onChange) this.onChange(name, this.volumes[name]);
  }
};

// the meta of a cue the sheet lacks: no file, no samples
export const MISSING_CUE = Object.freeze({ file: null, sampleRate: 48000, channels: 1, samples: 0, missing: true });

export class Audio {
  constructor(resolve, loop, { context = null, assets = null } = {}) {
    this.ownsContext = !context;
    this.assets = assets;
    // the cues are 48 kHz: an own context at that rate decodes without resampling; a given context may run at any rate
    this.ctx = context || new AudioContext({ sampleRate: 48000 });
    this.resolve = resolve;
    this.loop = loop;
    this.buffers = new Map();
    this._preloadInFlight = new Map();     // cue key -> in-flight preload promise (shared across concurrent preload calls)
    this.master = this.ctx.createGain();     // every bus; muted during a fast-forward
    this.master.connect(this.ctx.destination);
    this.buses = {};
    for (const [cat, g] of Object.entries(SOUND_BUS_GAIN)) {
      const n = this.ctx.createGain();
      n.gain.value = g;
      n.connect(this.master);
      this.buses[cat] = n;
    }
    this.nextId = 1;
    this.playing = new Map();         // uniqueSoundId -> info
    this.lastBgmOrSeFrame = -1;
    this.configVolumes = {};                 // "<name>Config" (the option volumes), 1.0 with default options
    for (const name of Object.keys(SOUND_VOLUME_SETTINGS)) this.configVolumes[name] = 1;
    this.stretched = new Map();              // time-stretched buffers by cue and speed
    this.categoryVolumes = new SoundCategoryVolumes((name) => this._applyBus(name));
    this.movieVolume = 1;
    this.movieBus = this.ctx.createGain();
    this.movieBus.connect(this.master);
    this.fastForward = false;
  }

  // The host's fast-forward (a seek within a clip: frames of game time run faster than real time): the output is
  // muted and a sound ends when its length has passed in game time, not on the audio clock. Turned off, every sound
  // still playing restarts at the position the game time has reached (past its end: it ends), and the output is heard.
  setFastForward(on) {
    if (!!on === this.fastForward) return;
    this.fastForward = !!on;
    if (!on) this._resync();
    this.master.gain.setValueAtTime(on ? 0 : 1, this.ctx.currentTime);
  }

  _resync() {
    const t = this.loop.time, ctx = this.ctx;
    for (const i of [...this.playing.values()]) {
      if (!i.src || i.stopped) continue;
      const buf = i.playBuf, old = i.src;
      let at = i.bufStart + (t - i.gameStart);                // seconds into the buffer played
      if (old.loop) {
        const ls = old.loopStart || 0, le = old.loopEnd || buf.duration;
        if (at >= le && le > ls) at = ls + ((at - ls) % (le - ls));
      } else if (at >= buf.duration) { this._kill(i); continue; }
      const src = ctx.createBufferSource();
      src.buffer = buf; src.loop = old.loop; src.loopStart = old.loopStart; src.loopEnd = old.loopEnd;
      src.connect(i.gain);
      src.onended = () => { i.finished = true; };
      old.onended = null;
      try { old.stop(); } catch (_) { /* already ended */ }
      i.finished = false;
      i.startCtx = ctx.currentTime;
      src.start(i.startCtx, at);
      i.src = src;
      i.startOffsetSec = at * (i.rate || 1);                   // the cue's own seconds (a stretched buffer runs 1 / rate)
      i.startSample = Math.round(i.startOffsetSec * i.meta.sampleRate);
      i.playStart = Math.round(at * buf.sampleRate);
    }
  }

  // The movie sound volume (Fwk.Local.LocalDataBase.MovieSoundVolume through GameConfig.SetMovieSoundVolume ->
  // VideoManager.ChangeVolume, every playing video's CriMana.Player.SetVolume; a video prepared later takes it too,
  // AdvPlaybackSession.GetMovieSoundVolume). 1.0 by default (GameConfigDataModel's initial value); no volume option of
  // the app changes it, and no category (Bgm, Se, Voice) applies to it.
  setMovieVolume(v) {
    this.movieVolume = Math.min(1, Math.max(0, Number(v) || 0));
    this.movieBus.gain.setValueAtTime(this.movieVolume, this.ctx.currentTime);
  }

  // The sound of a story video (the USM's audio track, which CriMana plays through its own AtomEx player in the
  // advanced audio mode) on the movie bus: an HTMLMediaElement of this document -> { disconnect() }
  connectMedia(el) {
    const node = this.ctx.createMediaElementSource(el);
    node.connect(this.movieBus);
    return { disconnect() { node.disconnect(); } };
  }

  // the bus of a category at its category volume x its option volume
  _applyBus(name) {
    const cat = Object.keys(SOUND_CATEGORY_NAME).find((k) => SOUND_CATEGORY_NAME[k] === name);
    if (cat === undefined || !this.buses[cat]) return;
    const c = this.configVolumes[name];
    const v = this.categoryVolumes.get(name);
    this.buses[cat].gain.setValueAtTime(c === 1 ? v : Math.fround(v * c), this.ctx.currentTime);
  }

  // SoundVolume.ChangeConfigVolume / GetConfigVolume / RestoreConfigVolume (the app's Bgm / Se / Voice options)
  setOptionVolume(name, v) {
    const f = Math.fround;
    if (name === "All") {
      for (const n of Object.keys(SOUND_VOLUME_SETTINGS)) {
        this.configVolumes[n] = f(f(SOUND_VOLUME_SETTINGS[n]) * f(v));
        this._applyBus(n);
      }
      return;
    }
    if (!Object.prototype.hasOwnProperty.call(SOUND_VOLUME_SETTINGS, name)) {
      console.warn(`Sound category ${name}Config not found`);
      return;
    }
    this.configVolumes[name] = f(v);
    this._applyBus(name);
  }

  getOptionVolume(name) {
    return Object.prototype.hasOwnProperty.call(this.configVolumes, name) ? this.configVolumes[name] : NaN;
  }

  restoreOptionVolume(name) { this.setOptionVolume(name, 1); }

  // ISoundVolumeManager slots 0 / 1 / 2 (SoundManager.GetVolume, ChangeVolume, RestoreVolume)
  getVolume(name) { return this.categoryVolumes.get(name); }
  changeVolume(name, v) { this.categoryVolumes.change(name, v); }
  restoreVolume(name) { this.categoryVolumes.change(name, 1); }

  async resume() {
    if (this.ctx.state === "running") return;
    await this.ctx.resume();
    this.resumedAt = performance.now();        // output timestamps taken before this are stale (see syncedTime)
  }

  // AudioContext.suspend: every source and the context clock stop together (the player's pause)
  async suspend() { if (this.ctx.state === "running") await this.ctx.suspend(); }

  // The resolver of a story episode: sound id -> its -Sound row (episode.sounds) -> the row's -SoundCueSheet row
  // (episode.cuesheets), with cue metadata and a product-relative waveform path from StoryData.
  static episodeResolver(episode, data) {
    return (soundId) => {
      const s = episode.sounds[String(soundId)];
      if (!s) throw new Error(`sound ${soundId} not in the episode's -Sound rows`);
      const sheet = episode.cuesheets[String(s._soundCueSheetID)];
      if (!sheet) throw new Error(`cue sheet ${s._soundCueSheetID} not in the episode's -SoundCueSheet rows`);
      return { sheet: sheet._cueSheetName, cue: s._cueName, category: s._category, row: s,
               meta: data.cues(sheet._cueSheetName)[s._cueName] };
    };
  }

  cueOf(soundId) {
    const c = this.resolve(soundId);
    if (c.row._isRandomPitch) throw new Error(`${c.cue}: random pitch not implemented`);
    return c;
  }

  async preload(soundIds) {
    const seen = new Set(), items = [];
    for (const id of soundIds) {
      const c = this.cueOf(id), key = `${c.sheet}/${c.cue}`;
      if (!seen.has(key)) { seen.add(key); items.push({ key, c }); }
    }
    const jobs = [], waits = [];
    for (const { key, c } of items) {
      const existing = this._preloadInFlight.get(key);
      if (existing) { waits.push(existing); continue; }
      if (this.buffers.has(key)) continue;
      let start;
      const gate = new Promise((resolve) => { start = resolve; });
      const promise = gate.then(async () => {
        const meta = c.meta;
        if (!meta) {
          // a sound row whose cue the sheet does not hold (a line listed with a voice that was never shipped): it
          // plays as an empty sound, so the line runs on and the rest of the episode is not held back
          console.warn(`cue ${c.cue} is not in cue sheet ${c.sheet}; it plays as silence`);
          const rate = this.ctx.sampleRate;
          return { buf: this.ctx.createBuffer(1, 1, rate), meta: { ...MISSING_CUE, sampleRate: rate } };
        }
        // decoded at the context's rate; the loop points below are converted to seconds with the cue's own rate
        const buf = await this.ctx.decodeAudioData(this.assets.arrayBuffer(meta.file));
        return { buf, meta };
      }).then((entry) => { this.buffers.set(key, entry); });
      this._preloadInFlight.set(key, promise);
      jobs.push({ key, promise, start });
    }
    let next = 0;
    const worker = async () => {
      while (next < jobs.length) {
        const job = jobs[next++];
        job.start();
        await job.promise;
      }
    };
    try {
      const results = await Promise.allSettled([
        ...Array.from({ length: Math.min(4, jobs.length) }, worker),
        ...waits,
      ]);
      const failed = results.find((r) => r.status === "rejected");
      if (failed) throw failed.reason;
    } finally {
      for (const { key, promise } of jobs) {
        if (this._preloadInFlight.get(key) === promise) this._preloadInFlight.delete(key);
      }
    }
  }

  // SoundPlayer.Play; returns the unique sound id (synchronous)
  play(soundId, { isAutoCrossFade = false, crossFade = 0.3, startSec = 0, speed = 1, onPlayStart = null, loop = false,
                  forceFadeIn = false, volume = 1 } = {}) {
    const c = this.cueOf(soundId);
    const entry = this.buffers.get(`${c.sheet}/${c.cue}`);
    if (!entry) throw new Error(`cue ${c.cue} not preloaded`);
    const rate = playbackSpeed(speed);
    if (isAutoCrossFade && c.category === SOUND_CATEGORY.Bgm) {
      forceFadeIn = true;
      for (const i of [...this.playing.values()]) if (i.category === SOUND_CATEGORY.Bgm) this._stopInfo(i, true, crossFade);
    }
    const bus = this.buses[busOf(entry.meta, c.category)];
    if (!bus) throw new Error(`sound category ${c.category}`);
    const info = { id: this.nextId++, soundId, category: c.category, cue: c, meta: entry.meta, buf: entry.buf,
                   fade: 0, fadeStart: 0, fadeDur: 0, finished: false, stopped: false, onFinished: [],
                   gain: this.ctx.createGain(), src: null, startCtx: 0, startSample: 0, startOffsetSec: 0,
                   rate, playBuf: entry.buf, playStart: 0 };
    if (crossFade > 0 && forceFadeIn) { info.fade = 1; info.fadeStart = this.loop.time; info.fadeDur = crossFade; }
    if (onPlayStart) onPlayStart(info);
    // SoundInfo.Play -> ChangeVolume(volume) -> SoundSource.Play(start ms truncated)
    const src = this.ctx.createBufferSource();
    if (rate !== 1) {
      if (loop) throw new Error(`${c.cue}: a looped cue at playback speed ${speed} is not implemented`);
      info.playBuf = this._stretched(`${c.sheet}/${c.cue}`, entry.buf, rate);
    }
    src.buffer = info.playBuf;
    if (loop) {                         // FORCE_LOOP: the waveform's loop region, else the whole waveform
      src.loop = true;
      if (entry.meta.loopStart != null) {
        src.loopStart = entry.meta.loopStart / entry.meta.sampleRate;
        src.loopEnd = entry.meta.loopEnd / entry.meta.sampleRate;
      }
    }
    info.gain.gain.value = volume;
    src.connect(info.gain).connect(bus);
    src.onended = () => { info.finished = true; };
    const start = Math.trunc(startSec * 1000) / 1000;
    info.startCtx = this.ctx.currentTime;
    info.gameStart = this.loop.time;                         // game time of the start, and the buffer position then
    info.bufStart = rate === 1 ? start : start / rate;
    info.length = loop ? Infinity : info.playBuf.duration - info.bufStart;
    info.startSample = Math.round(start * entry.meta.sampleRate);   // in frames at the cue's own rate
    info.startOffsetSec = start;
    // the position in the buffer played (a time-stretched buffer runs 1 / rate as long)
    info.playStart = rate === 1 ? framesAt(info.startSample, entry.meta.sampleRate, entry.buf.sampleRate)
      : Math.round((start / rate) * info.playBuf.sampleRate);
    src.start(info.startCtx, rate === 1 ? start : start / rate);
    info.src = src;
    this.playing.set(info.id, info);
    return info.id;
  }

  // the cue's buffer time-stretched to a playback speed (made once per cue and speed)
  _stretched(key, buf, rate) {
    const k = `${key}@${rate}`;
    let b = this.stretched.get(k);
    if (b) return b;
    const chs = [];
    for (let i = 0; i < buf.numberOfChannels; i++) chs.push(buf.getChannelData(i));
    const out = timeStretch(chs, buf.sampleRate, rate);
    b = this.ctx.createBuffer(buf.numberOfChannels, Math.max(1, out[0].length), buf.sampleRate);
    out.forEach((x, i) => b.copyToChannel(x, i));
    this.stretched.set(k, b);
    return b;
  }

  get(id) { return this.playing.get(id) || null; }

  // CriAtomExPlayback.GetTimeSyncedWithAudio (seconds): the playback position of the sample being output now.
  // ENGINE: CRI's audio-synced timer is native; the AudioContext output timestamp stands in for it.
  // getOutputTimestamp gives the context time at the output, extrapolated to now on the performance clock, so the
  // position includes the output latency as a device-synced timer does. Before the first sample is output it is < 0.
  // After a resume the timestamp keeps its pre-suspension performanceTime until the context outputs again; such a
  // timestamp is not extrapolated. i.rate: the source's playbackRate (playback speed; 1 otherwise).
  syncedTime(id) {
    const i = this.playing.get(id);
    if (!i) return null;
    const ts = this.ctx.getOutputTimestamp();
    const fresh = !(this.resumedAt > ts.performanceTime);
    const ct = ts.contextTime + (fresh ? Math.max(0, performance.now() - ts.performanceTime) / 1000 : 0);
    return i.startOffsetSec + (ct - i.startCtx) * (i.rate || 1);
  }
  // (in a fast-forward: until its length has passed in game time, as the audio clock would have ended it)
  isPlaying(id) {
    const i = this.playing.get(id);
    return !!i && (this.fastForward ? this.loop.time - i.gameStart < i.length : !i.finished);
  }

  // ISoundInfo.RegisterPlayFinishedFunction / IsPlayFinished as a promise
  whenFinished(info) { return info.stopped ? Promise.resolve() : new Promise((res) => info.onFinished.push(res)); }

  _stopInfo(info, fadeOut, dur) {       // StopSound
    if (fadeOut && dur > 0) { info.fade = 2; info.fadeStart = this.loop.time; info.fadeDur = dur; return; }
    this._kill(info);
  }

  _kill(info) {
    if (info.stopped) return;
    info.stopped = true;
    try { info.src.stop(); } catch (_) { /* already ended */ }
    this.playing.delete(info.id);
    for (const fn of info.onFinished) fn();
  }

  stop(id, fadeOut = false, dur = 0.3) { const i = this.playing.get(id); if (i) this._stopInfo(i, fadeOut, dur); }

  stopAll(category, fadeOut = false, dur = 0.3) {
    for (const i of [...this.playing.values()])
      if (category === SOUND_CATEGORY.All || i.category === category) this._stopInfo(i, fadeOut, dur);
  }

  // SoundPlayer.UpdateSound / UpdateFade, once per frame (Update phase)
  update() {
    const t = this.loop.time;
    for (const i of [...this.playing.values()]) {
      if (this.fastForward ? t - i.gameStart >= i.length : i.finished) { this._kill(i); continue; }
      if (i.fade === 2) {
        const v = 1 - (t - i.fadeStart) / i.fadeDur;
        if (v <= 0) { this._kill(i); continue; }
        i.gain.gain.setValueAtTime(v, this.ctx.currentTime);
      } else if (i.fade === 1) {
        let v = (t - i.fadeStart) / i.fadeDur;
        if (v >= 1) { v = 1; i.fade = 0; }
        i.gain.gain.setValueAtTime(v, this.ctx.currentTime);
      }
    }
  }

  // The PCM of a playing cue for lip-sync analysis (Live2DMotionSyncCriAudioInput, ListeningChannel 0): pull() returns
  // the channel-0 samples of the buffer played (time-stretched at a playback speed) since the previous pull, on the
  // AudioContext clock (the first pull after the start begins at the play position); sampleRate is the buffer's rate
  // (the context's). A source made in onPlayStart comes before the cue starts: nothing has been output until then, and
  // the buffer and the start position are read once the cue has started.
  pcmSource(info) {
    const ctx = this.ctx;
    let last = null;
    // the channel-0 data of the buffer played, the frame the play starts at and the frame output up to now; null
    // before the start
    const at = () => {
      if (!info.src) return null;
      const buf = info.playBuf || info.buf, data = buf.getChannelData(0), sr = buf.sampleRate;
      const start = info.playBuf ? info.playStart : framesAt(info.startSample, info.meta.sampleRate, sr);
      return { data, start, cur: Math.min(data.length, start + Math.floor((ctx.currentTime - info.startCtx) * sr)) };
    };
    return {
      sampleRate: (info.playBuf || info.buf).sampleRate,
      pull: () => {
        const p = at();
        if (!p) return new Float32Array(0);
        if (last === null) last = p.start;
        const out = p.cur > last ? p.data.subarray(last, p.cur) : new Float32Array(0);
        last = Math.max(last, p.cur);
        return out;
      },
      // the last n samples output (zeros before the start; CriAtomExOutputAnalyzer.GetPcmData)
      latest: (n) => {
        const out = new Float32Array(n), p = at();
        if (!p) return out;
        const from = p.cur - n;
        for (let i = Math.max(0, -from); i < n; i++) if (from + i >= p.start) out[i] = p.data[from + i];
        return out;
      },
      // the output is paused (the context suspended; CriAtomExPlayer.IsPaused)
      get paused() { return ctx.state === "suspended"; },
    };
  }
};

// SoundSource.ApplyPlaybackSpeedVoicePool / SetPlaybackSpeed: a speed in [0.25, 3] that differs from 1 by more than
// max(|speed|, 1) x 1e-6 plays time-stretched; a speed within that of 1 plays as is
export const playbackSpeed = (speed) => {
  const f = Math.fround, s = f(speed);
  if (!(s <= 3) || s < 0.25) throw new Error(`playback speed ${speed} outside [0.25, 3] not implemented`);
  const tol = Math.max(f(Math.max(Math.abs(s), 1) * f(1e-6)), f(1.4e-45 * 8));
  return tol <= Math.abs(f(1 - s)) ? s : 1;
};
