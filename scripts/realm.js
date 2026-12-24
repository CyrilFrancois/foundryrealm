// FoundryRealm phase 5d part 1 (D-38): FoundryRealm scenes and the GM's editor, in Foundry.
//
// - « Create FoundryRealm scene » and « Import FoundryRealm scene » sit in the Scenes sidebar, under its own create
//   buttons. A FoundryRealm scene is a normal Foundry scene (HEXODDR grid, padding 0) with the flag foundryrealm.realm
//   (realm-core.js); tokens, walls and vision stay Foundry's own.
// - The right-hand panel (an ApplicationV2 docked right, GM only) has three tabs: Tile (the selected cell's card and
//   its overrides), Library (the 205 shipped tiles, module/library/) and Grid (sides, hex size, scale, cells, export).
//   Drag a card onto a cell, or click a card then a cell. R turns the selected cell, Delete clears it, Ctrl+Z undoes.
// - Every change is built HERE (realm-core.js buildRealm, the generator's own code in voxel-core/): the whole scene in
//   one pass, then the edge gate. A change that would leave a mismatched edge is refused and the scene keeps its
//   previous state (the GM reads why). Otherwise each chunk whose bytes changed is uploaded to the world's data
//   (FilePicker.upload, GM only: foundryrealm-realm/<scene id>/) and its Tile updated in place: one Tile per chunk of
//   8 × 8 hexes (D-42.1, the phase 3 builder's chunks), its texture the chunk's top picture (the 2D view) and its 3D
//   Canvas model the chunk's merged mesh (the voxel view); an edit builds only the chunks it can reach. Players
//   see the change live, in both views, through Foundry's own document updates.
// - Movement as data (D-1): « blocked » cells are ringed with core Walls, « difficult » cells form one core Region with
//   the core « Modify Movement Cost » behaviour (Foundry 14.371 client/data/region-behaviors/increase-movement-cost.mjs,
//   read 2026-12-22: difficulties per movement action, 0 to 5). No PF2e check is computed.
// APIs (Foundry v14 build 371, read in the shipped client source on 2026-12-22): Scene.create, Scene#update,
// createEmbeddedDocuments / updateEmbeddedDocuments / deleteEmbeddedDocuments (Tile, Wall, Region), FilePicker.upload
// and createDirectory, ApplicationV2, DialogV2, game.keybindings.register, the renderSceneDirectory and
// dropCanvasData hooks, canvas.canvasCoordinatesFromClient, saveDataToFile, foundry.utils.readTextFromFile.

import * as R from "./realm-core.js";
import { tileBox } from "./voxel.js";
import { voxelPointAt } from "./card.js";
import { key as hexKey, hexOfPoint, makeGrid, cubeToPoint } from "./voxel-core/gen/hex.mjs";

const MODULE_ID = "foundryrealm";
const L3D = "levels-3d-preview";
const DATA_DIR = "foundryrealm-realm";
const L = (k, data) => (data ? game.i18n.format(`FOUNDRYREALM.Realm.${k}`, data) : game.i18n.localize(`FOUNDRYREALM.Realm.${k}`));
const esc = (s) => foundry.utils.escapeHTML?.(String(s ?? "")) ?? String(s ?? "");
const modPath = (p) => `modules/${MODULE_ID}/${p}`;

export const getRealm = (scene) => scene?.getFlag?.(MODULE_ID, "realm") ?? null;
export const isRealmScene = (scene) => !!getRealm(scene);

/* ------------------------------------------------ the library ------------------------------------------------ */

let library = null; // { index, lib: Map id → entry, buildings: Map building key (id or id@level) → doc }
/** Forget the loaded library (a GM tile was added or removed): the next read takes the world's list again. */
export function resetLibrary() { library = null; }
/** The shipped library (module/library/index.json) plus the world's GM-made tiles (setting « gmTiles », part 2). */
export async function loadLibrary() {
  if (library) return library;
  const res = await fetch(modPath("library/index.json"));
  if (!res.ok) throw new Error(L("Error.Library", { status: res.status }));
  const index = await res.json();
  const gm = (game.settings.get(MODULE_ID, "gmTiles") ?? []).filter((t) => !R.validateGmTile({ ...t, madeBy: "gm" }).length).map((t) => ({ ...t, madeBy: "gm" }));
  library = { index, lib: new Map([...index.tiles, ...gm].map((t) => [t.id, t])), buildings: new Map() };
  return library;
}
/** Load the building files the realm's fixed models need (each once). */
async function needBuildings(realm) {
  const { lib, buildings } = await loadLibrary();
  const keys = new Map();
  for (const c of Object.values(realm.cells)) {
    const e = c.tile && lib.get(c.tile);
    if (e?.kind !== "fixed") continue;
    const k = R.buildingKey(e, c);
    if (!buildings.has(k)) keys.set(k, e);
  }
  await pool([...keys].map(([k, e]) => async () => {
    const p = R.buildingPath(e, k);
    const res = await fetch(e.madeBy === "gm" ? p : modPath(p));
    if (!res.ok) throw new Error(L("Error.Building", { name: e.name, status: res.status }));
    buildings.set(k, await res.json());
  }));
}

/* ------------------------------------------------ files ------------------------------------------------ */

const FP = () => foundry.applications.apps.FilePicker.implementation;
const madeDirs = new Set();
async function ensureDir(dir) {
  if (madeDirs.has(dir)) return;
  let path = "";
  for (const part of dir.split("/")) {
    path = path ? `${path}/${part}` : part;
    try { await FP().createDirectory("data", path, { notify: false }); } catch (e) { if (!/exist/i.test(e.message)) throw e; }
  }
  madeDirs.add(dir);
}
async function pngOf(raster) {
  const c = document.createElement("canvas");
  c.width = raster.width; c.height = raster.height;
  c.getContext("2d").putImageData(new ImageData(raster.data, raster.width, raster.height), 0, 0);
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error("PNG"))), "image/png"));
}
async function upload(dir, name, blob, type) {
  const r = await FP().upload("data", dir, new File([blob], name, { type }), {}, { notify: false });
  if (!r?.path) throw new Error(L("Error.Upload", { name }));
  return r.path;
}
/** Run fns with at most n at once. */
async function pool(fns, n = 6) {
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, fns.length) }, async () => { while (i < fns.length) { const j = i++; out[j] = await fns[j](); } }));
  return out;
}

/* ------------------------------------------------ build and sync ------------------------------------------------ */

// one Tile per chunk of hexes (D-42.1); scenes built before it hold one Tile per hex (flag realmHex), replaced whole
const chunkTiles = (scene) => scene.tiles.filter((x) => x.getFlag(MODULE_ID, "realmChunk"));
const legacyHexTiles = (scene) => scene.tiles.filter((x) => x.getFlag(MODULE_ID, "realmHex"));
/** The Tile that draws hex k (its chunk's) and that hex's revision, or null. */
export function tileOfHex(scene, k) {
  const t = chunkTiles(scene).find((x) => x.getFlag(MODULE_ID, "realmChunk").hexes?.[k] !== undefined);
  return t ? { tile: t, chunk: t.getFlag(MODULE_ID, "realmChunk").id, rev: t.getFlag(MODULE_ID, "realmChunk").hexes[k] } : null;
}

/**
 * Build the realm in this browser and bring the scene to it: upload the chunks whose bytes changed, update their Tiles
 * in place, rewrite the walls and the difficult Region when they changed, store the flag. An edit builds only the
 * chunks it can reach (the realm the scene holds is the « before », realm-core buildRealm prev); force builds all.
 * @param {object} o  { gateKeys: keys whose edges must be clean (null: every hex), isolate: planted mismatch (tests),
 *                      force: build and upload every chunk, tops: hex keys whose own top picture to upload (GM tiles) }
 * @returns {{ok: boolean, reason?: string, uploaded: number, chunksBuilt: number, partial: boolean, ms: object, gate: object, tops?: object}}
 */
export async function syncRealm(scene, realm, { gateKeys = null, isolate = null, force = false, tops = [] } = {}) {
  if (!game.user.isGM) throw new Error(L("Error.GMOnly"));
  const t0 = performance.now();
  await needBuildings(realm);
  const legacy = legacyHexTiles(scene).map((t) => t.id);
  const placed = new Map(chunkTiles(scene).map((t) => [t.getFlag(MODULE_ID, "realmChunk").id, t]));
  const { lib, buildings } = await loadLibrary();
  // the stored realm is « what the Tiles show » only after a sync that finished, from this module and this library
  // (realmBuild { sig, state }): a sync that died between its Tile writes and its flag write, or a module or library
  // change, leaves another signature or « writing », and the next sync builds the whole scene
  const sig = R.buildSignature(game.modules.get(MODULE_ID)?.version ?? "dev", lib);
  const stored = scene.getFlag(MODULE_ID, "realmBuild");
  const trusted = stored?.sig === sig && stored?.state === "done";
  const before = !force && !legacy.length && placed.size && trusted ? getRealm(scene) : null;
  if (before) await needBuildings(before);
  const b = R.buildRealm(realm, lib, buildings, { isolate, prev: before });
  const t1 = performance.now();
  const bad = gateKeys ? R.mismatchesTouching(b.gate, gateKeys) : b.gate.badEdges.map((edge) => b.gate.violations.find((v) => v.edge === edge) ?? { edge });
  if (bad.length) return { ok: false, reason: L("Refused", { n: bad.length, what: bad.slice(0, 3).map((v) => `${v.edge} ${v.rule ?? ""} ${v.detail ?? ""}`).join("; ") }), gate: b.gate, ms: { build: Math.round(t1 - t0) } };

  const dir = `${DATA_DIR}/${scene.id}`;
  await ensureDir(dir);
  const g = scene.grid;
  const drawn = [...b.chunks].filter(([, c]) => c.mesh);
  const todo = drawn.filter(([id, c]) => force || legacy.length || placed.get(id)?.getFlag(MODULE_ID, "realmChunk").rev !== c.rev);
  const files = await pool(todo.map(([id, c]) => async () => {
    const name = `chunk_${id}.${c.rev}`;
    const [glb, png] = await Promise.all([upload(dir, `${name}.glb`, c.glb, "model/gltf-binary"), pngOf(c.raster).then((p) => upload(dir, `${name}.png`, p, "image/png"))]);
    return { id, c, glb, png };
  }));
  const topPaths = {};
  for (const k of tops) if (b.hexes.has(k)) topPaths[k] = await upload(dir, `top_${k.replace(",", "_")}.png`, await pngOf(b.top(k)), "image/png");
  const t2 = performance.now();
  await scene.setFlag(MODULE_ID, "realmBuild", { sig, state: "writing" });
  const creates = [], updates = [];
  const flagOf = (id, c) => ({ id, rev: c.rev, hexes: c.hexRevs });
  for (const { id, c, glb, png } of files) {
    const box = tileBox(c.mesh.bbox);
    const data = { ...box, elevation: c.mesh.bbox.bottom * (g.distance / g.size), "texture.src": png,
      [`flags.${MODULE_ID}.realmChunk`]: flagOf(id, c),
      [`flags.${L3D}.model3d`]: glb, // a flat chunk (only top faces: its sides are hidden by its neighbours) has depth 0, which 3D Canvas reads as « unset »
      // and tries to write itself on every client (a player may not): never 0
      [`flags.${L3D}.depth`]: Math.max(1, Math.round(c.mesh.bbox.depth)) };
    const t = !legacy.length && placed.get(id);
    if (t) updates.push({ _id: t.id, ...data, [`flags.${MODULE_ID}.realmChunk`]: foundry.data.operators.ForcedReplacement.create(flagOf(id, c)) });
    else creates.push(foundry.utils.expandObject({ ...data, "texture.anchorX": 0.5, "texture.anchorY": 0.5, locked: true, sort: 0,
      [`flags.${L3D}.fillType`]: "stretch", [`flags.${L3D}.autoGround`]: false, [`flags.${L3D}.autoCenter`]: false,
      [`flags.${L3D}.collision`]: true, [`flags.${L3D}.sight`]: false, [`flags.${L3D}.castShadow`]: false }));
  }
  // a chunk whose bytes did not move but whose hexes' revisions did (a change inside it that draws the same) keeps its files
  for (const [id, c] of drawn) {
    const t = placed.get(id);
    if (!legacy.length && t && !todo.some(([x]) => x === id) && JSON.stringify(t.getFlag(MODULE_ID, "realmChunk").hexes) !== JSON.stringify(c.hexRevs))
      updates.push({ _id: t.id, [`flags.${MODULE_ID}.realmChunk`]: foundry.data.operators.ForcedReplacement.create(flagOf(id, c)) });
  }
  // gone: a built chunk that draws nothing now, every chunk a whole build no longer has, and every pre-chunk hex Tile
  const gone = [...legacy, ...[...placed].filter(([id]) => (b.partial ? b.partial.has(id) && !b.chunks.get(id)?.mesh : !b.chunks.get(id)?.mesh) || legacy.length).map(([, t]) => t.id)];
  if (updates.length) await scene.updateEmbeddedDocuments("Tile", updates);
  if (creates.length) await scene.createEmbeddedDocuments("Tile", creates);
  if (gone.length) await scene.deleteEmbeddedDocuments("Tile", [...new Set(gone)]);
  const moved = await syncMovement(scene, realm, lib);
  // the whole realm replaces the stored one (a cell that became { part } must lose its old tile key), nothing else moves
  // the realm and « done » in one update: the Tiles, the walls and the flag now agree
  await scene.update({ [`flags.${MODULE_ID}.realm`]: foundry.data.operators.ForcedReplacement.create(realm), [`flags.${MODULE_ID}.realmBuild`]: { sig, state: "done" } });
  const t3 = performance.now();
  return { ok: true, uploaded: files.length, chunksBuilt: b.chunks.size, partial: !!b.partial, gate: b.gate, movement: moved,
    ...(tops.length ? { tops: topPaths } : {}),
    ms: { build: Math.round(t1 - t0), upload: Math.round(t2 - t1), documents: Math.round(t3 - t2), total: Math.round(t3 - t0) } };
}

