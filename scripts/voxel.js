// FoundryRealm phase 3 (0.3.0): the voxel scene of a village, rendered by 3D Canvas (levels-3d-preview).
//
// The GM tool « Build voxel scene » reads the village's layout (phase 2), finds the voxel tiles generated for it on
// this computer (Data/foundryrealm-voxel/<scene id>/manifest.json, written by FoundryRealm/voxel/foundry/sync.mjs) and
// places each mesh as a Tile carrying 3D Canvas's model flags. The 2D layout map stays underneath: without 3D Canvas,
// or for a client with 3D off, the scene is the phase 2 map, unchanged (the tiles have no 2D image).
//
// 3D Canvas reads flags["levels-3d-preview"].model3d and, with fillType « stretch », scales the model's bounding box to
// the Tile's width × height and to flags.depth, placed at the Tile's elevation (levels-3d-preview 10.6.10,
// scripts/entities/tile3d.js, read 2026-12-16; its code has no licence: we set its documented flags, we copy nothing).
// Each generated mesh carries its exact box in the manifest. A Tile's box is in whole pixels (v14 schema), so each
// edge is rounded to an even pixel: two meshes that share an edge round it to the same pixel (no seam, no overlap),
// the width stays even so the centre (the anchor) is a whole pixel, and the scale is within 2 px of 1.

import { layoutHash } from "./voxel-hash.js";
import { buildLayout, getVillage } from "./village.js";

const MODULE_ID = "foundryrealm";
const L3D = "levels-3d-preview";
const t = (k, data) => (data ? game.i18n.format(`FOUNDRYREALM.Voxel.${k}`, data) : game.i18n.localize(`FOUNDRYREALM.Voxel.${k}`));

export const voxelDir = (scene) => `foundryrealm-voxel/${scene.id}`;

/** The generated scene's manifest, or null when none was generated for this scene. */
export async function readVoxelManifest(scene) {
  const res = await fetch(`${voxelDir(scene)}/manifest.json`, { cache: "no-store" });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`manifest: HTTP ${res.status}`);
  const m = await res.json();
  if (m.format !== "foundryrealm.voxel-scene") throw new Error("manifest: not a FoundryRealm voxel scene");
  return m;
}

/** Is this manifest generated for this scene's current layout? { fresh, current, generated } */
export function voxelFreshness(layout, manifest) {
  const current = layoutHash(layout);
  return { fresh: manifest?.layoutHash === current, current, generated: manifest?.layoutHash ?? null };
}

/** The voxel tiles placed on a scene (ours only). */
/** A mesh box (canvas px, fractional) → the Tile's whole-pixel box: even edges, centre anchor. */
export function tileBox(b) {
  const even = (v) => 2 * Math.round(v / 2);
  const x0 = even(b.x), x1 = even(b.x + b.width), y0 = even(b.y), y1 = even(b.y + b.height);
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2, width: x1 - x0, height: y1 - y0 };
}

export const voxelTiles = (scene) => scene.tiles.filter((x) => x.getFlag(MODULE_ID, "voxel"));

/** The box, elevation and model of one mesh's Tile. A rebuilt chunk has a new file name (its revision is in it), so a
 *  swapped model is never served from the browser's cache; 3D Canvas picks its loader from the extension. */
function voxelTileData(scene, it, base) {
  // Foundry v14: a Tile's x, y is its anchor point (texture.anchorX/Y); 3D Canvas centres the model there too
  const box = tileBox(it.bbox);
  return { ...box, elevation: it.bbox.bottom * (scene.grid.distance / scene.grid.size),
    flags: { [L3D]: { model3d: `${base}/${it.glb}`, depth: Math.round(it.bbox.depth) } } };
}

/** A whole new Tile document for one mesh (placement, or a chunk that first appears after a rebuild). */
function voxelTileDoc(scene, manifest, it, base, mode) {
  const d = voxelTileData(scene, it, base);
  return { ...d, texture: { src: null, anchorX: 0.5, anchorY: 0.5 }, locked: true,
    flags: {
      [MODULE_ID]: { voxel: { mode, id: it.id ?? `${it.q},${it.r}`, layoutHash: manifest.layoutHash, triangles: it.triangles, rev: it.rev ?? null } },
      [L3D]: { ...d.flags[L3D], fillType: "stretch", autoGround: false, autoCenter: false, collision: true, sight: false, castShadow: false },
    } };
}

/**
 * Phase 4: swap the meshes of some chunks in place (a building rebuilt): each placed chunk Tile whose id is listed takes
 * its new box and model from the manifest; 3D Canvas reloads a Tile whose model flag changed. Returns the count swapped.
 */
