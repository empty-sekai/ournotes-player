import assert from "node:assert/strict";
import { test } from "node:test";
import { normalizePoolUiText } from "../../src/story/pool-ui.js";

test("raw pool UI projects sprites, button states and screen scalers", () => {
  const raw = JSON.stringify({ nodes: [
    { path: "UIAdvWidget/VideoCanvas", canvasScaler: { m_Enabled: true, factor: 2 } },
    { path: "UIAdvWidget/VideoAndStillRenderScreenCanvas", canvas: { m_RenderMode: 1 } },
    { path: "PauseButton", image: { m_Sprite: { name: "normal" } }, behaviours: {
      ButtonImageState: [{ fields: { _normaledSprite: { name: "normal" }, _selectedSprite: { name: "pressed" }, _target: { gameObject: "target" } } }],
    } },
  ] });
  const { nodes } = JSON.parse(normalizePoolUiText("ui/ui.json", raw));
  assert.equal(nodes[0].canvasScaler.m_Enabled, true);
  assert.deepEqual(nodes[1].canvasScaler, { m_Enabled: false, factor: 2 });
  assert.equal(nodes[2].image.sprite, "normal");
  assert.deepEqual(nodes[2].buttonImageState, { normal: "normal", selected: "pressed", target: "target" });
});

test("projected pool UI remains unchanged", () => {
  const projected = JSON.stringify({ nodes: [{ image: { sprite: "normal" } }] });
  assert.equal(normalizePoolUiText("ui/ui.json", projected), projected);
});
