// The pool's scene/UI prefabs carry inline Unity fields, not product object ids. Keep their renderer isolated:
// compile the last inline sessions from this project's pinned release, not a second copy of the player or loader.
// Only a source build needs the npm alias. Consumers get a lazy ES module (bundled into the standalone builds).
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import { applyInlineRendererFixes } from "./inline-renderer-fixes.mjs";

export async function buildInline(root, outdir, banner) {
  const story = path.dirname(fileURLToPath(import.meta.resolve("ournotes-inline/story")));
  const plugin = {
    name: "inline-storage",
    setup(build) {
      // Share the page's Core initialization and the same GL -> AssetStore binding as the product sessions.
      build.onResolve({ filter: /\/(?:data\/assets|live2d\/(?:cubism|motionsync))\.js$/ }, ({ path: p }) =>
        ({ path: `../src/${p.split("/").slice(-2).join("/")}`, external: true }));
      // Shared story-canvas / UI / particle / audio modules of the pinned inline sessions also receive moenotes'
      // fixes (Filled images, URP _BaseMap particles, bounded audio preloading); product sessions read the same
      // fixes from this package's own src/. Fail closed on source drift.
      build.onLoad({ filter: /[\\/](?:engine[\\/](?:ugui|audio|particles)|story[\\/](?:ui-chat|ui-transition|features[\\/](?:canvas|uiparticle)))\.js$/ }, ({ path: file }) => ({
        contents: applyInlineRendererFixes(file, fs.readFileSync(file, "utf8")).replace(/\r\n/g, "\n"),
        loader: "js",
      }));
      // Small deltas to the pinned renderer only. Fail the build on source drift, never edit node_modules.
      build.onLoad({ filter: /[\\/]story[\\/](?:stage|features[\\/]video)\.js$/ }, ({ path: file }) => {
        let contents = fs.readFileSync(file, "utf8");
        const replace = (before, after) => {
          if (contents.split(before).length !== 2) throw new Error(`Unexpected inline renderer source: ${file}: ${before}`);
          contents = contents.replace(before, after);
        };
        if (file.endsWith("stage.js")) {
          // Unassigned volume profile slots are null and must keep their indices.
          replace("if (p.components) profiles.set", "if (p?.components) profiles.set");
          replace("if (p.components) return p;", "if (!p || p.components) return p;");
        } else {
          replace('el.src = URL.createObjectURL(new Blob([ctx.assets.bytes(file)], { type: "video/webm" }));',
            "const releaseUrl = setVideoSource(el, ctx.assets, file);");
          replace("URL.revokeObjectURL(el.src);", "releaseUrl();");
          contents = `import { setVideoSource } from "../src/story/video-source.js";\n${contents}`;
        }
        return { contents };
      });
      build.onResolve({ filter: /^\.\.\/src\/story\/video-source\.js$/ }, ({ path: p }) => ({ path: p, external: true }));
    },
  };
  await esbuild.build({
    absWorkingDir: root, outfile: path.join(outdir, "story-inline.js"),
    stdin: { resolveDir: story, contents: `export { StorySession } from "./session.js";
      export { SimpleStorySession } from "./simple/session.js";` },
    bundle: true, format: "esm", target: "es2022", banner: { js: banner }, plugins: [plugin],
  });
}