/** Walls round the blocked cells, one Region over the difficult ones; rewritten only when their shapes changed. */
async function syncMovement(scene, realm, lib) {
  const m = R.movementShapes(realm, lib);
  // the wall data's own version is in the signature: walls written by an older version are rewritten once
  const sig = JSON.stringify({ wallData: 2, ...m });
  const meta = scene.getFlag(MODULE_ID, "realmMovement");
  if (meta?.sig === sig) return { walls: m.walls.length, difficult: m.difficult.length, changed: false };
  const oldWalls = scene.walls.filter((w) => w.getFlag(MODULE_ID, "realmWall")).map((w) => w.id);
  if (oldWalls.length) await scene.deleteEmbeddedDocuments("Wall", oldWalls);
  // 3D Canvas draws every Foundry wall as a tall 3D wall (its default style); the voxel models already show the house
  // or the boulder, so these walls act (movement, sight) but are not drawn: wall style « none » (levels-3d-preview
  // 10.6.10 wallStyleIdFor / WALL_STYLE_NONE, read 2026-12-22). Without it, white wall prisms stood round every
  // blocked cell in voxels (W299 run).
  if (m.walls.length) await scene.createEmbeddedDocuments("Wall", m.walls.map((c) => ({ c, flags: { [MODULE_ID]: { realmWall: true }, [L3D]: { wallStyle: "none" } } })));
  const oldRegions = scene.regions.filter((r) => r.getFlag(MODULE_ID, "realmDifficult")).map((r) => r.id);
  if (oldRegions.length) await scene.deleteEmbeddedDocuments("Region", oldRegions);
  if (m.difficult.length) {
    const actions = Object.keys(CONFIG.Token.movement.actions).filter((a) => { const c = CONFIG.Token.movement.actions[a]; return c.terrainAction === undefined && c.deriveTerrainDifficulty === undefined; });
    await scene.createEmbeddedDocuments("Region", [{ name: L("DifficultRegion"), color: "#b5651d",
      shapes: m.difficult.map((points) => ({ type: "polygon", points })),
      behaviors: [{ type: "modifyMovementCost", name: L("DifficultRegion"), system: { difficulties: Object.fromEntries(actions.map((a) => [a, 2])) } }],
      flags: { [MODULE_ID]: { realmDifficult: true } } }]);
  }
  await scene.setFlag(MODULE_ID, "realmMovement", { sig });
  return { walls: m.walls.length, difficult: m.difficult.length, changed: true };
}

/* ------------------------------------------------ edits and undo ------------------------------------------------ */

const undoStacks = new Map(); // scene id → [realm before each accepted edit]
const queues = new Map(); // scene id → the running edit (edits on one scene run one after the other)
export const undoDepth = (scene) => undoStacks.get(scene.id)?.length ?? 0;
export const lastResult = { value: null };

/** Every change of a scene goes through one queue (edits, undo, rebuild): each starts from the flag the previous one
 *  wrote, so none can write an older realm back over a newer one. An error is shown to the GM and returned as a
 *  refusal, never left as an unhandled promise. */
function queued(scene, fn) {
  const prev = queues.get(scene.id) ?? Promise.resolve();
  const p = prev.catch(() => {}).then(async () => {
    try { return await fn(); }
    catch (e) { ui.notifications.error(e.message); const r = { ok: false, reason: e.message }; lastResult.value = r; panel?.refresh(); return r; }
  });
  queues.set(scene.id, p);
  return p;
}

/** The cells that differ between two realms. */
const diffKeys = (a, b) => [...new Set([...Object.keys(a.cells), ...Object.keys(b.cells)])].filter((k) => JSON.stringify(a.cells[k]) !== JSON.stringify(b.cells[k]));

/** One edit (realm-core applyEdit), built, gated, synced; refused edits change nothing. Returns syncRealm's result. */
export function editRealm(scene, edit, { isolate = null } = {}) {
  return queued(scene, async () => {
    const realm = getRealm(scene);
    if (!realm) throw new Error(L("Error.NotRealm"));
    const { lib } = await loadLibrary();
    if (edit.op === "place") edit = { ...edit, entry: lib.get(edit.tile) };
    if (edit.op === "place" && !edit.entry) throw new Error(L("Error.NoTile", { id: edit.tile }));
    let applied;
    try { applied = R.applyEdit(realm, edit, lib); }
    catch (e) { // a refused edit (R on autotiled terrain, a model that does not fit) changes nothing and says why
      const r = { ok: false, refused: e.message === R.AUTOTILED ? "autotiled" : "edit", reason: e.message === R.AUTOTILED ? L("Autotiled") : e.message };
      ui.notifications.warn(r.reason); lastResult.value = r; panel?.refresh(); return r;
    }
    const { realm: next, changed } = applied;
    const r = await syncRealm(scene, next, { gateKeys: changed, isolate });
    r.changed = changed;
    if (r.ok) { const s = undoStacks.get(scene.id) ?? []; s.push(realm); undoStacks.set(scene.id, s.slice(-50)); }
    else ui.notifications.warn(r.reason);
    lastResult.value = r;
    panel?.refresh();
    return r;
  });
}

/** Ctrl+Z: the realm before the last accepted edit (gated on the cells it gives back, like an edit). */
export function undoRealm(scene) {
  return queued(scene, async () => {
    const s = undoStacks.get(scene.id) ?? [];
    if (!s.length) { ui.notifications.info(L("NothingToUndo")); return null; }
    const before = s.pop();
    const changed = diffKeys(getRealm(scene), before);
    const r = await syncRealm(scene, before, { gateKeys: changed });
    r.changed = changed;
    if (!r.ok) { s.push(before); ui.notifications.warn(r.reason); }
    lastResult.value = r;
    panel?.refresh();
    return r;
  });
}

/** « Rebuild every hex »: the current realm, every hex uploaded again (in the queue). */
export function rebuildRealm(scene) {
  return queued(scene, async () => {
    const r = await syncRealm(scene, getRealm(scene), { force: true });
    lastResult.value = r;
    panel?.refresh();
    return r;
  });
}

/* ------------------------------------------------ scenes ------------------------------------------------ */

/** Create a FoundryRealm scene from { name, shape, scale, hexSize }, build it and open it. */
export async function createRealmScene({ name, shape, scale = "local", hexSize = 200, realm = null, activate = false, tops = [] }) {
  if (!game.user.isGM) throw new Error(L("Error.GMOnly"));
  realm ??= R.newRealm({ shape, scale, hexSize });
  const errs = R.validateRealm(realm, (await loadLibrary()).lib);
  if (errs.length) throw new Error(errs.join("; "));
  const { width, height } = R.sceneSize(realm);
  const scene = await Scene.implementation.create({
    name: name || L("DefaultName"), width, height, padding: 0, backgroundColor: "#2b3a24",
    grid: { type: CONST.GRID_TYPES.HEXODDR, size: realm.hexSize, distance: realm.distance, units: realm.units },
    navigation: true, ownership: { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.OBSERVER },
    environment: { globalLight: { enabled: true } },
    // the realm is in the flag from the start: with no scene on the canvas Foundry draws a new scene at once, and every
    // client must already see a FoundryRealm scene then (the GM's editor, each computer's Voxels / 2D choice; W299 run).
    // syncRealm works from the placed tiles, not from this flag, and rewrites it whole after the build.
    flags: { [MODULE_ID]: { realm }, [L3D]: { auto3d: true, enablePlayers: true, enableFogOfWar: false } },
  });
  let r;
  try {
    if (realm.shape.type === "image" && realm.shape.src) await scene.firstLevel?.update({ "background.src": realm.shape.src });
    r = await syncRealm(scene, realm, { force: true, tops });
    if (!r.ok) throw new Error(r.reason);
  } catch (e) { await scene.delete().catch(() => {}); throw e; } // no half-built scene left behind
  if (activate) await scene.activate(); else await scene.view();
  return { scene, result: r };
}

/** The scene as one JSON file (realm-core exportRealm). */
export function exportRealmScene(scene) {
  const doc = R.exportRealm(scene.name, getRealm(scene));
  foundry.utils.saveDataToFile(JSON.stringify(doc, null, 1), "application/json", `${scene.name.slugify?.() ?? "realm"}.foundryrealm.json`);
  return doc;
}
/**
 * Import a file: a new scene, built from its cells. Two formats: a scene written by Export, or a location file (phase
 * 5e, D-43: a map any chat model wrote from the prompt kit), which goes through its verifier first.
 */
export async function importRealmText(text, { name = null } = {}) {
  if (R.isLocationText(text)) return importLocation(text, { name });
  const { lib } = await loadLibrary();
  const doc = R.importRealm(text, lib);
  return createRealmScene({ name: name ?? doc.name, realm: doc.realm });
}

let locationCheck = null; // keeps the first answer of the place being corrected: a pasted correction must not lose what it had
/**
 * A location file → a FoundryRealm scene: the verifier's gates (verify-bundle.js, the CLI's own code), the shared
 * converter, its inline buildings stored as GM tiles of this world, then the scene, whose build is the edge gate.
 * A refusal throws an error whose `verdict` is the numbered text to paste back to the model. GM only.
 */
