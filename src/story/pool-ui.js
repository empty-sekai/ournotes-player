// Pool `uiBase` templates come in two export shapes:
//   - projected story-ui/1 (nnnotes advui / newer exporter): node fields `image.sprite`, `buttonImageState`, ...
//   - raw story-ui/1 (C# StoryRuntime export, used by JP pool media maps): nodes carry `textMeshPro`, and view-only
//     components live in `behaviours.<Class>[0]` with PPtr `{ name }` / `{ gameObject }` descriptors instead of names.
// The inline StorySession reads the projected field names. Normalize the second shape in memory when loading a
// pool store; already-projected templates are returned untouched.

const isRecord = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const refName = (v) => {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  if (isRecord(v)) {
    if (typeof v.name === "string" && v.name) return v.name;
    if (typeof v.m_Name === "string" && v.m_Name) return v.m_Name;
  }
  return null;
};
const refPath = (v) => {
  if (v === null || v === undefined) return null;
  if (typeof v === "string") return v;
  if (isRecord(v)) {
    if (typeof v.gameObject === "string" && v.gameObject) return v.gameObject;
    if (typeof v.path === "string" && v.path) return v.path;
    if (typeof v.name === "string" && v.name) return v.name;
  }
  return null;
};
const enabled = (c) => c.m_Enabled !== undefined ? c.m_Enabled : c.enabled;

