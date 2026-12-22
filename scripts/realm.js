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
//   previous state (the GM reads why). Otherwise each hex whose bytes changed is uploaded to the world's data
//   (FilePicker.upload, GM only: foundryrealm-realm/<scene id>/) and its Tile updated in place: one Tile per cell,
//   its texture the hex's top picture (the 2D view) and its 3D Canvas model the hex's mesh (the voxel view). Players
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

let library = null; // { index, lib: Map id → entry, buildings: Map id → doc }
/** The shipped library (module/library/index.json) plus the world's GM-made tiles (setting « gmTiles », part 2). */
export async function loadLibrary() {
  if (library) return library;
  const res = await fetch(modPath("library/index.json"));
  if (!res.ok) throw new Error(L("Error.Library", { status: res.status }));
  const index = await res.json();
  const gm = (game.settings.get(MODULE_ID, "gmTiles") ?? []).map((t) => ({ ...t, madeBy: "gm" }));
  library = { index, lib: new Map([...index.tiles, ...gm].map((t) => [t.id, t])), buildings: new Map() };
  return library;
}
/** Load the building files the realm's fixed models need (each once). */
async function needBuildings(realm) {
  const { lib, buildings } = await loadLibrary();
  const ids = new Set(Object.values(realm.cells).filter((c) => c.tile).map((c) => c.tile).filter((id) => lib.get(id)?.kind === "fixed" && !buildings.has(id)));
  await Promise.all([...ids].map(async (id) => {
    const e = lib.get(id);
    const res = await fetch(e.madeBy === "gm" ? e.building : modPath(e.building));
    if (!res.ok) throw new Error(L("Error.Building", { name: e.name, status: res.status }));
    buildings.set(id, await res.json());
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

const hexTiles = (scene) => scene.tiles.filter((x) => x.getFlag(MODULE_ID, "realmHex"));

/**
 * Build the realm in this browser and bring the scene to it: upload the hexes whose bytes changed, update their Tiles
 * in place, rewrite the walls and the difficult Region when they changed, store the flag.
 * @param {object} o  { gateKeys: keys whose edges must be clean (null: every hex), isolate: planted mismatch (tests),
 *                      force: re-upload every hex }
 * @returns {{ok: boolean, reason?: string, uploaded: number, ms: object, gate: object}}
 */
export async function syncRealm(scene, realm, { gateKeys = null, isolate = null, force = false } = {}) {
  if (!game.user.isGM) throw new Error(L("Error.GMOnly"));
  const t0 = performance.now();
  await needBuildings(realm);
  const { lib, buildings } = await loadLibrary();
  const b = R.buildRealm(realm, lib, buildings, { isolate });
  const t1 = performance.now();
  const bad = gateKeys ? R.mismatchesTouching(b.gate, gateKeys) : b.gate.badEdges.map((edge) => b.gate.violations.find((v) => v.edge === edge) ?? { edge });
  if (bad.length) return { ok: false, reason: L("Refused", { n: bad.length, what: bad.slice(0, 3).map((v) => `${v.edge} ${v.rule ?? ""} ${v.detail ?? ""}`).join("; ") }), gate: b.gate, ms: { build: t1 - t0 } };

  const dir = `${DATA_DIR}/${scene.id}`;
  await ensureDir(dir);
  const g = scene.grid;
  const placed = new Map(hexTiles(scene).map((t) => [t.getFlag(MODULE_ID, "realmHex").key, t]));
  const todo = [...b.hexes].filter(([k, h]) => force || placed.get(k)?.getFlag(MODULE_ID, "realmHex").rev !== h.rev);
  const files = await pool(todo.map(([k, h]) => async () => {
    const name = `${k.replace(",", "_")}.${h.rev}`;
    const [glb, png] = await Promise.all([upload(dir, `${name}.glb`, h.glb, "model/gltf-binary"), pngOf(h.raster).then((p) => upload(dir, `${name}.png`, p, "image/png"))]);
    return { k, h, glb, png };
  }));
  const t2 = performance.now();
  const creates = [], updates = [];
  for (const { k, h, glb, png } of files) {
    const box = tileBox(h.mesh.bbox);
    const data = { ...box, elevation: h.mesh.bbox.bottom * (g.distance / g.size), "texture.src": png,
      [`flags.${MODULE_ID}.realmHex`]: { key: k, rev: h.rev },
      [`flags.${L3D}.model3d`]: glb, // a flat hex (only top faces: its sides are hidden by its neighbours) has depth 0, which 3D Canvas reads as « unset »
      // and tries to write itself on every client (a player may not): never 0
      [`flags.${L3D}.depth`]: Math.max(1, Math.round(h.mesh.bbox.depth)) };
    const t = placed.get(k);
    if (t) updates.push({ _id: t.id, ...data });
    else creates.push(foundry.utils.expandObject({ ...data, "texture.anchorX": 0.5, "texture.anchorY": 0.5, locked: true, sort: 0,
      [`flags.${L3D}.fillType`]: "stretch", [`flags.${L3D}.autoGround`]: false, [`flags.${L3D}.autoCenter`]: false,
      [`flags.${L3D}.collision`]: true, [`flags.${L3D}.sight`]: false, [`flags.${L3D}.castShadow`]: false }));
  }
  const gone = [...placed].filter(([k]) => !b.hexes.has(k)).map(([, t]) => t.id);
  if (updates.length) await scene.updateEmbeddedDocuments("Tile", updates);
  if (creates.length) await scene.createEmbeddedDocuments("Tile", creates);
  if (gone.length) await scene.deleteEmbeddedDocuments("Tile", gone);
  const moved = await syncMovement(scene, realm, lib);
  // the whole realm replaces the stored one (a cell that became { part } must lose its old tile key), nothing else moves
  await scene.update({ [`flags.${MODULE_ID}.realm`]: foundry.data.operators.ForcedReplacement.create(realm) });
  const t3 = performance.now();
  return { ok: true, uploaded: files.length, gate: b.gate, movement: moved, ms: { build: Math.round(t1 - t0), upload: Math.round(t2 - t1), documents: Math.round(t3 - t2), total: Math.round(t3 - t0) } };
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
    const { realm: next, changed } = R.applyEdit(realm, edit);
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
export async function createRealmScene({ name, shape, scale = "local", hexSize = 200, realm = null, activate = false }) {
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
    r = await syncRealm(scene, realm, { force: true });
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
/** Import a file written by Export: a new scene, built from its cells. */
export async function importRealmText(text, { name = null } = {}) {
  const { lib } = await loadLibrary();
  const doc = R.importRealm(text, lib);
  return createRealmScene({ name: name ?? doc.name, realm: doc.realm });
}

async function createDialog() {
  const content = `<div class="foundryrealm-create">
    <div class="form-group"><label>${L("Create.Name")}</label><input name="name" type="text" value="${esc(L("DefaultName"))}"></div>
    <div class="form-group"><label>${L("Create.Shape")}</label><select name="shape"><option value="hexagon">${L("Create.Hexagon")}</option><option value="image">${L("Create.Image")}</option></select></div>
    <div class="form-group fr-hexagon"><label>${L("Create.Sides")}</label><span class="fr-sides">A <input name="a" type="number" min="1" max="${R.MAX_SIDE}" value="3"> B <input name="b" type="number" min="1" max="${R.MAX_SIDE}" value="4"> C <input name="c" type="number" min="1" max="${R.MAX_SIDE}" value="5"></span></div>
    <p class="hint fr-hexagon fr-count"></p>
    <div class="form-group fr-image" hidden><label>${L("Create.ImageFile")}</label><input name="src" type="text" placeholder="worlds/…/map.webp"></div>
    <div class="form-group"><label>${L("Create.HexSize")}</label><input name="hexSize" type="number" min="${R.MIN_HEX}" step="10" value="200"></div>
    <div class="form-group"><label>${L("Create.Scale")}</label><select name="scale"><option value="local">${L("Scale.local")}</option><option value="realm">${L("Scale.realm")}</option></select></div>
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
  const content = `<div class="form-group"><label>${L("Import.File")}</label><input type="file" name="file" accept=".json,application/json"></div><p class="hint">${L("Import.Hint")}</p>`;
  const file = await foundry.applications.api.DialogV2.wait({
    window: { title: L("Import.Title") }, content, rejectClose: false,
    buttons: [{ action: "import", label: L("Import.Button"), default: true, callback: (_e, button) => button.form.elements.file.files[0] ?? null }],
  });
  if (!file) return null;
  const r = await importRealmText(await foundry.utils.readTextFromFile(file));
  ui.notifications.info(L("Imported", { name: r.scene.name }));
  return r;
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
    if (!this.selected || !realm.cells[this.selected]) return `<p class="fr-empty">${L("Panel.NoSelection")}</p>`;
    const rules = R.cellRules(realm, this.selected, lib);
    const c = realm.cells[rules.anchor];
    const e = rules.entry ?? {};
    const attrs = c.attrs ?? {};
    const mv = ["open", "difficult", "blocked", "swim", "climb"].map((m) => `<option value="${m}" ${rules.movement === m ? "selected" : ""}>${L(`Movement.${m}`)}${e.movement === m ? " *" : ""}</option>`).join("");
    const own = Object.entries(e.attributes ?? {}).map(([k, v]) => `<li>${esc(k)}: ${esc(typeof v === "object" ? JSON.stringify(v) : v)}</li>`).join("");
    return `<div class="fr-card ${e.madeBy === "gm" ? "fr-gm" : ""}">
      ${e.top ? `<img src="${esc(e.madeBy === "gm" ? e.top : modPath(e.top))}" alt="">` : ""}
      <h3>${esc(e.name)}</h3><p>${esc(e.description)}</p>
      <p class="fr-meta">${L("Panel.Cell")} ${esc(rules.anchor)} · ${L("Panel.Rotation")} ${esc((Number(c.rot) || 0) * 60)}° · ${esc(e.kind)}${e.kind === "terrain" ? ` (${esc(e.terrain)})` : ""}</p>
      ${own ? `<ul class="fr-attrs">${own}</ul>` : ""}
      <div class="form-group"><label>${L("Panel.Movement")}</label><select data-attr="movement">${mv}</select></div>
      <div class="form-group"><label>${L("Panel.Elevation")}</label><input type="number" data-attr="elevation" step="1" value="${esc(attrs.elevation ?? e.elevation ?? 0)}"></div>
      <div class="form-group"><label>${L("Panel.Note")}</label><input type="text" data-attr="note" value="${esc(attrs.note ?? "")}"></div>
      <div class="form-group"><label>${L("Panel.Behaviour")}</label><input type="text" disabled value="${esc(e.behaviour?.type ?? "none")}"><p class="hint">${L("Panel.BehaviourLater")}</p></div>
      <div class="fr-buttons"><button type="button" data-do="rotate"><i class="fa-solid fa-rotate-right"></i> ${L("Panel.Rotate")}</button>
      <button type="button" data-do="remove"><i class="fa-solid fa-eraser"></i> ${L("Panel.Remove")}</button></div></div>`;
  }

  _library({ lib, index }) {
    const cats = index.categories.filter((c) => c.scale === this.filter.scale);
    const scales = ["local", "realm"].map((s) => `<a class="fr-scale ${this.filter.scale === s ? "active" : ""}" data-scale="${s}">${L(`Scale.${s}`)}</a>`).join("");
    const catTabs = [`<a class="fr-cat ${!this.filter.category ? "active" : ""}" data-cat="">${L("Panel.All")}</a>`, ...cats.map((c) => `<a class="fr-cat ${this.filter.category === c.id ? "active" : ""}" data-cat="${esc(c.id)}">${esc(c.name)}</a>`)].join("");
    const cards = [...lib.values()].filter((t) => t.scale === this.filter.scale && (!this.filter.category || t.category === this.filter.category)).map((t) =>
      `<figure class="fr-libcard ${t.madeBy === "gm" ? "fr-gm" : ""} ${this.armed === t.id ? "armed" : ""}" draggable="true" data-tile="${esc(t.id)}" data-search="${esc(`${t.name} ${t.description} ${t.category}`.toLowerCase())}" title="${esc(t.description)}">
        ${t.top ? `<img src="${esc(t.madeBy === "gm" ? t.top : modPath(t.top))}" alt="" loading="lazy" draggable="false">` : `<div class="fr-noimg"></div>`}
        <figcaption>${esc(t.name)}</figcaption></figure>`).join("");
    return `<div class="fr-scales">${scales}</div><div class="fr-cats">${catTabs}</div>
      <input type="search" class="fr-search" placeholder="${L("Panel.Search")}" value="${esc(this.filter.search)}">
      <div class="fr-cards">${cards}</div>`;
  }

  _grid(_ctx, realm) {
    const n = Object.keys(realm.cells).length;
    const shape = realm.shape.type === "hexagon" ? `${L("Create.Hexagon")}: A ${esc(realm.shape.sides?.[0])}, B ${esc(realm.shape.sides?.[1])}, C ${esc(realm.shape.sides?.[2])}` : `${L("Create.Image")}: ${esc(realm.shape.src)}`;
    return `<dl class="fr-grid"><dt>${L("Create.Shape")}</dt><dd>${shape}</dd>
      <dt>${L("Create.HexSize")}</dt><dd>${esc(realm.hexSize)} px = ${esc(realm.distance)} ${esc(realm.units)}</dd>
      <dt>${L("Create.Scale")}</dt><dd>${L(`Scale.${realm.scale}`)}</dd><dt>${L("Panel.Cells")}</dt><dd>${n}</dd>
      <dt>${L("Panel.Undo")}</dt><dd>${undoDepth(this.scene)}</dd></dl>
      <div class="fr-buttons"><button type="button" data-do="export"><i class="fa-solid fa-file-export"></i> ${L("Panel.Export")}</button>
      <button type="button" data-do="rebuild"><i class="fa-solid fa-cubes"></i> ${L("Panel.Rebuild")}</button></div>`;
  }

  _onRender() {
    const el = this.element;
    el.querySelectorAll(".fr-tab").forEach((a) => a.addEventListener("click", () => { this.tab = a.dataset.tab; this.render(); }));
    el.querySelectorAll(".fr-scale").forEach((a) => a.addEventListener("click", () => { this.filter.scale = a.dataset.scale; this.filter.category = ""; this.render(); }));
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
      const v = i.dataset.attr === "elevation" ? (i.value === "" ? "" : Math.round(Number(i.value))) : i.value;
      editRealm(this.scene, { op: "attrs", key: this.selected, attrs: { [i.dataset.attr]: v } });
    }));
    el.querySelectorAll("[data-do]").forEach((b) => b.addEventListener("click", () => this._do(b.dataset.do)));
  }

  _do(what) {
    const s = this.scene;
    if (what === "rotate" && this.selected) return editRealm(s, { op: "rotate", key: this.selected });
    if (what === "remove" && this.selected) return editRealm(s, { op: "remove", key: this.selected });
    if (what === "export") return exportRealmScene(s);
    if (what === "rebuild") return rebuildRealm(s);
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
    if (!game.user.isGM) return;
    if (cv.scene && isRealmScene(cv.scene)) openPanel().catch((e) => console.warn(`${MODULE_ID} | panel`, e));
    else closePanel();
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
