// Compile-only check of the story type declarations (npm run typecheck): "ournotes-player/story" and
// "ournotes-player/story/element" resolve through package.json "exports", and typical uses type-check. Nothing here runs.
import {
  ADV_CANVAS_LAYER, ADV_PLAYBACK_SPEEDS, AssetStore, STORY_FRAME_RATE, SimpleStorySession, StoryCommandError, StoryPlayer, StorySession,
  OurnotesStoryElement, advViewport, defineOurnotesStory, fetchStoryIndex, loadStoryStore, parseStorySpeed, registerCommand,
  registeredCommands, storyStrings,
  type AdvPlaybackSpeed, type StoryCommand, type StoryLogEntry, type StoryManifestInfo, type StoryPlayerCore,
  type StoryPlayerEventMap, type StorySessionOptions, type StoryUIView, type StoryVideoPosition,
} from "ournotes-player/story";
import * as element from "ournotes-player/story/element";

export async function usePool(host: HTMLElement, pool: URL, signal: AbortSignal) {
  const index = await fetchStoryIndex(pool, { region: "jp", signal });
  const source = { pool, region: index.region, advId: index.stories[0]!.advId };
  await loadStoryStore(source, { lang: "zh-Hans", signal });
  return StoryPlayer.create(host, { ...source, lang: "ja", signal });
}
export async function useStoryPlayer(host: HTMLElement): Promise<string[]> {
  const player = await StoryPlayer.create(host, {
    src: "https://example.org/site/stories/10462.json", lang: "en", auto: true, speed: 15, quality: 4, line: 0,
    controls: true, uiLang: "zh-TW", volumes: { Bgm: 0.5 },
    on: { line: (e) => console.log(e.detail.index, e.detail.text), error: (e) => console.error(e.detail.error) },
  });
  player.addEventListener("ended", (e: StoryPlayerEventMap["ended"]) => console.log(e.detail.reason));
  player.addEventListener("log", (e) => console.log(e.detail.speaker, e.detail.text, e.detail.voiceIds.length));
  player.play();
  player.next();
  player.setAuto(!player.auto);
  const speed: AdvPlaybackSpeed = ADV_PLAYBACK_SPEEDS[1] ?? 10;
  player.setSpeed(speed);
  player.setVolume("Voice", 0.8);
  player.setVolume("Movie", 0.5);
  await player.seekToLine(3);
  const video: StoryVideoPosition | null = player.video;
  if (video && video.seekable) await player.seekVideo(video.kind === "clip" && video.row !== null ? video.duration / 2 : 0);
  player.setUiLanguage(null);
  await player.setLanguage("zh-Hant");
  player.skip();
  const info: StoryManifestInfo | null = player.info;
  const title = info?.story?.titles?.["en"] ?? "";
  await player.dispose();
  return [title, player.speaker, player.text, String(player.line), String(player.lineCount), ...player.languages];
}

export async function useStorySession(gl: WebGL2RenderingContext | null): Promise<number> {
  const store: AssetStore = await loadStoryStore("stories/10462.json", { lang: "ja" });
  const opts: StorySessionOptions = { quality: 4, seed: 1, auto: true, autoplay: true, sound: false,
                                      onCommand: (c: StoryCommand) => console.log(c.i, c.cmd),
                                      onLog: (e: StoryLogEntry) => console.log(e.row, e.text),
                                      onLoaded: () => console.log("loaded") };
  const s = await StorySession.create(gl, store, opts);
  const req = StorySession.requirements(store);
  while (!s.ended && s.frame < 30 * 60 * STORY_FRAME_RATE) { await s.step({ draw: false }); if (s.line === 2) s.tap(); }
  if (s instanceof StorySession) {
    s.setPaused(true); s.setDialogOpen(false);
    s.core.pressFastForward(15); s.core.pressAuto(false);
    s.core.subtitlesEnabled = false;
    s.core.setCurrentEpisodeListIndex(s.core.currentEpisodeListIndex + 1);
    const pos = s.video;
    if (pos && pos.kind === "clip" && pos.row !== null) {
      const at = await StorySession.create(gl, store, { ...opts, row: pos.row, autoplay: false });
      if (at instanceof StorySession) {
        const { time, back } = await at.fastForwardClip(() => 12, { budgetMs: 8, paused: () => false });
        const steps: number = await at.fastForward(() => at.frame >= 900, { pause: () => Promise.resolve() });
        await at.fastForwardClip(() => 24, { row: pos.row });
        console.log(time ?? -1, back, steps);
      }
      await at.dispose();
    }
  }
  else if (s instanceof SimpleStorySession) console.log(s.hostKind, s.missing.join(", "), SimpleStorySession.isSimpleStory(store));
  const vp = advViewport(1920, 1080);
  await s.dispose();
  return vp.h + req.unsupported.length + s.lineCount;
}

export function extend(): void {
  registerCommand("Shake", (c: StoryCommand, p: StoryPlayerCore) => p.noWait(c, p.delay(p.calcDuration(Number(c.Duration) || 0, 0))));
  const view: StoryUIView = { render: ({ width, height }) => console.log(width, height) };
  const names: string[] = registeredCommands();
  const layer: number = ADV_CANVAS_LAYER.Frame;
  const err = new StoryCommandError(`${names.length} ${layer}`);
  console.log(view, err.message, parseStorySpeed("1.7"), storyStrings("ko").next);
}

export function useElement(): void {
  const C: typeof OurnotesStoryElement | null = defineOurnotesStory("my-story");
  const el = document.createElement("ournotes-story");
  el.src = "stories/10462.json";
  el.speed = 2;
  el.addEventListener("line", (e) => console.log(e.detail.speaker));
  el.ready.then((p: StoryPlayer) => p.play());
  const E: typeof OurnotesStoryElement = element.OurnotesStoryElement;
  el.seekVideo(10).then((ok: boolean) => console.log(ok, el.video?.time));
  console.log(C, E, el.lineCount);
}