export async function swapVoxelChunks(scene, manifest, ids, { base = voxelDir(scene) } = {}) {
  if (!game.user.isGM) throw new Error("GM only");
  const want = new Set(ids);
  const byId = new Map(manifest.chunks.map((c) => [c.id, c]));
  const updates = [], gone = [], seen = new Set();
  for (const tile of voxelTiles(scene)) {
    const f = tile.getFlag(MODULE_ID, "voxel");
    if (f.mode !== "chunks" || !want.has(f.id)) continue;
    seen.add(f.id);
    if (!byId.has(f.id)) { gone.push(tile.id); continue; } // the chunk is empty now (rebuild dropped it)
    const it = byId.get(f.id);
    const d = voxelTileData(scene, it, base);
    updates.push({ _id: tile.id, x: d.x, y: d.y, width: d.width, height: d.height, elevation: d.elevation,
      [`flags.${L3D}.model3d`]: d.flags[L3D].model3d, [`flags.${L3D}.depth`]: d.flags[L3D].depth,
      [`flags.${MODULE_ID}.voxel.triangles`]: it.triangles, [`flags.${MODULE_ID}.voxel.rev`]: it.rev ?? null,
      [`flags.${MODULE_ID}.voxel.layoutHash`]: manifest.layoutHash });
  }
  if (updates.length) await scene.updateEmbeddedDocuments("Tile", updates);
  if (gone.length) await scene.deleteEmbeddedDocuments("Tile", gone);
  const fresh = [...want].filter((id) => !seen.has(id) && byId.has(id)).map((id) => voxelTileDoc(scene, manifest, byId.get(id), base, "chunks"));
  if (fresh.length) await scene.createEmbeddedDocuments("Tile", fresh);
  const prev = scene.getFlag(MODULE_ID, "voxelScene");
  if (prev) await scene.update({ [`flags.${MODULE_ID}.voxelScene.layoutHash`]: manifest.layoutHash });
  return updates.length + gone.length + fresh.length;
}

/**
 * Place a generated voxel scene: one Tile per merged chunk (default) or per hex. Replaces our earlier tiles only.
 * @returns {{placed: number, mode: string, triangles: number}}
 */
export async function placeVoxelScene(scene, manifest, { mode = "chunks", base = voxelDir(scene), onProgress } = {}) {
  if (!game.user.isGM) throw new Error("GM only");
  const g = scene.grid;
  const want = String(manifest.grid.type).toLowerCase();
  const typeName = Object.entries(CONST.GRID_TYPES).find(([, n]) => n === g.type)?.[0]?.toLowerCase();
  if (!(want === typeName || Number(want) === g.type) || g.size !== manifest.grid.size) {
    throw new Error(t("GridMismatch", { scene: `${typeName} ${g.size}`, tiles: `${manifest.grid.type} ${manifest.grid.size}` }));
  }
  const old = voxelTiles(scene).map((x) => x.id);
  if (old.length) await scene.deleteEmbeddedDocuments("Tile", old);
  const items = mode === "tiles" ? manifest.tiles.filter((x) => x.glb) : manifest.chunks;
  const docs = items.map((it) => voxelTileDoc(scene, manifest, it, base, mode));
  const created = [];
  for (let i = 0; i < docs.length; i += 200) {
    created.push(...(await scene.createEmbeddedDocuments("Tile", docs.slice(i, i + 200))));
    onProgress?.(created.length / docs.length);
  }
  // the 3D view's own setting is remembered the first time, so « Remove » gives the GM back what they had
  const prev = scene.getFlag(MODULE_ID, "voxelScene");
  const prevAuto3d = prev ? prev.prevAuto3d : (scene.getFlag(L3D, "auto3d") ?? false);
  // phase 5: the players see the voxels too (3D Canvas opens a scene for players only with its « enablePlayers »)
  const prevPlayers = prev ? (prev.prevPlayers ?? false) : (scene.getFlag(L3D, "enablePlayers") ?? false);
  // 3D Canvas's fog of war cuts a round hole in the voxels around a player's controlled token (W291, seen on
  // 2026-12-21, gone with the fog off): a village is not explored, so the fog is off while the voxels stand.
  // null = the GM never set it (3D Canvas's default, on), given back as « unset ».
  const prevFog = prev ? (prev.prevFog ?? null) : (scene.getFlag(L3D, "enableFogOfWar") ?? null);
  await scene.update({ [`flags.${L3D}.auto3d`]: true, [`flags.${L3D}.enablePlayers`]: true, [`flags.${L3D}.enableFogOfWar`]: false,
    [`flags.${MODULE_ID}.voxelScene`]: { mode, layoutHash: manifest.layoutHash, placedAt: Date.now(), prevAuto3d, prevPlayers, prevFog } });
  return { placed: created.length, mode, triangles: items.reduce((s, it) => s + (it.triangles ?? 0), 0) };
}