function normalizeNode(node) {
  if (!isRecord(node)) return node;
  const rec = { ...node };
  const beh = isRecord(rec.behaviours) ? rec.behaviours : {};
  const first = (cls) => Array.isArray(beh[cls]) && beh[cls].length ? beh[cls][0] : null;
  // Serialized MonoBehaviour records keep the class's own fields under `fields` when unprojected.
  const fieldsOf = (cls) => {
    const c = first(cls);
    if (!c) return null;
    return isRecord(c.fields) ? { ...c.fields, class: cls } : c;
  };

  if (rec.image) {
    const img = { ...rec.image };
    if (img.sprite && typeof img.sprite !== "string") img.sprite = refName(img.sprite);
    if (img.sprite === undefined) img.sprite = refName(img.m_Sprite);
    if (img.material && typeof img.material !== "string") img.material = refName(img.material);
    if (img.material === undefined) img.material = refName(img.m_Material);
    rec.image = img;
  } else {
    const raw = fieldsOf("Image");
    if (raw) {
      rec.image = { ...raw, m_Enabled: enabled(raw), sprite: refName(raw.m_Sprite), material: refName(raw.m_Material) };
    }
  }
  if (rec.rawImage) {
    const raw = { ...rec.rawImage };
    if (raw.texture && typeof raw.texture !== "string") raw.texture = raw.texture.texture ?? raw.texture.path ?? refName(raw.texture);
    if (raw.texture === undefined) {
      const tex = raw.m_Texture;
      raw.texture = tex && typeof tex === "object" ? (tex.texture ?? tex.path ?? refName(tex)) : (tex ?? null);
    }
    if (raw.material && typeof raw.material !== "string") raw.material = refName(raw.material);
    if (raw.material === undefined) raw.material = refName(raw.m_Material);
    rec.rawImage = raw;
  } else {
    const raw = fieldsOf("RawImage");
    if (raw) {
      const tex = raw.m_Texture;
      rec.rawImage = {
        ...raw, m_Enabled: enabled(raw),
        texture: tex && typeof tex === "object" ? (tex.texture ?? tex.path ?? refName(tex)) : (tex ?? null),
        material: refName(raw.m_Material),
      };
    }
  }

  const imageStates = Array.isArray(beh.ButtonImageState) ? beh.ButtonImageState : [];
  if (!rec.buttonImageState && imageStates.length === 1) {
    const b = imageStates[0], f = isRecord(b.fields) ? b.fields : b;
    const normal = f._normaledSprite;
    rec.buttonImageState = {
      normal: refName(normal),
      ...(f._selectedSprite ? { selected: refName(f._selectedSprite), target: refPath(f._target) } : {}),
    };
    if (rec.buttonImageState.target === null) delete rec.buttonImageState.target;
  }

  const gradient = fieldsOf("UIGradientImage");
  if (!rec.gradient && gradient) {
    rec.gradient = {
      enabled: enabled(gradient),
      gradient: gradient._gradient,
      angleDeg: gradient._angleDeg,
      splitAtKeysWhenAxisAligned: gradient._splitAtKeysWhenAxisAligned,
      blendMode: gradient._blendMode,
    };
  }
  const safeArea = fieldsOf("UISafeAreaEdgeAnchor");
  if (!rec.safeAreaEdgeAnchor && safeArea) {
    rec.safeAreaEdgeAnchor = { enabled: enabled(safeArea), _left: safeArea._left, _right: safeArea._right, _top: safeArea._top, _bottom: safeArea._bottom };
  }
  const tween = fieldsOf("DOTweenSequence");
  if (!rec.tweenSequence && tween && Array.isArray(tween._list)) {
    rec.tweenSequence = {
      list: tween._list.map((e) => ({ _commandType: e._commandType, _duration: e._duration })),
      raw: { updateType: tween.updateType, isSpeedBased: tween.isSpeedBased },
    };
  }
  const trigger = fieldsOf("SimpleAnimationTrigger");
  if (!rec.animationTrigger && trigger) rec.animationTrigger = { blendTime: trigger._blendTime };
  const outline = fieldsOf("Outline");
  if (!rec.outline && outline) rec.outline = { enabled: enabled(outline) };

  if (rec.canvas) {
    const c = { ...rec.canvas };
    if (c.camera === undefined || typeof c.camera !== "string") c.camera = refPath(c.m_Camera) ?? (typeof c.camera === "string" ? c.camera : null);
    rec.canvas = c;
  }
  if (rec.animator && typeof rec.animator.controller !== "string") {
    rec.animator = { ...rec.animator, controller: refName(rec.animator.controller), enabled: enabled(rec.animator), updateMode: rec.animator.m_UpdateMode ?? rec.animator.updateMode ?? 0, keepStateOnDisable: rec.animator.m_KeepAnimatorStateOnDisable ?? rec.animator.keepStateOnDisable ?? false };
  }
  if (!rec.textStyle && rec.textMeshPro) {
    rec.textStyle = { class: rec.textMeshPro.class, enabled: enabled(rec.textMeshPro) };
  }
  // Serialized references inside behaviours (e.g. UIAdvTalkWindow._talkTextColor or view refs) are used by
  // ui-talk.js / menuView views; normalize PPtr { gameObject } values on the talkWindow fields if needed.
  if (rec.talkWindow) {
    const tw = { ...rec.talkWindow };
    if (tw._talkTextColor === undefined && isRecord(beh.UIAdvTalkWindow?.[0])) {
      const raw = isRecord(beh.UIAdvTalkWindow[0].fields) ? beh.UIAdvTalkWindow[0].fields : beh.UIAdvTalkWindow[0];
      for (const k of ["_typingDelay", "_safeAreaTalkBackgroundExpansionFactor", "_useBackdropFilter", "_backdropFilterColor", "_talkTextColor", "_talkTextOutlineColor"]) {
        if (raw[k] !== undefined) tw[k] = raw[k];
      }
    }
    rec.talkWindow = tw;
  }
  return rec;
}

// Defaults for serialized TMP fields that raw fonts.texts records omit compared with the open-font exporter.
const TMP_TEXT_DEFAULTS = {
  m_tintAllSprites: 0, m_fontWeight: 400, m_colorMode: 0, m_lineSpacing: 0, m_enableKerning: 1,
  m_TextStyleHashCode: 0, m_Color: { r: 1, g: 1, b: 1, a: 1 },
};

function normalizeTextRecord(t) {
  if (!isRecord(t)) return t;
  const out = { ...TMP_TEXT_DEFAULTS, ...t };
  if (!out.m_Color && out.m_fontColor) out.m_Color = out.m_fontColor;
  if (out.enabled === undefined) out.enabled = true;
  return out;
}

function normalizeFontsGroup(doc) {
  if (!isRecord(doc) || !isRecord(doc.texts)) return doc;
  const texts = {};
  for (const [k, v] of Object.entries(doc.texts)) texts[k] = normalizeTextRecord(v);
  return { ...doc, texts };
}