export async function importLocation(text, { name = null, activate = false } = {}) {
  if (!game.user.isGM) throw new Error(L("Error.GMOnly"));
  const V = await loadVerifier();
  const { lib } = await loadLibrary();
  // an « enter » link finds its scene by name when exactly one FoundryRealm scene of this world has it
  const scenes = new Map();
  for (const s of game.scenes.filter(isRealmScene)) scenes.set(s.name, scenes.has(s.name) ? null : s.id);
  for (const [n, id] of scenes) if (!id) scenes.delete(n);
  locationCheck ??= V.locationSession();
  const v = locationCheck(text, { lib, scenes, paths: (id) => ({ building: `${DATA_DIR}/gm-tiles/${id}/building.json`, top: null }) });
  if (!v.ok) throw Object.assign(new Error(L("Import.LocationRefused", { n: v.errors.length })), { verdict: V.formatLocation(v) });
  const mine = v.tiles.map((t) => t.id);
  const at = new Map(mine.map((id) => [id, Object.entries(v.realm.cells).find(([, c]) => c.tile === id)[0]]));
  const store = async (tiles) => { await game.settings.set(MODULE_ID, "gmTiles", [...(game.settings.get(MODULE_ID, "gmTiles") ?? []).filter((t) => !mine.includes(t.id)), ...tiles]); resetLibrary(); };
  for (const f of v.files) {
    const dir = f.path.replace(/\/[^/]+$/, "");
    await ensureDir(dir);
    await upload(dir, "building.json", new Blob([JSON.stringify(f.doc, null, 1)], { type: "application/json" }), "application/json");
  }
  const tiles = v.tiles.map((t) => ({ ...t, via: "location", at: Date.now() }));
  if (tiles.length) await store(tiles);
  try {
    const r = await createRealmScene({ name: name ?? v.name, realm: v.realm, activate, tops: [...at.values()] });
    locationCheck.done();
    if (tiles.length) await store(tiles.map((t) => ({ ...t, top: r.result.tops?.[at.get(t.id)] ?? null })));
    return r;
  } catch (e) {
    // no scene came of it: its tiles leave the library too (their files stay in the world's data, as removeGmTile's do:
    // Foundry has no call to delete a file). A scene that was built and only failed to open keeps them.
    if (tiles.length && !game.scenes.filter((s) => Object.values(getRealm(s)?.cells ?? {}).some((c) => mine.includes(c.tile))).length) await store([]);
    throw e;
  }
}

/** The verifier's text in a window, to copy back to the model. */
const showVerdict = (title, verdict) => new foundry.applications.api.DialogV2({ window: { title }, content: `<textarea readonly rows="14" style="font-family:monospace;font-size:11px">${esc(verdict)}</textarea>`, buttons: [{ action: "ok", label: "OK", default: true }] }).render({ force: true });

async function createDialog() {
  const content = `<div class="foundryrealm-create">
    <div class="form-group"><label>${L("Create.Name")}</label><input name="name" type="text" value="${esc(L("DefaultName"))}"></div>
    <div class="form-group"><label>${L("Create.Shape")}</label><select name="shape"><option value="hexagon">${L("Create.Hexagon")}</option><option value="image">${L("Create.Image")}</option></select></div>
    <div class="form-group fr-hexagon"><label>${L("Create.Sides")}</label><span class="fr-sides">A <input name="a" type="number" min="1" max="${R.MAX_SIDE}" value="3"> B <input name="b" type="number" min="1" max="${R.MAX_SIDE}" value="4"> C <input name="c" type="number" min="1" max="${R.MAX_SIDE}" value="5"></span></div>
    <p class="hint fr-hexagon fr-count"></p>
    <div class="form-group fr-image" hidden><label>${L("Create.ImageFile")}</label><input name="src" type="text" placeholder="worlds/…/map.webp"></div>
    <div class="form-group"><label>${L("Create.HexSize")}</label><input name="hexSize" type="number" min="${R.MIN_HEX}" step="10" value="200"></div>
    <div class="form-group"><label>${L("Create.Scale")}</label><select name="scale">${Object.keys(R.SCALES).map((x) => `<option value="${x}">${L(`Scale.${x}`)}</option>`).join("")}</select></div>
  </div>`;
  const data = await foundry.applications.api.DialogV2.wait({
    window: { title: L("Create.Title") }, content, rejectClose: false,
    render: (_e, dialog) => {
      const root = dialog.element;
      const upd = () => {
        const shape = root.querySelector("[name=shape]").value;
        root.querySelectorAll(".fr-hexagon").forEach((x) => (x.hidden = shape !== "hexagon"));
        root.querySelectorAll(".fr-image").forEach((x) => (x.hidden = shape !== "image"));
        const [a, b, c] = ["a", "b", "c"].map((n) => Number(root.querySelector(`[name=${n}]`).value));
        root.querySelector(".fr-count").textContent = L("Create.Count", { n: R.hexagonCount(a, b, c) });
      };
      root.addEventListener("input", upd); upd();
    },
    buttons: [{ action: "create", label: L("Create.Button"), default: true, callback: (_e, button) => new foundry.applications.ux.FormDataExtended(button.form).object }],
  });
  if (!data) return null;
  const hexSize = Number(data.hexSize);
  let shape;
  if (data.shape === "image") {
    const tex = await foundry.canvas.loadTexture(data.src);
    if (!tex?.width) throw new Error(L("Error.Image", { src: data.src }));
    shape = { type: "image", src: data.src, width: Math.round(tex.width), height: Math.round(tex.height) };
  } else shape = { type: "hexagon", sides: [Number(data.a), Number(data.b), Number(data.c)] };
  const note = ui.notifications.info(L("Building"), { progress: true });
  try {
    const r = await createRealmScene({ name: data.name, shape, scale: data.scale, hexSize });
    note.update({ pct: 1, message: L("Created", { name: r.scene.name, n: Object.keys(getRealm(r.scene).cells).length }) });
    return r;
  } catch (e) { note.update({ pct: 1, message: e.message }); throw e; }
}

async function importDialog() {
  const layouts = game.scenes.filter((x) => x.getFlag(MODULE_ID, "village") && !isRealmScene(x));
  const content = `<div class="form-group"><label>${L("Import.File")}</label><input type="file" name="file" accept=".json,application/json"></div><p class="hint">${L("Import.Hint")}</p>
    <div class="form-group stacked"><label>${L("Import.Paste")}</label><textarea name="text" rows="5" placeholder="{ &quot;format&quot;: &quot;foundryrealm.location&quot;, … }"></textarea></div><p class="hint">${L("Import.PasteHint")}</p>
    ${layouts.length ? `<div class="form-group"><label>${L("Import.Layout")}</label><select name="layout"><option value="">—</option>${layouts.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join("")}</select></div><p class="hint">${L("Import.LayoutHint")}</p>` : ""}`;
  const pick = await foundry.applications.api.DialogV2.wait({
    window: { title: L("Import.Title") }, content, rejectClose: false,
    buttons: [{ action: "import", label: L("Import.Button"), default: true, callback: (_e, button) => ({ file: button.form.elements.file.files[0] ?? null, text: button.form.elements.text.value.trim(), layout: button.form.elements.layout?.value || null }) }],
  });
  if (pick?.layout) {
    const note = ui.notifications.info(L("Building"), { progress: true });
    try {
      const r = await importLayoutScene(game.scenes.get(pick.layout));
      note.update({ pct: 1, message: L("Imported", { name: r.scene.name }) });
      lastImport.value = r;
      return r;
    } catch (e) { note.update({ pct: 1, message: e.message }); throw e; }
  }
  const text = pick?.file ? await foundry.utils.readTextFromFile(pick.file) : pick?.text;
  if (!text) return null;
  const note = ui.notifications.info(L("Building"), { progress: true });
  try {
    const r = await importRealmText(text);
    note.update({ pct: 1, message: L("Imported", { name: r.scene.name }) });
    return r;
  } catch (e) {
    note.update({ pct: 1, message: e.message });
    if (!e.verdict) throw e;
    await showVerdict(L("Import.LocationVerdict"), e.verdict);
    return null;
  }
}


/* ------------------------------------------------ scene settings (D-40.3) ------------------------------------------------ */

/** Change fields of the realm flag that need no voxel build (level, token size, voxel toggle, entry cell), in the
 *  scene's queue so an edit running at the same time keeps them. Tokens are resized when the size changes. */
export function setRealmFields(scene, fields) {
  return queued(scene, async () => {
    if (!game.user.isGM) throw new Error(L("Error.GMOnly"));
    const realm = getRealm(scene);
    if (!realm) throw new Error(L("Error.NotRealm"));
    const next = { ...realm, ...fields };
    for (const [k, v] of Object.entries(fields)) if (v === null || v === "") delete next[k];
    if (fields.scale && !R.SCALES[fields.scale]) throw new Error(`scale ${fields.scale}`);
    if (fields.scale) Object.assign(next, R.SCALES[fields.scale]);
    const errs = R.validateRealm(next);
    if (errs.length) throw new Error(errs.join("; "));
    const before = R.tokenSize(realm);
    await scene.update({ [`flags.${MODULE_ID}.realm`]: foundry.data.operators.ForcedReplacement.create(next),
      ...(fields.scale ? { "grid.distance": next.distance, "grid.units": next.units } : {}) });
    const r = { ok: true, fields, resized: R.tokenSize(next) !== before ? await resizeTokens(scene) : 0 };
    panel?.refresh(); renderBreadcrumb();
    return r;
  });
}

/** Every token of the scene at the scene's character size (its actor's own size in spaces × the level's size). */
export async function resizeTokens(scene) {
  if (!game.user.isGM) throw new Error(L("Error.GMOnly"));
  const realm = getRealm(scene);
  if (!realm) return 0;
  const k = R.tokenSize(realm);
  const ups = [];
  for (const t of scene.tokens) {
    const base = Number(t.actor?.prototypeToken?.width) || 1;
    const w = Math.round(base * k * 1000) / 1000;
    if (Math.abs(t.width - w) < 1e-3 && Math.abs(t.height - w) < 1e-3) continue;
    // the token keeps its centre (sizes in px as Foundry computes them on hex rows)
    const o = R.tokenPx(t.width, realm.hexSize), n = R.tokenPx(w, realm.hexSize);
    const cx = t.x + o.width / 2, cy = t.y + o.height / 2;
    ups.push({ _id: t.id, width: w, height: w, x: Math.round(cx - n.width / 2), y: Math.round(cy - n.height / 2),
      ...(game.system.id === "pf2e" ? { "flags.pf2e.linkToActorSize": false } : {}) });
  }
  if (ups.length) await scene.updateEmbeddedDocuments("Token", ups);
  return ups.length;
}

/* ------------------------------------------------ nesting (D-34, D-40.2) ------------------------------------------------ */

export const getNest = (scene) => scene?.getFlag?.(MODULE_ID, "nest") ?? null;
const centreOf = (realm, k) => { const [q, r] = k.split(",").map(Number); return cubeToPoint(makeGrid("hexoddr", realm.hexSize), { q, r }); };

/** Switch the table to a scene through Foundry's own scene change: everyone when the left scene was the active one,
 *  else only this GM. */
async function goTo(from, to) {
  if (from.active) await to.activate();
  else await to.view();
}