/** Remove our voxel tiles; the 2D layout map stays. */
export async function removeVoxelScene(scene) {
  const ids = voxelTiles(scene).map((x) => x.id);
  if (ids.length) await scene.deleteEmbeddedDocuments("Tile", ids);
  const prevAuto3d = scene.getFlag(MODULE_ID, "voxelScene")?.prevAuto3d ?? false;
  const prevPlayers = scene.getFlag(MODULE_ID, "voxelScene")?.prevPlayers ?? false;
  const prevFog = scene.getFlag(MODULE_ID, "voxelScene")?.prevFog ?? null;
  await scene.update({ [`flags.${L3D}.auto3d`]: prevAuto3d, [`flags.${L3D}.enablePlayers`]: prevPlayers,
    [`flags.${L3D}.enableFogOfWar`]: prevFog === null ? new foundry.data.operators.ForcedDeletion() : prevFog,
    [`flags.${MODULE_ID}.voxelScene`]: new foundry.data.operators.ForcedDeletion() });
  return ids.length;
}

/** GM tool: « Build voxel scene » on the current village scene. */
export async function buildVoxelSceneDialog() {
  const scene = canvas.scene;
  if (!game.modules.get(L3D)?.active) return ui.notifications.warn(t("No3DCanvas"));
  const layout = buildLayout(scene); // throws when the scene is not a village (phase 2 message)
  const manifest = await readVoxelManifest(scene);
  const cmd = `node voxel/foundry/sync.mjs --scene "${scene.id}"`;
  const esc = foundry.utils.escapeHTML ?? ((s) => s);
  if (!manifest) {
    return foundry.applications.api.DialogV2.prompt({ window: { title: t("Title") },
      content: `<p>${t("NoTiles")}</p><pre style="user-select:all">${esc(cmd)}</pre>` });
  }
  const f = voxelFreshness(layout, manifest);
  if (!f.fresh) {
    const go = await foundry.applications.api.DialogV2.confirm({ window: { title: t("Title") },
      content: `<p>${t("Stale")}</p><pre style="user-select:all">${esc(cmd)}</pre><p>${t("PlaceAnyway")}</p>` });
    if (!go) return;
  }
  // the GM waits while the Tiles are written and 3D Canvas loads the models: a progress line says what is happening
  const note = ui.notifications.info(t("Placing"), { progress: true });
  try {
    const r = await placeVoxelScene(scene, manifest, { onProgress: (f) => note.update({ pct: 0.5 * f, message: t("Placing") }) });
    const L = game.Levels3DPreview;
    if (L?._active) {
      const ids = voxelTiles(scene).map((x) => x.id);
      for (let i = 0; i < 240; i++) { // up to 2 min
        const ready = ids.filter((id) => L.tiles?.[id]?.mesh).length;
        note.update({ pct: 0.5 + 0.5 * (ready / (ids.length || 1)), message: t("Loading", { ready, total: ids.length }) });
        if (ready === ids.length) break;
        if (i === 239) { // 2 min and some models still missing: say so, never « placed »
          note.update({ pct: 1, message: t("Partial", { ready, total: ids.length }) });
          return r;
        }
        await new Promise((res) => setTimeout(res, 500));
      }
    }
    note.update({ pct: 1, message: t("Placed", { n: r.placed, tris: r.triangles.toLocaleString() }) });
    return r;
  } catch (e) {
    note.update({ pct: 1, message: t("Failed", { error: e.message }) });
    throw e;
  }
}

/** GM tool: remove the voxel tiles (the 2D layout map stays). */
export async function removeVoxelSceneDialog() {
  const scene = canvas.scene;
  const n = voxelTiles(scene).length;
  if (!n) return ui.notifications.info(t("NonePlaced"));
  const go = await foundry.applications.api.DialogV2.confirm({ window: { title: t("Title") }, content: `<p>${t("RemoveConfirm", { n })}</p>` });
  if (go) ui.notifications.info(t("Removed", { n: await removeVoxelScene(scene) }));
}

/** Adds « Build voxel scene » and « Remove voxel scene » to the village tool group (registered after village.js). */
export function registerVoxel() {
  Hooks.on("getSceneControlButtons", (controls) => {
    const group = controls[MODULE_ID];
    if (!game.user.isGM || !group?.tools || !getVillage(canvas?.scene)) return;
    const run = (fn) => () => fn().catch((e) => ui.notifications.error(e.message));
    group.tools.buildVoxel = { name: "buildVoxel", order: 9, title: "FOUNDRYREALM.Voxel.Tool.Build", icon: "fa-solid fa-cubes",
      button: true, onChange: run(() => buildVoxelSceneDialog()) };
    group.tools.removeVoxel = { name: "removeVoxel", order: 10, title: "FOUNDRYREALM.Voxel.Tool.Remove", icon: "fa-solid fa-cube",
      button: true, onChange: run(() => removeVoxelSceneDialog()) };
  });
}