function flatMaterial(mat) {
  if (!isRecord(mat) || !isRecord(mat.fields) || isRecord(mat.shader)) return mat;
  const f = mat.fields, sp = f.m_SavedProperties || {};
  const toMap = (list) => Object.fromEntries((Array.isArray(list) ? list : []).filter((x) => Array.isArray(x)).map(([k, v]) => [k, v]));
  const textures = {};
  for (const [k, env] of Object.entries(toMap(sp.m_TexEnvs))) {
    const tex = env && env.m_Texture;
    if (!tex || typeof tex !== "object") continue;
    textures[k] = {
      texture: {
        texture: tex.texture ?? tex.path ?? null,
        path: tex.path ?? tex.texture ?? null,
        name: tex.name ?? null,
        width: tex.width ?? 1,
        height: tex.height ?? 1,
        format: tex.format ?? 4,
        mipCount: tex.mipCount ?? 1,
        colorSpace: tex.colorSpace ?? 1,
        settings: tex.settings ?? { m_WrapU: 1, m_WrapV: 1, m_FilterMode: 1, m_Aniso: 1 },
      },
      scale: env.m_Scale ?? { x: 1, y: 1 },
      offset: env.m_Offset ?? { x: 0, y: 0 },
    };
  }
  const shaderName = typeof f.m_Shader === "string" ? f.m_Shader : (f.m_Shader?.shader ?? f.m_Shader?.parsed?.m_Name ?? "UI/Default");
  return {
    material: mat.material ?? f.m_Name ?? "Material",
    shader: { shader: shaderName },
    keywords: Array.isArray(f.m_ValidKeywords) ? f.m_ValidKeywords : [],
    invalidKeywords: Array.isArray(f.m_InvalidKeywords) ? f.m_InvalidKeywords : [],
    renderQueue: f.m_CustomRenderQueue ?? -1,
    disabledPasses: f.disabledShaderPasses ?? [],
    textures,
    floats: toMap(sp.m_Floats),
    ints: toMap(sp.m_Ints),
    colors: toMap(sp.m_Colors),
  };
}

// Recursively lift raw `{ material, fields }` material objects into the inline renderer's flat material shape.
export function flattenInlineMaterials(value) {
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => {
      const n = flattenInlineMaterials(v);
      if (n !== v) changed = true;
      return n;
    });
    return changed ? out : value;
  }
  if (!isRecord(value)) return value;
  if (isRecord(value.fields) && (value.fields.m_Shader !== undefined || value.material) && !value.shader) {
    return flatMaterial(value);
  }
  let changed = false;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    const n = flattenInlineMaterials(v);
    if (n !== v) changed = true;
    out[k] = n;
  }
  return changed ? out : value;
}

export function normalizePoolUiText(path, rawText) {
  if (typeof rawText !== "string") return rawText;
  if (path === "ui/ui.json") {
    // Quick pre-check: projected ui.json nodes already carry `image.sprite` or `buttonImageState`; only unprojected
    // nodes carry `textMeshPro` with a bare `{fontRole}` textStyle or lack top-level `buttonImageState` on PauseButton.
    if (!rawText.includes('"textMeshPro"') && !rawText.includes('"m_Sprite"')) return rawText;
    const doc = JSON.parse(rawText);
    if (!Array.isArray(doc.nodes)) return rawText;
    doc.nodes = doc.nodes.map(normalizeNode);
    const fallbackScaler = doc.nodes.find((n) => n.path === "UIAdvWidget/VideoCanvas" && n.canvasScaler)?.canvasScaler
      || doc.nodes.find((n) => n.path === "UIAdvWidget/FrontCanvas" && n.canvasScaler)?.canvasScaler || null;
    if (fallbackScaler) {
      for (const n of doc.nodes) {
        if (n.canvas && n.canvas.m_RenderMode === 1 && !n.canvasScaler && n.path !== "UIAdvWidget/FrontCanvas/TalkLogView") {
          n.canvasScaler = { ...fallbackScaler, m_Enabled: n.path === "UIAdvWidget/VideoAndStillRenderScreenCanvas" ? false : fallbackScaler.m_Enabled };
        }
      }
    }
    if (!isRecord(doc.textStyle)) doc.textStyle = { roles: {} };
    else if (!isRecord(doc.textStyle.roles)) doc.textStyle = { ...doc.textStyle, roles: {} };
    return JSON.stringify(flattenInlineMaterials(doc));
  }
  if (path === "ui/fonts.json") {
    const doc = JSON.parse(rawText);
    return JSON.stringify(normalizeFontsGroup(doc));
  }
  return JSON.stringify(flattenInlineMaterials(JSON.parse(rawText)));
}