/**
 * « Enter »: the tokens the GM chose (default: the selected ones) leave this scene by cell k and appear on the linked
 * scene's entry cell, at that scene's character size. The breadcrumb (parent scene, cell, where each token stood) is
 * written on the target scene's flag BEFORE anything moves, so it survives a reload. GM only.
 */
export async function enterScene(scene, k, { tokens = null } = {}) {
  if (!game.user.isGM) throw new Error(L("Error.GMOnly"));
  const realm = getRealm(scene);
  const link = realm && R.enterLink(realm, k);
  if (!link) throw new Error(L("Nest.NoLink"));
  const target = game.scenes.get(link.scene);
  if (!target || !isRealmScene(target)) throw new Error(L("Nest.NoTarget", { id: link.scene }));
  if (target.id === scene.id) throw new Error(L("Nest.Self"));
  const docs = (tokens ?? (canvas.scene?.id === scene.id ? canvas.tokens.controlled.map((t) => t.document) : [])).filter((d) => d?.parent?.id === scene.id);
  if (!docs.length) throw new Error(L("Nest.NoTokens"));
  const tr = getRealm(target);
  const cell = R.entryCell(tr, link);
  const size = R.tokenSize(tr);
  const c = centreOf(tr, cell);
  const offs = R.partyOffsets(docs.length, size, tr.hexSize);
  // one breadcrumb per scene: a second group entering from the same parent joins it; from another parent is refused
  // (its way back would overwrite the first group's)
  const kept = partyInside(target, scene, k);
  if (!kept) throw new Error(L("Nest.OtherParent", { name: game.scenes.get(getNest(target).parent).name }));
  const stood = docs.map((d) => ({ actorId: d.actorId, name: d.name, x: d.x, y: d.y, width: d.width, height: d.height, elevation: d.elevation ?? 0 }));
  const nest = { parent: scene.id, cell: k, at: Date.now(), by: game.user.id, tokens: [...kept, ...stood] };
  const writeNest = (n) => target.update({ [`flags.${MODULE_ID}.nest`]: foundry.data.operators.ForcedReplacement.create(n) });
  await writeNest(nest); // before anything moves: a reload or a crash midway keeps the way back
  const datas = docs.map((d, i) => {
    const o = d.toObject();
    delete o._id;
    const w = Math.round((Number(d.actor?.prototypeToken?.width) || 1) * size * 1000) / 1000;
    const px = R.tokenPx(w, tr.hexSize);
    return foundry.utils.mergeObject(o, { width: w, height: w, elevation: 0,
      x: Math.round(c.x + offs[i].x - px.width / 2), y: Math.round(c.y + offs[i].y - px.height / 2),
      [`flags.${MODULE_ID}.keepSize`]: true, ...(game.system.id === "pf2e" ? { "flags.pf2e.linkToActorSize": false } : {}) });
  });
  const made = await target.createEmbeddedDocuments("Token", datas);
  // each place it stood is tied to the token made from it: Back moves exactly those tokens
  await writeNest({ ...nest, tokens: [...kept, ...stood.map((b, i) => ({ ...b, id: made[i]?.id ?? null }))] });
  await scene.deleteEmbeddedDocuments("Token", docs.map((d) => d.id));
  await goTo(scene, target);
  return { ok: true, from: scene.id, to: target.id, cell, tokens: made.map((t) => t.id), size };
}

/**
 * Who is in a scene already, for a way in from `scene`, cell k: the breadcrumb's tokens still there; null when they came from
 * another scene that exists (their way back must stay). When that scene is gone, so is their way back: they get this one.
 */
function partyInside(target, scene, k) {
  const prev = getNest(target);
  if (!prev || R.validateNest(prev).length) return [];
  const here = prev.tokens.filter((b) => (b.id ? target.tokens.has(b.id) : target.tokens.some((t) => t.actorId === b.actorId)));
  if (prev.parent === scene.id || !here.length) return here;
  if (game.scenes.get(prev.parent)) return null;
  const realm = getRealm(scene), c = centreOf(realm, R.anchorOf(realm, k)), size = R.tokenSize(realm), offs = R.partyOffsets(here.length, size, realm.hexSize);
  return here.map((b, i) => {
    const w = Math.round((Number(game.actors?.get(b.actorId)?.prototypeToken?.width) || 1) * size * 1000) / 1000, px = R.tokenPx(w, realm.hexSize);
    return { ...b, x: Math.round(c.x + offs[i].x - px.width / 2), y: Math.round(c.y + offs[i].y - px.height / 2), width: w, height: w };
  });
}

/**
 * « Back »: the tokens of the party (the ones the breadcrumb names, by actor) go back to the parent scene where each one
 * stood when it left; the breadcrumb is cleared. Read from the scene flag, so it works after a reload. GM only.
 */
export async function backScene(scene) {
  if (!game.user.isGM) throw new Error(L("Error.GMOnly"));
  const nest = getNest(scene);
  const errs = R.validateNest(nest);
  if (errs.length) throw new Error(L("Nest.NoCrumb", { why: errs.join("; ") }));
  const parent = game.scenes.get(nest.parent);
  if (!parent) throw new Error(L("Nest.NoTarget", { id: nest.parent }));
  // the tokens Enter made (by id); a breadcrumb written before their ids (a crash midway) matches one token per entry by actor
  const pairs = [];
  const used = new Set();
  for (const b of nest.tokens) {
    const t = (b.id && scene.tokens.get(b.id)) || (!b.id && b.actorId && scene.tokens.find((x) => x.actorId === b.actorId && !used.has(x.id)));
    if (t && !used.has(t.id)) { used.add(t.id); pairs.push([t, b]); }
  }
  const here = pairs.map(([t]) => t);
  const datas = pairs.map(([t, b]) => {
    const o = t.toObject();
    delete o._id;
    return foundry.utils.mergeObject(o, { x: b.x, y: b.y, width: b.width, height: b.height, elevation: b.elevation ?? 0, [`flags.${MODULE_ID}.keepSize`]: true });
  });
  const made = datas.length ? await parent.createEmbeddedDocuments("Token", datas) : [];
  if (here.length) await scene.deleteEmbeddedDocuments("Token", here.map((t) => t.id));
  await scene.update({ [`flags.${MODULE_ID}.nest`]: new foundry.data.operators.ForcedDeletion() });
  await goTo(scene, parent);
  return { ok: true, from: scene.id, to: parent.id, cell: nest.cell, tokens: made.map((t) => t.id) };
}

/**
 * A double-click on a place (2D or voxels): the scene its cell leads to. The GM with tokens selected takes them in
 * (Enter); without any, the GM looks inside, and the way back is written so « Back » works. A player opens the scene
 * when they may see it, as a pin did. A target that is a plain scene (a pin's own scene) opens the same way.
 */
export async function openCell(scene, k) {
  const link = R.enterLink(getRealm(scene), k);
  if (!link) return null;
  const target = game.scenes.get(link.scene);
  if (!target) throw new Error(L("Nest.NoTarget", { id: link.scene }));
  if (!game.user.isGM) {
    if (!target.testUserPermission(game.user, "LIMITED")) throw new Error(L("Nest.NotYet"));
    await target.view();
    return { ok: true, from: scene.id, to: target.id, tokens: [] };
  }
  const picked = canvas.scene?.id === scene.id ? canvas.tokens.controlled.map((t) => t.document) : [];
  if (picked.length && isRealmScene(target)) return enterScene(scene, k, { tokens: picked });
  if (picked.length) ui.notifications.info(L("Nest.Plain", { name: target.name }));
  // a scene someone only looked into keeps no one: the last way in is the way back (a party inside keeps its own)
  const inside = isRealmScene(target) && partyInside(target, scene, k);
  if (inside && !(inside.length && getNest(target).parent === scene.id)) await target.update({ [`flags.${MODULE_ID}.nest`]: foundry.data.operators.ForcedReplacement.create({ parent: scene.id, cell: R.anchorOf(getRealm(scene), k), at: Date.now(), by: game.user.id, tokens: inside }) });
  await target.view();
  return { ok: true, from: scene.id, to: target.id, tokens: [] };
}

/* ------------------------------------------------ pins become tiles (phase 5f, D-46.2) ------------------------------------------------ */

const isPin = (n) => !!n.getFlag(MODULE_ID, "pin");
/** The pins a realm map can take: those of the phase 1 realm map scene and its own, with where they stand. */
export function convertiblePins(scene) {
  const old = game.scenes.get(game.settings.get(MODULE_ID, "realmSceneId")) ?? game.scenes.find((s) => s.getFlag(MODULE_ID, "role") === "realm");
  return [...new Set([old, scene])].filter(Boolean).flatMap((s) => s.notes.filter(isPin).map((note) => ({ note, id: note.uuid, name: note.text || note.entry?.name || "", x: note.x, y: note.y,
    scene: note.getFlag(MODULE_ID, "sceneId"), journal: note.entry?.uuid ?? null, from: { width: s.width, height: s.height } })));
}
/** Those with no place here: never converted, or their place was painted over or removed since. */
const waiting = (scene, all = convertiblePins(scene)) => {
  const here = new Set(Object.values(getRealm(scene)?.cells ?? {}).map((c) => c.attrs?.pin));
  return all.filter((p) => p.note.getFlag(MODULE_ID, "converted")?.scene !== scene.id || !here.has(p.id));
};
/**
 * « Convert pins »: each pin becomes an « enter scene » cell with its name, its journal and its scene; its Note stays,
 * hidden, until the GM deletes it. A pin already converted here is left alone, so running it twice changes nothing. A pin
 * whose scene is gone is reported, never dropped. Returns { ok, placed, already, lost: [names] }.
 */
export function convertPins(scene) {
  return queued(scene, async () => {
    if (!game.user.isGM) throw new Error(L("Error.GMOnly"));
    const realm = getRealm(scene);
    if (!realm) throw new Error(L("Error.NotRealm"));
    const { lib } = await loadLibrary();
    const all = convertiblePins(scene), todo = waiting(scene, all), lost = todo.filter((p) => !game.scenes.get(p.scene));
    const { realm: next, placed, already } = R.pinsToCells(realm, todo.filter((p) => !lost.includes(p)), lib);
    if (placed.length) {
      const r = await syncRealm(scene, next, { gateKeys: placed.map((p) => p.key) });
      if (!r.ok) throw new Error(r.reason);
      lastResult.value = r;
      undoStacks.delete(scene.id); // an older realm put back would drop the places while their pins are hidden
    }
    // the pins are hidden only once their cells are stored; a run that stopped in between finishes here the next time
    for (const { id, key: k } of [...placed, ...already]) await all.find((p) => p.id === id).note.setFlag(MODULE_ID, "converted", { scene: scene.id, key: k });
    if (lost.length) ui.notifications.warn(L("Pins.Lost", { names: lost.map((p) => p.name).join(", ") }));
    panel?.refresh();
    return { ok: true, placed, already: [...already, ...all.filter((p) => !todo.includes(p)).map((p) => ({ id: p.id, key: p.note.getFlag(MODULE_ID, "converted").key }))], lost: lost.map((p) => p.name) };
  });
}
/** Does a place of a realm map open this journal record? Then deleting the old pin must not delete it. */
export const recordInUse = (entry) => game.scenes.some((s) => Object.values(getRealm(s)?.cells ?? {}).some((c) => c.attrs?.journal === entry.uuid));

/* ------------------------------------------------ the names of the places ------------------------------------------------ */

