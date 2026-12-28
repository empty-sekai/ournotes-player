// Type declarations of ournotes-player/story (and ournotes-player/story/element, which also defines <ournotes-story>
// on import).
import type { AssetStore, FromManifestOptions } from "./index.js";

export { AssetStore } from "./index.js";
export type { FromManifestOptions };

/** Game time per step: the ADV's 30 frames per second. */
export const STORY_FRAME_RATE: 30;

/** The story languages. */
export type StoryLanguage = "ja" | "en" | "zh-Hant" | "zh-Hans" | "ko";

/** Language code -> the text field of episode.json. */
export const STORY_LANGUAGES: Readonly<Record<StoryLanguage, string>>;

/** AdvPlaybackSpeed: Normal 10, OnePointFive 15, OnePointSeven 17, Double 20 (the rate is value / 10). */
export type AdvPlaybackSpeed = 10 | 15 | 17 | 20;
export const ADV_PLAYBACK_SPEED: Readonly<{ Normal: 10; OnePointFive: 15; OnePointSeven: 17; Double: 20 }>;
export const ADV_PLAYBACK_SPEEDS: readonly AdvPlaybackSpeed[];
/** AdvPlaybackMode (MasterAdv._playbackMode). */
export const ADV_PLAYBACK_MODE: Readonly<{ Normal: 0; Overlay: 1 }>;
/** AdvCanvasLayer: the canvases of the story screen, back to front. */
export const ADV_CANVAS_LAYER: Readonly<{ Background: 0; Overlay: 1; Character: 2; Foreground: 3; Chat: 4; Frame: 5;
                                          Video: 6; Still: 7; Front: 8; Talk: 9 }>;
/** AdvCommand names by value (null for the values without a command). */
export const ADV_COMMAND: readonly (string | null)[];

/** An episode the player cannot play as the game does (an unsupported command, stage feature or talk window). */
export class StoryCommandError extends Error {}

/** A row of episode.json `commands`: `i` (the row's Index), `cmd` (the AdvCommand name) and its non-default fields. */
export interface StoryCommand {
  i: number | string;
  cmd: string;
  raw?: number;
  [field: string]: unknown;
}

/** A command handler: runs the row on the interpreter; resolves when the next row may start. */
export type StoryCommandHandler = (c: StoryCommand, player: StoryPlayerCore) => Promise<unknown>;

/** Registers the handler of an AdvCommand name (once per name). */
export function registerCommand(name: string, handler: StoryCommandHandler): void;
/** The registered command names in AdvCommand order. */
export function registeredCommands(): string[];
/** The command names (of rows or names) without a handler, in first-use order. */
export function unregisteredCommands(commands: Iterable<StoryCommand | string>): string[];

/** A view on a canvas layer of the story UI. */
export interface StoryUIView {
  render(frame: { gl: WebGL2RenderingContext; width: number; height: number; canvasWidth: number; canvasHeight: number }): void;
  update?(deltaTime: number): void;
}

export class StoryUILayer {
  constructor(index: number);
  readonly index: number;
  readonly views: StoryUIView[];
  add<V extends StoryUIView>(view: V): V;
  remove(view: StoryUIView): void;
}

export function createStoryUILayers(): StoryUILayer[];

/** The typewriter of a talk line. */
export interface StoryTyping {
  totalLength: number;
  finished: Promise<void>;
  cancel(): void;
}

/** The story screen's front canvas as the commands drive it. */
export interface StoryUI {
  load(): Promise<void>;
  setTalkWindow(name: string): void;
  showTalk(duration?: number): void;
  hideTalk(duration?: number): void;
  hideTalkNextIndicator(): void;
  setSpeakerName(text: string): void;
  setTalk(text: string): StoryTyping;
  readonly isTyping: boolean;
  setAutoMode(on: boolean): void;
  setFastIconActive(on: boolean): void;
  setPlaybackSpeed(rate: number): void;
  showTitle(text: string): Promise<unknown>;
  showLocation(text: string): Promise<unknown>;
  transitionSettings(address: string): unknown;
  fadeOut(settings: unknown, color: { r: number; g: number; b: number; a: number }, duration: number): Promise<unknown>;
  fadeIn(settings: unknown, color: { r: number; g: number; b: number; a: number }, duration: number): Promise<unknown>;
  fadeInLetterBox(): Promise<unknown>;
  render(frame: { gl: WebGL2RenderingContext; width: number; height: number }): void;
  renderLetterBox(frame: { gl: WebGL2RenderingContext; screenWidth: number; screenHeight: number;
                           viewport: { x: number; y: number; w: number; h: number } }): void;
  dispose(): void;
  /** Indexed by ADV_CANVAS_LAYER. */
  readonly layers: StoryUILayer[];
  /** The talk windows it provides (optional: an episode naming another one is refused before loading). */
  readonly talkWindows?: string[];
}

