// story_motion_packs.py keeps the default clips in the prefab. The rest must be present before the
// synchronous Motion / MotionLoop handlers run. Only consult each model's own index for episode-wide names.
export async function completeMotions({ pool: { map, models, load }, episode }, text, { signal, concurrency }) {
  const wanted = new Set(map.neededMotions ?? []);
  for (const row of episode.commands) {
    if (!row.IgnoreData && (row.cmd === "Motion" || row.cmd === "MotionLoop") && row.MotionName) wanted.add(row.MotionName);
  }
  for (const [id, model] of models) {
    const config = map.modelPrefabs?.[id];
    const path = config?.prefabPath ?? Object.keys(model.files).find(k => k.endsWith(".prefab.json"));
    if (!path) continue;
    const key = `live2d/${id}/${path}`;
    const names = [...new Set([...wanted, ...(model.neededMotions ?? [])])];
    if (!names.length) continue;
    const prefab = JSON.parse(text.get(key));
    const index = config?.motionIndex ?? model.files[path]?.motionIndex ?? model.motionIndex ?? model.model?.motionIndex ?? prefab.motionIndex;
    if (!index) continue;
    const components = (prefab.nodes ?? []).flatMap(n => n.components ?? []);
    const find = cls => components.find(c => c.class === cls || c.type === cls) ?? prefab;
    const character = find("Live2DCharacter"), list = character._motionList ?? character.motions ?? (character._motionList = []);
    const clips = new Set(list.map(c => c.clip));
    const missing = names.filter(n => !clips.has(n) && Object.hasOwn(index, n));
    const entries = missing.map((name, i) => [`${i}.json`, typeof index[name] === "string" ? { asset: index[name] } : index[name]]);
    if (!entries.length) continue;
    const files = await load(Object.fromEntries(entries), { signal, concurrency });
    const packs = missing.map((name, i) => {
      const pack = JSON.parse(files.text.get(`${i}.json`));
      if (pack.format !== "moenotes.live2d-motion-pack/1" || pack.clip?.clip !== name)
        throw new Error(`${id}: invalid motion pack for ${name}`);
      return pack;
    });
    for (const p of packs.sort((a, b) => a.order - b.order)) {
      list.push(p.clip);
      if (!p.fade) continue;
      const controller = find("CubismFadeController"), fade = controller.CubismFadeMotionList ?? controller;
      const ids = fade.MotionInstanceIds ?? fade.motionInstanceIds ?? (fade.MotionInstanceIds = []);
      const fades = fade.CubismFadeMotionObjects ?? fade.fades ?? (fade.CubismFadeMotionObjects = []);
      const i = p.instanceId == null ? fades.findIndex(f => f?.m_Name === p.fade.m_Name) : ids.indexOf(p.instanceId);
      if (i < 0) { ids.push(p.instanceId); fades.push(p.fade); }
      else fades[i] ??= p.fade;
    }
    text.set(key, JSON.stringify(prefab));
  }
}