/** The name a cell shows this user: a place that leads to a scene they may not see yet stays unnamed. */
export function cellLabel(scene, k) {
  const realm = getRealm(scene), c = realm?.cells?.[R.anchorOf(realm, k)];
  if (!c?.attrs?.name) return null;
  const target = c.attrs.enter && game.scenes.get(c.attrs.enter.scene);
  return game.user.isGM || !target || target.testUserPermission(game.user, "LIMITED") ? c.attrs.name : null;
}
let labels = null;
/** 2D: the name under each place of a realm map (the hexes cover the picture's own lettering). */
function drawLabels() {
  labels?.destroy({ children: true }); labels = null;
  const scene = canvas?.scene, realm = getRealm(scene);
  if (!canvas?.ready || realm?.scale !== "realm") return;
  labels = canvas.interface.addChild(new PIXI.Container());
  labels.eventMode = "none";
  const Text = foundry.canvas.containers.PreciseText;
  const put = []; // a name that would cover another goes a line lower
  for (const k of Object.keys(realm.cells)) {
    const name = !realm.cells[k].part && cellLabel(scene, k);
    if (!name) continue;
    const t = labels.addChild(new Text(name, Text.getTextStyle({ fontSize: Math.round(realm.hexSize * 0.2), fill: "#ffffff", stroke: "#101010" })));
    const c = centreOf(realm, k);
    let y = c.y + realm.hexSize * 0.3;
    while (put.some((o) => Math.abs(o.x - c.x) < (o.w + t.width) / 2 && Math.abs(o.y - y) < t.height * 0.8)) y += t.height * 0.8;
    put.push({ x: c.x, y, w: t.width });
    t.anchor.set(0.5, 0); t.position.set(c.x, y);
  }
}
let tip = null, tipAt = 0;
/** Voxels: the name of the place under the pointer, looked up at most 8 times a second and never while dragging. */
function onPointerMove(ev) {
  if (!game.Levels3DPreview?._active || getRealm(canvas?.scene)?.scale !== "realm") { tip?.remove(); tip = null; return; }
  if (ev.buttons || performance.now() - tipAt < 125) return;
  tipAt = performance.now();
  const k = overInterface(ev) ? null : pointedCell(ev), name = k && cellLabel(canvas.scene, k);
  if (!name) { tip?.remove(); tip = null; return; }
  if (!tip) { tip = document.createElement("div"); tip.id = "foundryrealm-place"; document.body.append(tip); }
  tip.textContent = name;
  tip.style.left = `${ev.clientX + 14}px`; tip.style.top = `${ev.clientY + 14}px`;
}

/** The chain of scenes the party came through, top first (each scene's breadcrumb names its parent). */
export const breadcrumb = (scene) => R.breadcrumbChain(scene?.id, (id) => { const s = game.scenes.get(id); return s && { name: s.name, nest: getNest(s) }; });

/** The breadcrumb bar every user sees at the top of a FoundryRealm scene that was entered from another; « Back » for the GM. */
function renderBreadcrumb() {
  let bar = document.getElementById("foundryrealm-breadcrumb");
  const scene = canvas?.scene;
  const chain = scene && isRealmScene(scene) && getNest(scene) ? breadcrumb(scene) : [];
  if (chain.length < 2) { bar?.remove(); return; }
  if (!bar) { bar = document.createElement("nav"); bar.id = "foundryrealm-breadcrumb"; document.body.append(bar); }
  bar.innerHTML = chain.map((c, i) => `<span class="fr-crumb ${i === chain.length - 1 ? "here" : "up"}" data-scene="${esc(c.id)}">${esc(c.name)}</span>`).join(`<i class="fa-solid fa-chevron-right"></i>`)
    + (game.user.isGM ? `<button type="button" data-fr="back"><i class="fa-solid fa-arrow-left"></i> ${L("Nest.Back")}</button>` : "");
  // anyone may look at a scene above this one (no token moves); the party itself climbs with « Back »
  bar.querySelectorAll(".fr-crumb.up").forEach((x) => x.addEventListener("click", () => {
    const s = game.scenes.get(x.dataset.scene);
    if (s?.testUserPermission(game.user, "LIMITED")) s.view(); else ui.notifications.warn(L("Nest.NotYet"));
  }));
  bar.querySelector("[data-fr=back]")?.addEventListener("click", () => backScene(scene).catch((e) => ui.notifications.warn(e.message)));
}

/* ------------------------------------------------ characters in voxels (D-35) ------------------------------------------------ */

/** « Show characters in voxel » off: 3D Canvas draws no token on that scene (the 2D map keeps them). 3D Canvas sets each
 *  token's visibility every frame (levels-3d-preview 10.6.10 Token3D#updateVisibility, read 2026-12-23), so the rule
 *  sits after it, on its prototype. */
function hideTokensIn3D(L) {
  const Token3D = L?.CONFIG?.entityClass?.Token3D;
  if (!Token3D || Token3D.prototype.__foundryrealmHide) return;
  const prev = Token3D.prototype.updateVisibility;
  Token3D.prototype.updateVisibility = function (...a) {
    const r = prev.apply(this, a);
    if (this.mesh && !R.showTokens3D(getRealm(canvas?.scene))) {
      this.mesh.visible = false;
      if (this.nameplate) this.nameplate.visible = false;
      if (this.bars) this.bars.visible = false;
      if (this.border) this.border.visible = false;
    }
    return r;
  };
  Token3D.prototype.__foundryrealmHide = true;
}

/* ------------------------------------------------ New tile (D-40.4) ------------------------------------------------ */

let verifier = null;
/** The phase 5b verifier, bundled for the browser (verify-bundle.js from voxel/building/verify.mjs). */
export async function loadVerifier() { return (verifier ??= await import("./verify-bundle.js")); }

/** Is the local watcher (voxel/foundry/watch.mjs, « Describe » with claude -p) connected to this world? */
export const watcherOnline = () => game.users.some((u) => u.active && u.getFlag?.(MODULE_ID, "watcher"));

/**
 * A pasted building file → a GM tile in this world's library: the verifier's every gate (as the library's own files
 * passed them), then the file is built alone in a ring of grass by the module's generator and the edge gate must read
 * 0 mismatched, then its building file and top picture go to the world's data (foundryrealm-realm/gm-tiles/<id>/),
 * its record to the world setting « gmTiles » with madeBy « gm ». Nothing goes into the module. GM only.
 * Returns { ok, tile?, verdict?, stage?, edges? }.
 */
export async function newTileFromFile(text, { movement = "blocked", name = null, description = null, via = "paste" } = {}) {
  if (!game.user.isGM) throw new Error(L("Error.GMOnly"));
  const V = await loadVerifier();
  const v = V.verifyText(text);
  if (!v.ok) return { ok: false, stage: v.stage, verdict: V.formatResult(v) };
  const doc = { ...v.doc, ...(name ? { name } : {}), ...(description ? { description } : {}) };
  const { lib } = await loadLibrary();
  const id = R.gmTileId(doc.name, new Set(lib.keys()));
  const dir = `${DATA_DIR}/gm-tiles/${id}`;
  // the tile alone, in a ring of grass, built and gated by the module's own generator
  const probe = R.newRealm({ shape: { type: "hexagon", sides: [3, 3, 3] }, hexSize: 200 });
  const rec0 = R.gmTileRecord(doc, { id, paths: { building: `${dir}/building.json`, top: `${dir}/top.png` }, movement, description: doc.description });
  const lib2 = new Map(lib); lib2.set(id, rec0);
  const placed = R.applyEdit(probe, { op: "place", key: "3,3", tile: id, entry: rec0 }, lib2).realm;
  const b = R.buildRealm(placed, lib2, new Map([[id, doc]]));
  if (b.gate.mismatches) return { ok: false, stage: "edges", verdict: L("NewTile.Edges", { n: b.gate.mismatches, what: b.gate.violations.slice(0, 2).map((x) => x.detail).join("; ") }) };
  await ensureDir(dir);
  await upload(dir, "building.json", new Blob([JSON.stringify(doc, null, 1)], { type: "application/json" }), "application/json");
  await upload(dir, "top.png", await pngOf(b.top("3,3")), "image/png");
  const rec = { ...rec0, via, at: Date.now() };
  const errs = R.validateGmTile(rec);
  if (errs.length) throw new Error(errs.join("; "));
  await game.settings.set(MODULE_ID, "gmTiles", [...(game.settings.get(MODULE_ID, "gmTiles") ?? []), rec]);
  resetLibrary();
  panel?.refresh();
  return { ok: true, tile: rec, edges: b.gate.edges, mismatches: 0, warnings: v.warnings ?? [] };
}

/** A GM tile out of the world's library (its files stay in the world's data). */
export async function removeGmTile(id) {
  if (!game.user.isGM) throw new Error(L("Error.GMOnly"));
  await game.settings.set(MODULE_ID, "gmTiles", (game.settings.get(MODULE_ID, "gmTiles") ?? []).filter((t) => t.id !== id));
  resetLibrary(); panel?.refresh();
}

/**
 * « From a description »: a request the local watcher answers with Claude (claude -p, the « Describe » route of phase
 * 4), on the scene's build queue as « newtile-<n> ». The watcher writes the building file it generated and checked into
 * the request; this GM client then makes the tile from it exactly as from a pasted file. Refused with the reason when
 * no watcher is connected (a server with no local watcher: use a pasted file).
 */
export async function requestNewTile(scene, { name, description, hexes = 1, shape = 0, movement = "blocked" }) {
  if (!game.user.isGM) throw new Error(L("Error.GMOnly"));
  if (!watcherOnline()) throw new Error(L("NewTile.NoWatcher"));
  const d = String(description ?? "").trim();
  if (!d) throw new Error(L("NewTile.NeedDescription"));
  const id = `newtile-${Date.now().toString(36)}`;
  await scene.update({ [`flags.${MODULE_ID}.buildQueue.${id}`]: { kind: "newtile", status: "pending", at: Date.now(), by: game.user.id, description: d, name: String(name || d.slice(0, 40)), footprint: { hexes: Number(hexes), shape: Number(shape) }, movement } });
  return id;
}
const tileRequests = new Set();
/** The watcher finished a « newtile » request: make the tile (once, on the GM who asked). */
async function onNewTileDone(scene, id, req) {
  const k = `${scene.id}:${id}`;
  if (tileRequests.has(k) || req.by !== game.user.id) return;
  tileRequests.add(k);
  const r = await newTileFromFile(JSON.stringify(req.result.file), { movement: req.movement, via: "description" });
  await scene.update({ [`flags.${MODULE_ID}.buildQueue.${id}`]: { ...req, status: r.ok ? "stored" : "failed", tile: r.tile?.id ?? null, error: r.ok ? null : r.verdict } });
  lastTile.value = { ...r, request: id };
  if (r.ok) ui.notifications.info(L("NewTile.Stored", { name: r.tile.name })); else ui.notifications.error(r.verdict);
}
export const lastTile = { value: null };
export const lastImport = { value: null };