/** Raises unless `ui` provides the StoryUI members; returns it. */
export function checkStoryUI<T extends StoryUI>(ui: T): T;

/** What a command handler reaches through `player.ctx`. */
export interface StoryContext {
  loop: any;
  camera: any;
  field: any;
  background: any;
  fieldRenderer: any;
  volume: any;
  characters: any;
  stages: Map<string, any>;
  ui: StoryUI;
  audio: any;
  quality: any;
  settings: { player: any; masterIds: any };
  localize(textId: string | number): string;
  lang: StoryLanguage;
  playbackMode: 0 | 1;
  titleTextId: number;
  episode: any;
  story: any;
  assets: AssetStore;
  renderer: any | null;
  gl: WebGL2RenderingContext | null;
}

/** The episode interpreter (AdvPlayer): shared by the command handlers. */
export class StoryPlayerCore {
  readonly ctx: StoryContext;
  readonly session: Record<string, any>;
  playbackSpeed: AdvPlaybackSpeed;
  autoPlay: boolean;
  forcedAutoPlay: boolean;
  isPause: boolean;
  readonly shortcut: boolean;
  readonly isAutoPlay: boolean;
  readonly isOverlay: boolean;
  /** The subtitle option: video subtitles shown (default true). */
  subtitlesEnabled: boolean;
  /** The list position of the row being played (AdvPlayerModel.CurrentEpisodeListIndex). */
  readonly currentEpisodeListIndex: number;
  /** A jump: PlayCommands goes on at this list position. */
  setCurrentEpisodeListIndex(index: number): void;
  onLog: ((entry: StoryLogEntry) => void) | null;
  speedRate(): number;
  calcDuration(duration: number, defaultDuration?: number): number;
  delay(seconds: number): Promise<boolean>;
  ease(name: string | undefined, defaultEase?: number): number;
  noWait(c: StoryCommand, task: Promise<unknown>): Promise<unknown>;
  execute(c: StoryCommand): Promise<unknown>;
  /** AdvPlayerUIEventHandler.OnNextButtonTapped. */
  tap(): void;
  /** SetAutoState and the next-step sync (no speed change). */
  setAuto(on: boolean): void;
  /** The story menu's Auto button: turning auto off at a speed other than x1 resets the speed to x1. */
  pressAuto(on: boolean): void;
  /** The story menu's Fast-forward button set to a speed: a speed other than x1 turns auto on. */
  pressFastForward(speed: AdvPlaybackSpeed): void;
  /** AdvPlayer.Stop: 1 is the game's Skip. */
  stop(reason?: number): void;
  static requiredCommands(episode: any, playerSettings: any): string[];
  static supportedCommands(): string[];
}

/** AdvCameraConfig.CreateAdvViewport: the 13:6 ADV viewport in a screen (pixels, GL bottom-left origin). */
export function advViewport(screenWidth: number, screenHeight: number): { x: number; y: number; w: number; h: number };
/** The Talk rows that show a line, in order. */
export function storyLines(episode: any): StoryCommand[];

export interface StoryPoolSource {
  /** Absolute HTTP(S) URL of the story-pool directory. */
  pool: string | URL;
  region?: "tw" | "jp";
  advId: number;
}
export type StorySource = string | URL | StoryPoolSource;
export interface StoryPoolIndex {
  format: "moenotes.story-index-lite/1";
  root: string;
  region: "tw" | "jp";
  regions: { id: "tw" | "jp" }[];
  language: StoryLanguage | null;
  languages: StoryLanguage[];
  stories: Array<{
    advId: number; regions: ("tw" | "jp")[]; manifest: string;
    language: StoryLanguage; languages: StoryLanguage[]; titles: Partial<Record<StoryLanguage, string>>;
    subtitle: string; playbackMode: 0 | 1; audio: boolean;
    size: { common: number; languages: Partial<Record<StoryLanguage, number>> } | null;
  }>;
}
export const STORY_POOL_INDEX_FORMAT: "moenotes.story-index-lite/1";
export function storyPoolUrl(source: { pool: string | URL; region?: "tw" | "jp"; advId: number }): string;
export function fetchStoryIndex(pool: string | URL, options?: Pick<FromManifestOptions, "fetch" | "signal"> &
  { region?: "tw" | "jp" }): Promise<StoryPoolIndex>;