async function newTileDialog(scene) {
  const { DialogV2 } = foundry.applications.api;
  const online = watcherOnline();
  const mv = ["blocked", "open", "difficult"].map((m) => `<option value="${m}">${L(`Movement.${m}`)}</option>`).join("");
  const r = await DialogV2.wait({
    window: { title: L("NewTile.Title") },
    content: `<div class="foundryrealm-newtile"><div class="form-group"><label>${L("NewTile.Name")}</label><input name="name" type="text"></div>
      <div class="form-group"><label>${L("NewTile.Footprint")}</label><select name="fp"><option value="1:0">1</option><option value="2:0">2 W–E</option><option value="3:2">3 W–E</option><option value="3:0">3 ▽</option></select></div>
      <div class="form-group"><label>${L("Panel.Movement")}</label><select name="movement">${mv}</select></div>
      <div class="form-group stacked"><label>${L("NewTile.Description")}</label><textarea name="description" rows="3"></textarea></div>
      <p class="hint fr-watcher">${online ? L("NewTile.WatcherOn") : L("NewTile.NoWatcher")}</p>
      <div class="form-group stacked"><label>${L("NewTile.File")}</label><textarea name="file" rows="6" placeholder="{ &quot;format&quot;: &quot;foundryrealm.building&quot;, … }"></textarea></div></div>`,
    buttons: [
      { action: "describe", label: L("NewTile.FromDescription"), icon: "fa-solid fa-wand-magic-sparkles", disabled: !online, callback: (_e, b) => ({ act: "describe", ...Object.fromEntries(new FormData(b.form)) }) },
      { action: "paste", label: L("NewTile.FromFile"), icon: "fa-solid fa-paste", default: true, callback: (_e, b) => ({ act: "paste", ...Object.fromEntries(new FormData(b.form)) }) },
    ], rejectClose: false,
  });
  if (!r || typeof r !== "object") return null;
  const [hexes, shape] = String(r.fp ?? "1:0").split(":").map(Number);
  if (r.act === "describe") { const id = await requestNewTile(scene, { name: r.name, description: r.description, hexes, shape, movement: r.movement }); ui.notifications.info(L("NewTile.Queued")); return id; }
  const res = await newTileFromFile(r.file, { movement: r.movement, name: r.name || null, description: r.description || null });
  lastTile.value = res;
  if (res.ok) ui.notifications.info(L("NewTile.Stored", { name: res.tile.name }));
  else { ui.notifications.error(L("NewTile.Refused", { stage: res.stage })); await showVerdict(L("NewTile.Verdict"), res.verdict); }
  return res;
}

/* ------------------------------------------------ import a layout scene (D-40.5) ------------------------------------------------ */

/**
 * A phase 2-5 layout scene (a village: the D-14 image grid with its establishments) → a NEW FoundryRealm scene over the
 * same map: terrain hexes become cells of the matching library terrain, each establishment a GM tile carrying its
 * generated building at every level (nothing regenerated). The GM tiles and their files stay in this world
 * (foundryrealm-realm/gm-tiles/), never in the module. The layout scene itself is left as it is.
 */
export async function importLayoutScene(source, { name = null, activate = false } = {}) {
  if (!game.user.isGM) throw new Error(L("Error.GMOnly"));
  const api = game.modules.get(MODULE_ID).api;
  const layout = api.buildLayout(source);
  const { lib } = await loadLibrary();
  const bg = source.firstLevel?.background?.src ?? source.background?.src ?? layout.scene?.background;
  const imp = R.realmFromLayout(layout, lib, { src: bg, width: source.width, height: source.height, taken: new Set(lib.keys()),
    paths: (id, l) => `${DATA_DIR}/gm-tiles/${id}/level-${l}.json` });
  for (const t of imp.tiles) { const e = R.validateGmTile(t); if (e.length) throw new Error(`${t.id}: ${e.join("; ")}`); }
  const dirs = new Set(imp.files.map((f) => f.path.replace(/\/[^/]+$/, "")));
  for (const d of dirs) await ensureDir(d);
  await pool(imp.files.map((f) => () => upload(f.path.replace(/\/[^/]+$/, ""), f.path.split("/").pop(), new Blob([JSON.stringify(f.doc)], { type: "application/json" }), "application/json")));
  const tiles = imp.tiles.map((t) => ({ ...t, from: source.id, at: Date.now() }));
  await game.settings.set(MODULE_ID, "gmTiles", [...(game.settings.get(MODULE_ID, "gmTiles") ?? []), ...tiles]);
  resetLibrary();
  const t0 = performance.now();
  // the GM tiles' top pictures: their anchor hex as built in the scene (a tile shows in the panel like any other)
  const anchors = new Map(tiles.filter((x) => x.kind === "fixed").map((t) => [t.id, Object.entries(imp.realm.cells).find(([, c]) => c.tile === t.id)?.[0]]));
  const r = await createRealmScene({ name: name ?? L("Import.LayoutName", { name: source.name }), realm: imp.realm, activate, tops: [...anchors.values()].filter(Boolean) });
  const tops = [];
  for (const t of tiles.filter((x) => x.kind === "fixed")) {
    const src = r.result.tops?.[anchors.get(t.id)];
    tops.push(src ? { ...t, top: src } : t);
  }
  await game.settings.set(MODULE_ID, "gmTiles", [...(game.settings.get(MODULE_ID, "gmTiles") ?? []).filter((x) => !tiles.some((t) => t.id === x.id)), ...tops]);
  resetLibrary();
  return { scene: r.scene, result: r.result, cells: Object.keys(imp.realm.cells).length, tiles: tiles.length, buildings: tiles.filter((t) => t.kind === "fixed").length, files: imp.files.length, skipped: imp.skipped, ms: Math.round(performance.now() - t0) };
}

/* ------------------------------------------------ the panel ------------------------------------------------ */

// `panel` is the open editor (null when closed). One RealmPanel instance lives for the whole session and every open or
// close runs in order on `panelSteps`: two instances with the same id, or an open racing a close (a scene deleted while
// the panel renders), left Foundry's registry pointing at the closed one and the editor never came back (W299 run).
let panel = null;
let panelInstance = null;
let panelSteps = Promise.resolve();
const panelStep = (fn) => (panelSteps = panelSteps.then(fn).catch((e) => console.warn(`${MODULE_ID} | panel`, e)));

class RealmPanel extends foundry.applications.api.ApplicationV2 {
  static DEFAULT_OPTIONS = {
    id: "foundryrealm-panel", classes: ["foundryrealm-panel"], tag: "aside",
    window: { title: "FOUNDRYREALM.Realm.Panel.Title", icon: "fa-solid fa-chess-rook", resizable: true },
    position: { width: 340, height: 660 },
  };
  tab = "library";
  selected = null; // cell key
  armed = null; // tile id waiting for a click on a cell
  filter = { scale: "local", category: "", search: "" };

  get scene() { return canvas?.scene; }

  refresh() { if (this.rendered) this.render(); }

  async _prepareContext() {
    const lib = await loadLibrary();
    return { lib, realm: getRealm(this.scene) };
  }

  async _renderHTML({ lib, realm }) {
    const div = document.createElement("div");
    div.className = "fr-panel";
    if (!realm) { div.innerHTML = `<p class="fr-empty">${L("Panel.NotRealm")}</p>`; return div; }
    const tabs = ["tile", "library", "grid"].map((t) => `<a class="fr-tab ${this.tab === t ? "active" : ""}" data-tab="${t}">${L(`Panel.Tab.${t}`)}</a>`).join("");
    div.innerHTML = `<nav class="fr-tabs">${tabs}</nav><section class="fr-body">${this[`_${this.tab}`](lib, realm)}</section>
      <footer class="fr-status">${this._status()}</footer>`;
    return div;
  }

  _replaceHTML(result, content) { content.replaceChildren(result); }

  _status() {
    const r = lastResult.value;
    const parts = [];
    if (this.armed) parts.push(L("Panel.Armed", { name: esc(library?.lib.get(this.armed)?.name) }));
    if (r) parts.push(r.ok ? L("Panel.LastOk", { ms: r.ms.total, n: r.uploaded, edges: r.gate.edges, bad: r.gate.mismatches }) : `<span class="fr-bad">${esc(r.reason)}</span>`);
    parts.push(L("Panel.Keys"));
    return parts.join("<br>");
  }

  _tile({ lib }, realm) {
    const doubts = R.doubtfulCells(realm).length;
    const check = doubts ? `<p class="fr-doubts">${L("Doubt.Count", { n: doubts })} <button type="button" data-do="nextdoubt"><i class="fa-solid fa-magnifying-glass-location"></i> ${L("Doubt.Next")}</button></p>` : "";
    if (!this.selected || !realm.cells[this.selected]) return `${check}<p class="fr-empty">${L("Panel.NoSelection")}</p>`;
    const rules = R.cellRules(realm, this.selected, lib);
    const c = realm.cells[rules.anchor];
    const e = rules.entry ?? {};
    const attrs = c.attrs ?? {};
    const mv = ["open", "difficult", "blocked", "swim", "climb"].map((m) => `<option value="${m}" ${rules.movement === m ? "selected" : ""}>${L(`Movement.${m}`)}${e.movement === m ? " *" : ""}</option>`).join("");
    const own = Object.entries(e.attributes ?? {}).map(([k, v]) => `<li>${esc(k)}: ${esc(typeof v === "object" ? JSON.stringify(v) : v)}</li>`).join("");
    const levels = R.tileLevels(e);
    const lvl = levels.length ? `<div class="form-group"><label>${L("Panel.Level")}</label><select data-attr="level">${levels.map((n) => `<option value="${n}" ${R.cellLevel(e, c) === n ? "selected" : ""}>${n}</option>`).join("")}</select></div>` : "";
    const link = R.enterLink(realm, rules.anchor);
    // a pin's own scene may be a plain one: it stays in the list of the cell that leads to it
    const scenes = game.scenes.filter((x) => (isRealmScene(x) || x.id === link?.scene) && x.id !== this.scene?.id);
    const enter = `<div class="form-group"><label>${L("Panel.Enter")}</label><select data-enter="scene"><option value="">${L("Panel.EnterNone")}</option>${scenes.map((x) => `<option value="${x.id}" ${link?.scene === x.id ? "selected" : ""}>${esc(x.name)}</option>`).join("")}</select></div>
      ${link && !isRealmScene(game.scenes.get(link.scene)) ? `<div class="fr-buttons"><button type="button" data-do="look"><i class="fa-solid fa-door-open"></i> ${L("Panel.OpenScene")}</button></div>` : link ? `<p class="hint">${L("Panel.EnterHint", { n: canvas.tokens?.controlled?.length ?? 0 })}</p><div class="fr-buttons"><button type="button" data-do="enter"><i class="fa-solid fa-door-open"></i> ${L("Nest.Enter")}</button></div>` : ""}`;
    const fixed = e.kind === "fixed";
    const doubt = attrs.doubt ? `<div class="fr-doubt"><p>${L("Doubt.This", { what: esc(attrs.doubt) })}</p><div class="fr-buttons"><button type="button" data-do="sure"><i class="fa-solid fa-check"></i> ${L("Doubt.Right")}</button></div></div>` : "";
    return `${check}<div class="fr-card ${e.madeBy === "gm" ? "fr-gm" : ""}">${doubt}
      ${e.top ? `<img src="${esc(e.madeBy === "gm" ? e.top : modPath(e.top))}" alt="">` : ""}
      <h3>${esc(attrs.name ?? e.name)}</h3><p>${attrs.name ? `${esc(e.name)}. ` : ""}${esc(attrs.description ?? e.description)}</p>
      ${attrs.shop?.name ? `<p class="fr-meta">${L("Panel.Shop")}: ${esc(attrs.shop.name)}${attrs.shop.description ? ` (${esc(attrs.shop.description)})` : ""}</p>` : ""}${attrs.enterName && !attrs.enter ? `<p class="fr-meta">${L("Panel.EnterName", { name: esc(attrs.enterName) })}</p>` : ""}
      <p class="fr-meta">${L("Panel.Cell")} ${esc(rules.anchor)} · ${L("Panel.Rotation")} ${esc((Number(c.rot) || 0) * 60)}° · ${esc(e.kind)}${e.kind === "terrain" ? ` (${esc(e.terrain)})` : ""}</p>
      ${own ? `<ul class="fr-attrs">${own}</ul>` : ""}
      <div class="form-group"><label>${L("Panel.Movement")}</label><select data-attr="movement">${mv}</select></div>
      <div class="form-group"><label>${L("Panel.Elevation")}</label><input type="number" data-attr="elevation" step="1" value="${esc(attrs.elevation ?? e.elevation ?? 0)}"></div>
      <div class="form-group"><label>${L("Panel.Note")}</label><input type="text" data-attr="note" value="${esc(attrs.note ?? "")}"></div>
      <div class="form-group"><label>${L("Panel.Behaviour")}</label><input type="text" disabled value="${esc(e.behaviour?.type ?? "none")}"><p class="hint">${L("Panel.BehaviourLater")}</p></div>
      ${lvl}${enter}${attrs.journal ? `<div class="fr-buttons"><button type="button" data-do="journal"><i class="fa-solid fa-book-open"></i> ${L("Panel.OpenJournal")}</button></div>` : ""}
      <div class="fr-buttons"><button type="button" data-do="rotate" ${fixed ? "" : `disabled title="${esc(L("Autotiled"))}"`}><i class="fa-solid fa-rotate-right"></i> ${L("Panel.Rotate")}</button>
      <button type="button" data-do="remove"><i class="fa-solid fa-eraser"></i> ${L("Panel.Remove")}</button></div></div>`;
  }