/** Identity, language and source-specific details of a loaded story store. */
export interface StoryManifestInfo {
  schema?: "nnnotes.product/1";
  format?: "ournotes.story-manifest/2";
  product?: "story";
  subject?: string;
  advId: number;
  story: { advId: number; playbackMode: 0 | 1; titles: Partial<Record<StoryLanguage, string>> };
  language: StoryLanguage;
  /** The language this store holds. */
  loadedLanguage: StoryLanguage;
  languages: Partial<Record<StoryLanguage, Record<string, never>>>;
  /** The story's own file directory within the store. */
  dir?: string;
  /** Product kind -> subject -> file directory within the store. */
  products?: Record<string, Record<string, string>>;
  /** The site root, relative to the manifest. */
  root?: string;
  [key: string]: unknown;
}

/** The story manifest format. */
export const STORY_MANIFEST_FORMAT: "moenotes.story-media-map/1";
/** The story manifest formats the player reads, preferred source first. */
export const STORY_MANIFEST_FORMATS: readonly ["moenotes.story-media-map/1", "ournotes.story-manifest/2", "nnnotes.product/1"];

/** Fetches a story manifest; refuses a story whose commands this player lacks. */
export function fetchStoryManifest(src: StorySource, options?: Pick<FromManifestOptions, "fetch" | "signal" | "base" | "decode">):
  Promise<{ url: string; manifest: any; story: any; episode: any; root: string; fetch: typeof globalThis.fetch }>;

export interface LoadStoryOptions extends FromManifestOptions {
  /** The language to load (default: the manifest's). */
  lang?: StoryLanguage | null;
  /** A manifest already fetched with fetchStoryManifest. */
  manifest?: Awaited<ReturnType<typeof fetchStoryManifest>> | null;
}

/** Load a story and its scene, media, models, UI and fonts for one language. */
export function loadStoryStore(src: StorySource, options?: LoadStoryOptions): Promise<AssetStore>;

/** A talk log entry (AdvTalkHelper.AddLogEntry): Talk, Location, subtitles and chat rows, also those the shortcut
 *  passes. */
export interface StoryLogEntry {
  row: number | string;
  /** null: a caption without a speaker (Location). */
  speaker: string | null;
  text: string;
  voiceIds: number[];
}

export interface StorySessionOptions {
  lang?: StoryLanguage;
  /** ADV quality level 0 (Worst) .. 4 (Best, default). */
  quality?: number;
  /** Multiplier of the film grain's intensity (1: the game's; default 0, no film grain). */
  filmGrain?: number;
  /** Seed of UnityEngine.Random (eye blinks, pseudo lip sync); default from the clock. */
  seed?: number;
  /** Auto mode (default false). */
  auto?: boolean;
  speed?: AdvPlaybackSpeed;
  /** Start at this line (the game's shortcut to it). */
  line?: number;
  /** Start at the row of this Index instead (the shortcut to it; the lines before it count as shown). */
  row?: number;
  /** false: no voices. */
  voice?: boolean;
  /** false: no Web Audio (the sounds keep their timing silently). */
  sound?: boolean;
  audioContext?: AudioContext | null;
  /** false: the episode title is not shown. */
  title?: boolean;
  /** Start playing in the frame the loading ends. */
  autoplay?: boolean;
  /** A StoryUI instead of the story player's own. */
  ui?: (gl: WebGL2RenderingContext | null, loop: any, parts: any) => StoryUI;
  /** A sound manager instead of the story player's own. */
  audio?: (resolve: (soundId: number) => any, loop: any, options: { assets: AssetStore }) => any;
  onCommand?: (c: StoryCommand) => void;
  onLine?: (line: { index: number; row: number | string; speaker: string; text: string }) => void;
  onLog?: (entry: StoryLogEntry) => void;
  onEnded?: (e: { reason: number }) => void;
  /** Called in the frame the loading ends, before autoplay starts. */
  onLoaded?: () => void;
  /** A UnityRandom instead of one seeded with `seed`. */
  random?: any;
  width?: number;
  height?: number;
}