  _library({ lib, index }, realm) {
    if (!this.filter.touched) this.filter.scale = R.libraryScale(realm?.scale);
    const cats = index.categories.filter((c) => c.scale === this.filter.scale);
    const scales = ["local", "realm"].map((s) => `<a class="fr-scale ${this.filter.scale === s ? "active" : ""}" data-scale="${s}">${L(`Scale.${s}`)}</a>`).join("");
    const gmCat = [...lib.values()].some((t) => t.madeBy === "gm" && t.scale === this.filter.scale) ? [{ id: "gm", name: L("Panel.GmTiles") }] : [];
    const catTabs = [`<a class="fr-cat ${!this.filter.category ? "active" : ""}" data-cat="">${L("Panel.All")}</a>`, ...[...gmCat, ...cats].map((c) => `<a class="fr-cat ${c.id === "gm" ? "fr-gm" : ""} ${this.filter.category === c.id ? "active" : ""}" data-cat="${esc(c.id)}">${esc(c.name)}</a>`)].join("");
    const cards = [...lib.values()].filter((t) => t.scale === this.filter.scale && (!this.filter.category || (this.filter.category === "gm" ? t.madeBy === "gm" : t.category === this.filter.category))).map((t) =>
      `<figure class="fr-libcard ${t.madeBy === "gm" ? "fr-gm" : ""} ${this.armed === t.id ? "armed" : ""}" draggable="true" data-tile="${esc(t.id)}" data-search="${esc(`${t.name} ${t.description} ${t.category}`.toLowerCase())}" title="${esc(t.description)}">
        ${t.top ? `<img src="${esc(t.madeBy === "gm" ? t.top : modPath(t.top))}" alt="" loading="lazy" draggable="false">` : `<div class="fr-noimg"></div>`}
        <figcaption>${esc(t.name)}</figcaption></figure>`).join("");
    return `<div class="fr-scales">${scales}</div><div class="fr-buttons"><button type="button" data-do="newtile"><i class="fa-solid fa-plus"></i> ${L("NewTile.Button")}</button></div><div class="fr-cats">${catTabs}</div>
      <input type="search" class="fr-search" placeholder="${L("Panel.Search")}" value="${esc(this.filter.search)}">
      <div class="fr-cards">${cards}</div>`;
  }

  _grid(_ctx, realm) {
    const n = Object.keys(realm.cells).length;
    const shape = realm.shape.type === "hexagon" ? `${L("Create.Hexagon")}: A ${esc(realm.shape.sides?.[0])}, B ${esc(realm.shape.sides?.[1])}, C ${esc(realm.shape.sides?.[2])}` : realm.shape.type === "rect" ? `${esc(realm.shape.cols)} × ${esc(realm.shape.rows)}` : `${L("Create.Image")}: ${esc(realm.shape.src)}`;
    return `<dl class="fr-grid"><dt>${L("Create.Shape")}</dt><dd>${shape}</dd>
      <dt>${L("Create.HexSize")}</dt><dd>${esc(realm.hexSize)} px = ${esc(realm.distance)} ${esc(realm.units)}</dd>
      <dt>${L("Panel.Cells")}</dt><dd>${n}</dd>
      <dt>${L("Panel.Undo")}</dt><dd>${undoDepth(this.scene)}</dd><dt>${L("Panel.Entry")}</dt><dd>${esc(R.entryCell(realm))}${realm.entry ? "" : ` (${L("Panel.EntryAuto")})`}</dd></dl>
      <div class="form-group"><label>${L("Create.Scale")}</label><select data-realm="scale">${Object.keys(R.SCALES).map((x) => `<option value="${x}" ${realm.scale === x ? "selected" : ""}>${L(`Scale.${x}`)}</option>`).join("")}</select></div>
      <div class="form-group"><label>${L("Panel.TokenSize")}</label><input type="number" data-realm="tokenSize" min="0.1" max="4" step="0.05" value="${realm.tokenSize ?? ""}" placeholder="${+R.defaultTokenSize(realm).toFixed(3)}"><p class="hint">${L("Panel.TokenSizeHint", { size: +R.tokenSize(realm).toFixed(3) })}</p></div>
      <div class="form-group"><label>${L("Panel.Show3D")}</label><input type="checkbox" data-realm="showTokens3D" ${R.showTokens3D(realm) ? "checked" : ""}></div>
      ${getNest(this.scene) ? `<p class="fr-crumbs">${breadcrumb(this.scene).map((c) => esc(c.name)).join(" › ")}</p>` : ""}
      ${realm.scale === "realm" && waiting(this.scene).length ? `<p class="hint">${L("Pins.Hint", { n: waiting(this.scene).length })}</p><div class="fr-buttons"><button type="button" data-do="pins"><i class="fa-solid fa-map-location-dot"></i> ${L("Pins.Convert")}</button></div>` : ""}
      <div class="fr-buttons"><button type="button" data-do="export"><i class="fa-solid fa-file-export"></i> ${L("Panel.Export")}</button>
      <button type="button" data-do="rebuild"><i class="fa-solid fa-cubes"></i> ${L("Panel.Rebuild")}</button>
      ${this.selected ? `<button type="button" data-do="entry"><i class="fa-solid fa-location-dot"></i> ${L("Panel.SetEntry")}</button>` : ""}
      ${getNest(this.scene) ? `<button type="button" data-do="back"><i class="fa-solid fa-arrow-left"></i> ${L("Nest.Back")}</button>` : ""}</div>`;
  }

  _onRender() {
    const el = this.element;
    el.querySelectorAll(".fr-tab").forEach((a) => a.addEventListener("click", () => { this.tab = a.dataset.tab; this.render(); }));
    el.querySelectorAll(".fr-scale").forEach((a) => a.addEventListener("click", () => { this.filter.scale = a.dataset.scale; this.filter.touched = true; this.filter.category = ""; this.render(); }));
    el.querySelectorAll(".fr-cat").forEach((a) => a.addEventListener("click", () => { this.filter.category = a.dataset.cat; this.render(); }));
    const search = el.querySelector(".fr-search");
    const applySearch = () => { const q = this.filter.search.trim().toLowerCase(); el.querySelectorAll(".fr-libcard").forEach((c) => (c.hidden = !!q && !c.dataset.search.includes(q))); };
    search?.addEventListener("input", () => { this.filter.search = search.value; applySearch(); });
    applySearch();
    el.querySelectorAll(".fr-libcard").forEach((c) => {
      c.addEventListener("dragstart", (ev) => ev.dataTransfer.setData("text/plain", JSON.stringify({ type: "FoundryRealmTile", id: c.dataset.tile })));
      c.addEventListener("click", () => { this.armed = this.armed === c.dataset.tile ? null : c.dataset.tile; this.render(); });
    });
    el.querySelectorAll("[data-attr]").forEach((i) => i.addEventListener("change", () => {
      const v = ["elevation", "level"].includes(i.dataset.attr) ? (i.value === "" ? "" : Math.round(Number(i.value))) : i.value;
      editRealm(this.scene, { op: "attrs", key: this.selected, attrs: { [i.dataset.attr]: v } });
    }));
    el.querySelectorAll("[data-enter=scene]").forEach((i) => i.addEventListener("change", () =>
      editRealm(this.scene, { op: "attrs", key: this.selected, attrs: { enter: i.value ? { scene: i.value } : "" } })));
    el.querySelectorAll("[data-realm]").forEach((i) => i.addEventListener("change", () => {
      const f = i.dataset.realm;
      const v = f === "showTokens3D" ? (i.checked ? null : false) : f === "tokenSize" ? (i.value === "" ? null : Number(i.value)) : i.value;
      setRealmFields(this.scene, { [f]: v });
    }));
    el.querySelectorAll("[data-do]").forEach((b) => b.addEventListener("click", () => this._do(b.dataset.do)));
  }

  _do(what) {
    const s = this.scene;
    if (what === "rotate" && this.selected) return editRealm(s, { op: "rotate", key: this.selected });
    if (what === "remove" && this.selected) return editRealm(s, { op: "remove", key: this.selected });
    if (what === "export") return exportRealmScene(s);
    if (what === "rebuild") return rebuildRealm(s);
    const warn = (p) => Promise.resolve(p).catch((e) => ui.notifications.warn(e.message));
    if (what === "enter" && this.selected) return warn(enterScene(s, this.selected));
    if (what === "back") return warn(backScene(s));
    if (what === "entry" && this.selected) return warn(setRealmFields(s, { entry: R.anchorOf(getRealm(s), this.selected) }));
    if (what === "look" && this.selected) return warn(openCell(s, this.selected));
    if (what === "journal" && this.selected) { const r = getRealm(s); return warn(fromUuid(r.cells[R.anchorOf(r, this.selected)].attrs.journal).then((d) => { if (!d) throw new Error(L("Pins.NoJournal")); return d.sheet.render(true); })); }
    if (what === "sure" && this.selected) return editRealm(s, { op: "attrs", key: this.selected, attrs: { doubt: null } });
    if (what === "pins") return convertPins(s).then((r) => { if (r.ok) ui.notifications.info(L("Pins.Done", { n: r.placed.length, already: r.already.length })); });
    if (what === "nextdoubt") return this._nextDoubt();
    if (what === "newtile") return warn(newTileDialog(s));
  }

  /** The next cell the draft was not sure of, after the selected one, brought to the middle of the view. */
  _nextDoubt() {
    const realm = getRealm(this.scene), all = R.doubtfulCells(realm);
    if (!all.length) return;
    const k = all[(all.indexOf(this.selected) + 1) % all.length], c = centreOf(realm, k);
    this.selected = k;
    highlight(this.scene, k);
    canvas.animatePan({ x: c.x, y: c.y, duration: 250 });
    this.render();
  }

  /** A cell clicked on the canvas: place the armed tile there, else select it. */
  async cellClicked(k) {
    if (this.armed) await editRealm(this.scene, { op: "place", key: k, tile: this.armed });
    this.selected = k;
    highlight(this.scene, k);
    if (!this.armed) this.tab = "tile";
    this.render();
  }