/** StorySession.fastForward options. */
export interface StoryFastForwardOptions {
  budgetMs?: number;
  pause?: () => Promise<void>;
  paused?: () => boolean;
}

/** The video a Movie or Clip row plays (seconds of the video) and the Index of that row. */
export interface StoryVideoPosition {
  kind: "movie" | "clip";
  time: number;
  duration: number;
  row: number | null;
  /** A movie moves in place; a clip is seeked by playing on to the time (StorySession.fastForwardClip). */
  seekable: boolean;
}

/** The volume categories of a story: the app's sound options and the videos' own sound. */
export type StoryVolumeCategory = "Bgm" | "Se" | "Voice" | "Movie";

/** One story episode on a WebGL2 context, or headless (gl = null); no DOM access. */
export class StorySession {
  /** An Overlay episode (playbackMode 1) gets a SimpleStorySession. */
  static create(gl: WebGL2RenderingContext | null, store: AssetStore, options?: StorySessionOptions | SimpleStorySessionOptions): Promise<StorySession | SimpleStorySession>;
  /** The commands the episode executes, and those this player does not support (SimpleStorySession.requirements
   *  for an Overlay episode). */
  static requirements(store: AssetStore): { commands: string[]; unsupported: string[] } | SimpleStoryRequirements;
  readonly gl: WebGL2RenderingContext | null;
  readonly assets: AssetStore;
  readonly core: StoryPlayerCore;
  readonly ctx: StoryContext;
  readonly lang: StoryLanguage;
  readonly playbackMode: 0 | 1;
  readonly seed: number;
  readonly time: number;
  readonly frame: number;
  /** The current line (-1 before the first). */
  readonly line: number;
  readonly lineCount: number;
  readonly speaker: string;
  readonly text: string;
  readonly isAuto: boolean;
  readonly speed: AdvPlaybackSpeed;
  readonly started: boolean;
  readonly ended: boolean;
  readonly endReason: number | null;
  readonly busy: boolean;
  readonly error: unknown;
  /** The video a Movie or Clip row plays, else null. */
  readonly video: StoryVideoPosition | null;
  play(): void;
  tap(): void;
  setAuto(on: boolean): void;
  setSpeed(speed: AdvPlaybackSpeed): void;
  skip(): void;
  /** "Bgm", "Se", "Voice": the app's sound options; "Movie": the videos' own sound (the game's movie sound volume). */
  setVolume(category: StoryVolumeCategory, volume: number): void;
  /** Moves the playing movie to `seconds` of it; false when no video can be seeked now (a clip: fastForwardClip). */
  seekVideo(seconds: number): Promise<boolean>;
  /** The host's fast-forward: steps without drawing until `done()` (asked before each step), the sound muted and ended
   *  by game time, the videos held, yielding with `pause` (default a macrotask) every `budgetMs` (default 12); then
   *  puts the sounds and the playing video at the time reached, the videos held while `paused()`. The state reached
   *  is the state of the same steps drawn. Resolves to the number of steps. */
  fastForward(done: () => boolean, options?: StoryFastForwardOptions): Promise<number>;
  /** Fast-forwards until the clip of the Clip row `row` (default: the row the session started at, option `row`) is
   *  at `target()` seconds (read at every step): in a session started at that row the clip comes after the shortcut,
   *  in one playing it the seek goes on from its time. `back`: the target went behind the time reached (start again
   *  at the row). */
  fastForwardClip(target: () => number, options?: StoryFastForwardOptions & { row?: number }):
    Promise<{ time: number | null; back: boolean }>;
  /** The host's pause (no step runs meanwhile): the videos hold. */
  setPaused(on: boolean): void;
  /** The skip confirmation: while open the playback waits and a playing video pauses; closed with resume false (the
   *  skip was confirmed) the video stays paused. */
  setDialogOpen(open: boolean, resume?: boolean): void;
  step(options?: { draw?: boolean }): Promise<void>;
  resize(width: number, height: number): void;
  render(): void;
  dispose(): Promise<void>;
}

/** The simple player's facts of an Overlay episode: the commands it runs, the rows it skips, the unsupported ones,
 *  and the row that makes the game's validator refuse the episode. */
export interface SimpleStoryRequirements {
  commands: string[];
  skipped: string[];
  unsupported: string[];
  invalid: { phase: number; row: number | string; reason: string } | null;
}