  setPosition(pos) {
    // docked right: beside the sidebar, below the top of the window
    const sidebar = document.getElementById("sidebar")?.getBoundingClientRect();
    const right = sidebar?.width ? window.innerWidth - sidebar.left : 0;
    return super.setPosition({ ...pos, left: Math.max(0, window.innerWidth - right - (pos?.width ?? this.position.width) - 8), top: 8 });
  }

  async close(o) { panel = null; highlight(this.scene, null); return super.close(o); }
}

export async function openPanel() {
  if (!game.user.isGM) return null;
  panel = panelInstance ??= new RealmPanel();
  await panelStep(async () => { if (panel === panelInstance) await panelInstance.render({ force: true }); });
  return panel;
}
export async function closePanel() {
  panel = null;
  await panelStep(async () => { if (!panel && panelInstance?.rendered) await panelInstance.close(); });
}
export const getPanel = () => panel;

/* ------------------------------------------------ the canvas ------------------------------------------------ */

function cellAt(scene, point) {
  const realm = getRealm(scene);
  if (!realm) return null;
  const h = hexOfPoint(makeGrid("hexoddr", realm.hexSize), point);
  const k = hexKey(h.q, h.r);
  return realm.cells[k] ? k : null;
}

function highlight(scene, k) {
  const layer = canvas?.interface?.grid;
  if (!layer) return;
  const name = "foundryrealm-selected";
  if (!layer.highlightLayers?.[name]) layer.addHighlightLayer(name);
  layer.clearHighlightLayer(name);
  if (!k || !scene || scene !== canvas.scene) return;
  const [q, r] = k.split(",").map(Number);
  const c = cubeToPoint(makeGrid("hexoddr", getRealm(scene).hexSize), { q, r });
  const tl = canvas.grid.getTopLeftPoint(c);
  layer.highlightPosition(name, { x: tl.x, y: tl.y, color: 0xffd27a, border: 0xffd27a, alpha: 0.25 });
}

/** Is a placeable the GM works with (a token, a note, a light…) under this point? Then the click is Foundry's own. */
function placeableAt(p) {
  for (const layer of [canvas.tokens, canvas.notes, canvas.lighting, canvas.sounds, canvas.templates]) {
    for (const o of layer?.placeables ?? []) if (o.visible !== false && o.bounds?.contains?.(p.x, p.y)) return true;
  }
  return false;
}

function onCanvasPointer(ev) {
  if (!panel || ev.button !== 0 || ev.shiftKey || ev.ctrlKey || ev.altKey || !isRealmScene(canvas.scene)) return;
  const p = canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY });
  if (placeableAt(p)) return; // selecting or dragging a token never selects or paints a cell
  const k = cellAt(canvas.scene, p);
  if (k) panel.cellClicked(k).catch((e) => ui.notifications.error(e.message));
}

/** The windows, the sidebar and the controls keep their own clicks. */
const overInterface = (ev) => !!ev.target?.closest?.(".application, #interface .ui-control, #sidebar, #controls, #navigation, #players, #hotbar, nav, aside, form");
/** The cell under the pointer, on the 2D map or on the voxels. */
function pointedCell(ev) {
  const p = game.Levels3DPreview?._active ? voxelPointAt(ev.clientX, ev.clientY)
    : ev.target === canvas.app?.view ? canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY }) : null;
  return p ? cellAt(canvas.scene, p) : null;
}
function onDoubleClick(ev) {
  if (!canvas?.ready || !isRealmScene(canvas.scene) || panel?.armed || overInterface(ev)) return;
  if (!game.Levels3DPreview?._active && (canvas.tokens?.hover || canvas.notes?.hover)) return; // theirs comes first
  const k = pointedCell(ev);
  if (!k || !R.enterLink(getRealm(canvas.scene), k)) return;
  ev.stopPropagation();
  openCell(canvas.scene, k).catch((e) => ui.notifications.warn(e.message));
}

/* ------------------------------------------------ hooks ------------------------------------------------ */

export function registerRealm() {
  Hooks.once("init", () => {
    game.settings.register(MODULE_ID, "gmTiles", { scope: "world", config: false, type: Array, default: [] });
    const P = CONST.KEYBINDING_PRECEDENCE.PRIORITY;
    const active = () => game.user.isGM && panel && isRealmScene(canvas?.scene) && !document.activeElement?.matches?.("input, textarea, select, [contenteditable]");
    const sel = () => panel?.selected;
    game.keybindings.register(MODULE_ID, "realmRotate", { name: "FOUNDRYREALM.Realm.Key.Rotate", editable: [{ key: "KeyR" }], precedence: P, restricted: true,
      onDown: () => { if (!active() || !sel()) return false; editRealm(canvas.scene, { op: "rotate", key: sel() }); return true; } });
    // Delete and Ctrl+Z are core Foundry's too (delete / undo the controlled placeables): ours only while nothing is
    // controlled on the active layer, so a selected token is still deleted, and an edit of a wall still undone, by core
    const free = () => !(canvas?.activeLayer?.controlled?.length);
    game.keybindings.register(MODULE_ID, "realmRemove", { name: "FOUNDRYREALM.Realm.Key.Remove", editable: [{ key: "Delete" }], precedence: P, restricted: true,
      onDown: () => { if (!active() || !sel() || !free()) return false; editRealm(canvas.scene, { op: "remove", key: sel() }); return true; } });
    game.keybindings.register(MODULE_ID, "realmUndo", { name: "FOUNDRYREALM.Realm.Key.Undo", editable: [{ key: "KeyZ", modifiers: ["Control"] }], precedence: P, restricted: true,
      onDown: () => { if (!active() || !undoDepth(canvas.scene) || !free()) return false; undoRealm(canvas.scene); return true; } });
    game.keybindings.register(MODULE_ID, "realmDisarm", { name: "FOUNDRYREALM.Realm.Key.Disarm", editable: [{ key: "Escape" }], precedence: P, restricted: true,
      onDown: () => { if (!panel?.armed) return false; panel.armed = null; panel.render(); return true; } });
  });

  // the two buttons under the Scenes sidebar's own create buttons
  Hooks.on("renderSceneDirectory", (_app, html) => {
    if (!game.user.isGM) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    const actions = root?.querySelector(".header-actions");
    if (!actions || root.querySelector(".foundryrealm-scene-actions")) return;
    const row = document.createElement("div");
    row.className = "header-actions action-buttons flexrow foundryrealm-scene-actions";
    row.innerHTML = `<button type="button" data-fr="create"><i class="fa-solid fa-chess-rook" inert></i><span>${L("Sidebar.Create")}</span></button>
      <button type="button" data-fr="import"><i class="fa-solid fa-file-import" inert></i><span>${L("Sidebar.Import")}</span></button>`;
    row.querySelector("[data-fr=create]").addEventListener("click", () => createDialog().catch((e) => ui.notifications.error(e.message)));
    row.querySelector("[data-fr=import]").addEventListener("click", () => importDialog().catch((e) => ui.notifications.error(e.message)));
    actions.after(row);
  });

  // a library card dropped on the canvas
  Hooks.on("dropCanvasData", (cv, data) => {
    if (data?.type !== "FoundryRealmTile" || !game.user.isGM || !isRealmScene(cv.scene)) return;
    const k = cellAt(cv.scene, { x: data.x, y: data.y });
    if (k) editRealm(cv.scene, { op: "place", key: k, tile: data.id }).then(() => { if (panel) { panel.selected = k; highlight(cv.scene, k); panel.render(); } });
    return false;
  });

  // the editor opens by itself for the GM on a FoundryRealm scene, and the canvas clicks go to it
  Hooks.on("canvasReady", (cv) => {
    const view = cv.app?.canvas ?? cv.app?.view;
    if (view && !view.__foundryrealmRealm) { view.addEventListener("pointerdown", onCanvasPointer); view.__foundryrealmRealm = true; }
    renderBreadcrumb();
    drawLabels();
    hideTokensIn3D(game.Levels3DPreview);
    if (!game.user.isGM) return;
    if (cv.scene && isRealmScene(cv.scene)) openPanel().catch((e) => console.warn(`${MODULE_ID} | panel`, e));
    else closePanel();
  });
  Hooks.on("canvasTearDown", () => { labels = null; }); // Foundry destroys the interface group and what it holds
  Hooks.once("ready", () => { window.addEventListener("dblclick", onDoubleClick, true); window.addEventListener("pointermove", onPointerMove, { passive: true }); });
  // a converted pin's note stays in the world, out of sight, until the GM deletes it (D-46.2)
  Hooks.on("refreshNote", (note) => { if (note.document.getFlag(MODULE_ID, "converted")) note.visible = false; });
  Hooks.on("updateNote", (note, change) => { if (foundry.utils.hasProperty(change, `flags.${MODULE_ID}`)) note.object?.renderFlags?.set({ refreshVisibility: true }); });
  // characters in voxels (D-35): the rule goes on 3D Canvas's token class as soon as it exists
  Hooks.once("3DCanvasReady", (L) => hideTokensIn3D(L));
  // the breadcrumb follows its flag; a « newtile » the watcher finished becomes a GM tile on the GM who asked
  Hooks.on("updateScene", (scene, change) => {
    if (change && "ownership" in change) drawLabels(); // a place revealed or hidden: its name follows on every screen
    const f = change?.flags?.[MODULE_ID];
    if (!f) return;
    if (scene.id === canvas?.scene?.id && ("nest" in f || "-=nest" in f || "realm" in f || Object.keys(f).length)) renderBreadcrumb();
    if (scene.id === canvas?.scene?.id && "realm" in f) drawLabels();
    if (!game.user.isGM || !f.buildQueue) return;
    for (const id of Object.keys(f.buildQueue)) {
      const req = scene.getFlag(MODULE_ID, "buildQueue")?.[id];
      if (req?.kind === "newtile" && req.status === "done" && req.result?.file) onNewTileDone(scene, id, req).catch((e) => ui.notifications.error(e.message));
      // a watcher failure (this client's own refusals were already shown by onNewTileDone, which sets req.tile)
      if (req?.kind === "newtile" && req.status === "failed" && req.by === game.user.id && req.tile === undefined) ui.notifications.error(req.error ?? "New tile failed");
    }
  });

  // the panel stays docked left of the sidebar when the sidebar opens or closes, and goes with its scene
  Hooks.on("collapseSidebar", () => setTimeout(() => panel?.rendered && panel.setPosition(), 450));
  Hooks.on("deleteScene", (scene) => { if (panel && (!canvas.scene || scene.id === canvas.scene.id)) closePanel(); });
  // the editor follows the realm flag too: with no scene on the canvas, Foundry draws a new scene as soon as it is
  // created, before syncRealm writes its flag, so canvasReady saw a plain scene and the editor never opened (W299 run)
  Hooks.on("updateScene", (scene, change) => {
    if (!game.user.isGM || scene.id !== canvas?.scene?.id || !foundry.utils.hasProperty(change, `flags.${MODULE_ID}`)) return;
    if (isRealmScene(scene) && !panel) openPanel().catch((e) => console.warn(`${MODULE_ID} | panel`, e));
  });

  // the editor button for the GM on a FoundryRealm scene (in the token tools)
  Hooks.on("getSceneControlButtons", (controls) => {
    if (!game.user.isGM || !isRealmScene(canvas?.scene) || !controls.tokens?.tools) return;
    const n = Object.keys(controls.tokens.tools).length;
    controls.tokens.tools.foundryrealmEditor = { name: "foundryrealmEditor", order: n + 2, title: "FOUNDRYREALM.Realm.Panel.Title",
      icon: "fa-solid fa-chess-rook", button: true, onChange: () => (panel ? closePanel() : openPanel()) };
  });
}

export { R as realmCore };