export interface SimpleStorySessionOptions extends StorySessionOptions {
  /** The Spine runtime for the home spot's characters (default: the page's global `spine`; null: none). */
  spine?: object | null;
}

/** The session of an Overlay episode (playbackMode 1: the home spot and live result talks): the game's simple story
 *  player in its host screen. Same driving interface as StorySession; auto and speed are the host's. */
export class SimpleStorySession {
  static create(gl: WebGL2RenderingContext | null, store: AssetStore, options?: SimpleStorySessionOptions): Promise<SimpleStorySession>;
  static isSimpleStory(store: AssetStore): boolean;
  static requirements(store: AssetStore): SimpleStoryRequirements;
  readonly gl: WebGL2RenderingContext | null;
  readonly assets: AssetStore;
  readonly lang: StoryLanguage;
  /** The host screen of host/host.json; "none": the talk alone on black. */
  readonly hostKind: "home" | "afterlive" | "none";
  /** What the session does not draw for this episode ("Spine runtime missing", the home spot's missing tap target). */
  readonly missing: string[];
  readonly seed: number;
  readonly time: number;
  readonly frame: number;
  readonly line: number;
  readonly lineCount: number;
  readonly speaker: string;
  readonly text: string;
  readonly isAuto: boolean;
  readonly speed: AdvPlaybackSpeed;
  readonly started: boolean;
  readonly ended: boolean;
  /** 0 played to its end, 1 stopped, 2 the game's validator refused the episode and nothing was shown. */
  readonly endReason: 0 | 1 | 2 | null;
  readonly busy: boolean;
  readonly error: unknown;
  play(): void;
  tap(): void;
  setAuto(on: boolean): void;
  setSpeed(speed: AdvPlaybackSpeed): void;
  skip(): void;
  setVolume(category: StoryVolumeCategory, volume: number): void;
  step(options?: { draw?: boolean }): Promise<void>;
  resize(width: number, height: number): void;
  render(): void;
  dispose(): Promise<void>;
}

export type StoryPlayerOptions = StoryPlaybackOptions & (
  | (StoryPoolSource & { src?: never; assets?: never })
  | { src: string | URL; pool?: never; assets?: never }
  | { assets: AssetStore; pool?: never; src?: never }
);
export interface StoryPlaybackOptions {
  lang?: StoryLanguage;
  auto?: boolean;
  speed?: AdvPlaybackSpeed;
  /** "best" (default), "high", "middle" (the game's quality option) or a BaseQualityMode 0..4. */
  quality?: number | "best" | "high" | "middle";
  /** "game" (default): the drawing buffer is the screen the game renders at for the quality (the canvas's device
   *  pixels scaled down to 1920 pixels on the longer side at Best and High, 1440 at Middle); "native": the canvas's
   *  device pixels. */
  resolution?: "game" | "native";
  /** Multiplier of the film grain's intensity (true: 1, the game's; default none; 0 or "off": none). */
  filmGrain?: number | string | boolean;
  line?: number;
  autoplay?: boolean;
  /** Show the control bar (default true). */
  controls?: boolean;
  /** The language of the control labels: a story language or a BCP 47 tag (default: the language the story plays
   *  in, after a language switch too). */
  uiLang?: string;
  voice?: boolean;
  sound?: boolean;
  volumes?: Partial<Record<StoryVolumeCategory, number>>;
  seed?: number;
  fetch?: typeof globalThis.fetch;
  signal?: AbortSignal;
  pixelRatio?: number;
  on?: Partial<{ [K in keyof StoryPlayerEventMap]: (event: StoryPlayerEventMap[K]) => void }>;
}

export interface StoryPlayerEventMap {
  ready: CustomEvent<null>;
  play: CustomEvent<null>;
  pause: CustomEvent<null>;
  error: CustomEvent<{ error: unknown }>;
  progress: CustomEvent<{ loaded: number; total: number }>;
  line: CustomEvent<{ index: number; lineCount: number; speaker: string; text: string }>;
  log: CustomEvent<StoryLogEntry>;
  command: CustomEvent<{ index: number | string; cmd: string }>;
  ended: CustomEvent<{ reason: number }>;
}

/** A story in a host element: canvas, control bar, requestAnimationFrame and events. */
export class StoryPlayer extends EventTarget {
  static create(host: Element | ShadowRoot, options?: StoryPlayerOptions): Promise<StoryPlayer>;
  constructor(host: Element | ShadowRoot, options?: StoryPlayerOptions);
  /** Loads the story; resolves once it is ready. */
  load(): Promise<void>;
  readonly host: Element | ShadowRoot;
  readonly root: HTMLDivElement;
  readonly canvas: HTMLCanvasElement;
  readonly session: StorySession | null;
  readonly disposed: boolean;
  readonly info: StoryManifestInfo | null;
  readonly line: number;
  readonly lineCount: number;
  readonly speaker: string;
  readonly text: string;
  readonly auto: boolean;
  readonly speed: AdvPlaybackSpeed;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly lang: StoryLanguage | null;
  readonly languages: string[];
  /** The video a Movie or Clip row plays, else null. */
  readonly video: StoryVideoPosition | null;
  /** Starts the episode (call it from a user gesture so that audio may start) or resumes it. */
  play(): void;
  pause(): void;
  /** A tap on the story screen: the next line. */
  next(): void;
  setAuto(on: boolean): void;
  setSpeed(speed: AdvPlaybackSpeed): void;
  setLanguage(lang: StoryLanguage): Promise<void>;
  /** Restarts at line i with the game's shortcut. */
  seekToLine(i: number): Promise<void>;
  /** Moves the playing video to `seconds` of it (the player's own seek): a movie in place, a clip played on to that
   *  time (forward from where the session is, backward in a new session at its row); a call while a clip's seek runs
   *  moves its target. False when no video can be seeked now. */
  seekVideo(seconds: number): Promise<boolean>;
  /** The language of the control labels (null: the language the story plays in). */
  setUiLanguage(lang: string | null): void;
  /** The game's Skip: the playback stops. */
  skip(): void;
  setVolume(category: StoryVolumeCategory, volume: number): void;
  dispose(): Promise<void>;
  addEventListener<K extends keyof StoryPlayerEventMap>(type: K, listener: (event: StoryPlayerEventMap[K]) => void,
                                                        options?: boolean | AddEventListenerOptions): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | AddEventListenerOptions): void;
  removeEventListener<K extends keyof StoryPlayerEventMap>(type: K, listener: (event: StoryPlayerEventMap[K]) => void,
                                                           options?: boolean | EventListenerOptions): void;
  removeEventListener(type: string, listener: EventListenerOrEventListenerObject | null, options?: boolean | EventListenerOptions): void;
}

/** "1", "1.5", "1.7", "2" (or 10, 15, 17, 20) -> AdvPlaybackSpeed (10 otherwise). */
export function parseStorySpeed(s: string | number): AdvPlaybackSpeed;

/** The labels of the story controls per language. */
export const STORY_STRINGS: Readonly<Record<StoryLanguage, Readonly<Record<string, string>>>>;
export function storyStrings(lang: string): Readonly<Record<string, string>>;

/** The <ournotes-story> element. */
export class OurnotesStoryElement extends HTMLElement {
  src: string;
  lang: string;
  auto: boolean;
  /** 1, 1.5, 1.7 or 2. */
  speed: number;
  readonly line: number;
  readonly lineCount: number;
  readonly speaker: string;
  readonly text: string;
  readonly ended: boolean;
  readonly languages: string[];
  readonly info: StoryManifestInfo | null;
  readonly video: StoryVideoPosition | null;
  /** The player of the current `src` (null until loaded). */
  readonly player: StoryPlayer | null;
  /** Resolves to the player of the current `src`. */
  readonly ready: Promise<StoryPlayer>;
  play(): Promise<void>;
  pause(): Promise<void>;
  next(): Promise<void>;
  skip(): Promise<void>;
  seekToLine(i: number): Promise<void>;
  seekVideo(seconds: number): Promise<boolean>;
  setVolume(category: StoryVolumeCategory, volume: number): Promise<void>;
  addEventListener<K extends keyof StoryPlayerEventMap>(type: K, listener: (this: OurnotesStoryElement, event: StoryPlayerEventMap[K]) => void,
                                                        options?: boolean | AddEventListenerOptions): void;
  addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions): void;
}

/** Defines the element under `tagName` (default "ournotes-story"); returns its class. */
export function defineOurnotesStory(tagName?: string): typeof OurnotesStoryElement | null;

declare global {
  interface HTMLElementTagNameMap {
    "ournotes-story": OurnotesStoryElement;
  }
}
