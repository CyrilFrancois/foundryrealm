// FoundryRealm phase 2 (0.2.0): a village as a hex map.
// A pin's linked scene gets the GM's village image as background under Foundry's core hex grid; the GM paints
// establishments as footprints of several hexes and sets free-form hex fields (terrain, elevation). Nothing here applies
// a rule (D-1); the data is render-agnostic (D-6) so a later 3D view reads the same record.
//
// Data: one record per scene in flags.foundryrealm.village (validated before every write by validateVillage):
//   { schema: 1, grid: {type, size}, showOutlines: bool,
//     establishments: [{ id, name, description, level, footprint: [{q, r}], rotation (0-5, 60° steps), origin?, anchor?: {x, y},
//                        assets: { "<level>": { image2d, model3d?, floors: [{name, height}] } } }],
//     hexes: [{ q, r, terrain?, confidence?, elevation?, description? }],  // only hexes holding a field
//     layout?: { mask, gridSize, sampledAt, hexes, doubtful } }            // the last terrain-mask run
// Tokens keep Foundry's own position. `description` is the GM's words (the later voxel generation's input).
// Hexes are addressed in axial q, r: HexagonalGrid#offsetToCube of the grid offset (s = -q - r is not stored).
// APIs used (Foundry v14 build 371, read in the shipped source common/grid/hexagonal.mjs, client/canvas/layers/ and
// https://foundryvtt.com/api/classes/foundry.grid.HexagonalGrid.html on 2026-12-16): Scene#grid (a BaseGrid),
// HexagonalGrid#getOffset/offsetToCube/cubeToOffset/getVertices/getCenterPoint, CONFIG.Canvas.layers,
// InteractionLayer#_onClickLeft, the getSceneControlButtons and updateScene hooks.

import { describeBuildingDialog, pasteBuildingDialog, restoreBuildingDialog } from "./building.js";

export const MODULE_ID = "foundryrealm";
export const SCHEMA = 1;
export const DEFAULT_HEX_SIZE = 200; // D-15: the village battle maps use 200 px squares
export const MIN_HEX_SIZE = 50;      // « Foundry Virtual Tabletop enforces a minimum grid size of 50px »
                                     // (https://foundryvtt.com/article/scenes/, read 2026-12-16)
const t = (key, data) => (data ? game.i18n.format(`FOUNDRYREALM.${key}`, data) : game.i18n.localize(`FOUNDRYREALM.${key}`));
const isInt = (n) => Number.isInteger(n);

// The fixed terrain vocabulary and each keyword's colour in a terrain mask (module data, no campaign content).
// scripts/terrain-mask.py reads this list between the markers: one source for both.
// TERRAINS-BEGIN
export const TERRAINS = [
  {"terrain": "void", "rgb": [0, 0, 0]},
  {"terrain": "grass", "rgb": [110, 190, 70]},
  {"terrain": "field", "rgb": [230, 200, 60]},
  {"terrain": "road", "rgb": [150, 110, 70]},
  {"terrain": "plaza", "rgb": [200, 160, 120]},
  {"terrain": "water", "rgb": [40, 120, 230]},
  {"terrain": "forest", "rgb": [20, 90, 30]},
  {"terrain": "rock", "rgb": [150, 150, 150]},
  {"terrain": "wall", "rgb": [90, 40, 20]},
  {"terrain": "building", "rgb": [220, 40, 40]}
];
// TERRAINS-END
export const TERRAIN_KEYS = TERRAINS.map((x) => x.terrain);
export const DOUBTFUL_BELOW = 0.6; // a hex whose majority terrain covers under 60 % of it is doubtful
const hexKey = ({ q, r }) => `${q},${r}`;

/* ---------------------------------------- The record ---------------------------------------- */

function isHexGridType(type) {
  const G = CONST.GRID_TYPES;
  return [G.HEXODDR, G.HEXEVENR, G.HEXODDQ, G.HEXEVENQ].includes(type);
}

/** A copy of the scene's village record, or null when the scene is not a village. */
export function getVillage(scene) {
  const v = scene?.getFlag?.(MODULE_ID, "village");
  return v ? foundry.utils.deepClone(v) : null;
}

function emptyVillage(scene) {
  return { schema: SCHEMA, grid: { type: scene.grid.type, size: scene.grid.size }, showOutlines: true,
    establishments: [], hexes: [] };
}

/**
 * Check a village record's shape and its one invariant (a hex belongs to at most one establishment).
 * Every write goes through it, so a broken record is never stored by this module.
 * @param {object} v
 * @returns {string[]} the problems found; empty when the record is valid
 */
export function validateVillage(v) {
  const err = [];
  if (!v || typeof v !== "object") return ["record is not an object"];
  if (v.schema !== SCHEMA) err.push(`schema must be ${SCHEMA}`);
  if (!v.grid || !isHexGridType(v.grid.type)) err.push("grid.type must be a hex grid type");
  if (!v.grid || !isInt(v.grid.size) || v.grid.size < MIN_HEX_SIZE) err.push(`grid.size must be an integer >= ${MIN_HEX_SIZE}`);
  if (typeof v.showOutlines !== "boolean") err.push("showOutlines must be true or false");
  if (!Array.isArray(v.establishments)) err.push("establishments must be a list");
  if (!Array.isArray(v.hexes)) err.push("hexes must be a list");
  if (err.length) return err;
  const owner = new Map();
  const ids = new Set();
  for (const [n, e] of v.establishments.entries()) {
    const at = `establishments[${n}]`;
    if (!e || typeof e !== "object") { err.push(`${at} is not an object`); continue; }
    if (typeof e.id !== "string" || !e.id) err.push(`${at}.id must be a non-empty text`);
    else if (ids.has(e.id)) err.push(`${at}.id ${e.id} is used twice`);
    ids.add(e.id);
    if (typeof e.name !== "string" || !e.name.trim()) err.push(`${at}.name must be a non-empty text`);
    if (typeof e.description !== "string") err.push(`${at}.description must be a text (empty allowed)`);
    if (e.origin !== undefined && e.origin !== "mask") err.push(`${at}.origin must be "mask" when present`);
    if (e.anchor !== undefined && !(e.anchor && Number.isFinite(e.anchor.x) && Number.isFinite(e.anchor.y))) err.push(`${at}.anchor must hold numbers x, y when present`);
    if (!isInt(e.level) || e.level < 1) err.push(`${at}.level must be an integer >= 1`);
    if (!isInt(e.rotation) || e.rotation < 0 || e.rotation > 5) err.push(`${at}.rotation must be 0 to 5 (60° steps)`);
    if (e.journal !== undefined && (typeof e.journal !== "string" || !e.journal)) err.push(`${at}.journal must be a document UUID when present`);
    if (!Array.isArray(e.footprint)) err.push(`${at}.footprint must be a list`);
    else {
      const own = new Set();
      for (const h of e.footprint) {
        if (!h || !isInt(h.q) || !isInt(h.r)) { err.push(`${at}.footprint holds a hex without integer q, r`); continue; }
        const k = hexKey(h);
        if (own.has(k)) err.push(`${at}.footprint lists hex ${k} twice`);
        own.add(k);
        if (owner.has(k)) err.push(`hex ${k} belongs to both ${owner.get(k)} and ${e.id}`);
        else owner.set(k, e.id);
      }
    }
    if (!e.assets || typeof e.assets !== "object" || Array.isArray(e.assets)) err.push(`${at}.assets must be an object keyed by level`);
    else {
      if (isInt(e.level) && !e.assets[String(e.level)]) err.push(`${at}.assets has no entry for its level ${e.level}`);
      for (const [lvl, a] of Object.entries(e.assets)) {
        const al = `${at}.assets.${lvl}`;
        if (!/^[1-9]\d*$/.test(lvl)) err.push(`${al}: the key must be a level number`);
        if (!a || typeof a.image2d !== "string") { err.push(`${al}.image2d must be a text (empty allowed)`); continue; }
        if (a.model3d !== undefined && typeof a.model3d !== "string") err.push(`${al}.model3d must be a text when present`);
        if (!Array.isArray(a.floors)) err.push(`${al}.floors must be a list`);
        else for (const f of a.floors) {
          if (!f || typeof f.name !== "string" || typeof f.height !== "number" || !(f.height >= 0)) err.push(`${al}.floors holds a floor without a name and a height >= 0`);
        }
      }
    }
  }
  const seen = new Set();
  for (const [n, h] of v.hexes.entries()) {
    const at = `hexes[${n}]`;
    if (!h || !isInt(h.q) || !isInt(h.r)) { err.push(`${at} needs integer q, r`); continue; }
    const k = hexKey(h);
    if (seen.has(k)) err.push(`${at}: hex ${k} listed twice`);
    seen.add(k);
    if (h.terrain !== undefined && !TERRAIN_KEYS.includes(h.terrain)) err.push(`${at}.terrain must be one of ${TERRAIN_KEYS.join(", ")} when present`);
    if (h.confidence !== undefined && !(typeof h.confidence === "number" && h.confidence >= 0 && h.confidence <= 1)) err.push(`${at}.confidence must be 0 to 1 when present`);
    if (h.confidence !== undefined && h.terrain === undefined) err.push(`${at}.confidence without a terrain`);
    if (h.elevation !== undefined && !isInt(h.elevation)) err.push(`${at}.elevation must be an integer when present`);
    if (h.description !== undefined && (typeof h.description !== "string" || !h.description.trim())) err.push(`${at}.description must be a non-empty text when present`);
    if (h.terrain === undefined && h.elevation === undefined && h.description === undefined) err.push(`${at} holds no field (an empty hex is not stored)`);
  }
  if (v.layout !== undefined) {
    const l = v.layout;
    if (!l || typeof l.mask !== "string" || !isInt(l.gridSize) || !isInt(l.hexes) || !isInt(l.doubtful) || typeof l.sampledAt !== "string") {
      err.push("layout must hold mask, gridSize, hexes, doubtful and sampledAt");
    }
  }
  return err;
}

// Writes are queued: each one reads the record as the previous write left it (two fast clicks never lose one).
let writeQueue = Promise.resolve();

/**
 * Change a scene's village record: fn edits a copy, the result is validated, then stored. Throws on an invalid result
 * (nothing is stored then).
 * @param {Scene} scene
 * @param {(v: object) => any} fn
 */
function enqueue(run) {
  const p = writeQueue.then(run, run);
  writeQueue = p.catch(() => null);
  return p;
}

function mutate(scene, fn) {
  return enqueue(async () => {
    if (!game.user.isGM) throw new Error(t("Error.GMOnly"));
    const v = getVillage(scene);
    if (!v) throw new Error(t("Village.Error.NotVillage", { name: scene?.name ?? "?" }));
    const out = await fn(v);
    const problems = validateVillage(v);
    if (problems.length) throw new Error(t("Village.Error.Invalid", { problems: problems.join("; ") }));
    // Lists are replaced whole on update (foundry.utils.mergeObject keeps arrays as given), so a removal sticks.
    await scene.update({ [`flags.${MODULE_ID}.village`]: v });
    return out;
  });
}

/* ---------------------------------------- Hex addressing ---------------------------------------- */

/** Axial q, r of the hex under a canvas point, or null outside the scene's map rectangle. */
export function hexAtPoint(scene, { x, y }) {
  const rect = scene.dimensions?.sceneRect;
  if (rect && !rect.contains(x, y)) return null;
  const o = scene.grid.getOffset({ x, y });
  // A hex whose centre is off the map is not a map hex (mapHexes, the export): it cannot be painted either.
  const c = scene.grid.getCenterPoint(o);
  if (rect && !rect.contains(c.x, c.y)) return null;
  const { q, r } = scene.grid.offsetToCube(o);
  return { q, r };
}

/** Centre point (canvas pixels) of an axial hex. */
export function hexCenter(scene, { q, r }) {
  return scene.grid.getCenterPoint(scene.grid.cubeToOffset({ q, r }));
}

function hexVertices(scene, { q, r }) {
  return scene.grid.getVertices(scene.grid.cubeToOffset({ q, r }));
}

/* ---------------------------------------- Read API (phase 3 and 8) ---------------------------------------- */

/** Every establishment of a village scene (copies), in creation order. */
export function getEstablishments(scene) {
  return getVillage(scene)?.establishments ?? [];
}

/** The establishment whose footprint holds hex q, r, or null. */
export function establishmentAt(scene, q, r) {
  const k = hexKey({ q, r });
  return getEstablishments(scene).find((e) => e.footprint.some((h) => hexKey(h) === k)) ?? null;
}

/**
 * Everything known about one hex: its axial and offset address, its centre, its fields and its establishment.
 * @returns {{q, r, i, j, x, y, terrain: string|null, confidence: number|null, elevation: number|null,
 *   description: string, establishmentId: string|null}|null}  confidence: share of the hex the mask's majority terrain
 *   covers (null when the GM set the terrain or no mask ran)
 */
export function getHex(scene, q, r) {
  const v = getVillage(scene);
  if (!v) return null;
  const fields = v.hexes.find((h) => h.q === q && h.r === r) ?? {};
  const { i, j } = scene.grid.cubeToOffset({ q, r });
  const { x, y } = hexCenter(scene, { q, r });
  const est = v.establishments.find((e) => e.footprint.some((h) => h.q === q && h.r === r));
  return { q, r, i, j, x, y, terrain: fields.terrain ?? null, confidence: fields.confidence ?? null,
    elevation: fields.elevation ?? null, description: fields.description ?? "", establishmentId: est?.id ?? null };
}

/* ---------------------------------------- Write API (GM) ---------------------------------------- */

/** Is this scene one the GM may turn into a village (a pin's linked scene, or a village already)? */
export function canBeVillage(scene) {
  return !!scene && (scene.getFlag(MODULE_ID, "role") === "pin-scene" || !!getVillage(scene));
}

/**
 * Make a pin's linked scene a village map, or change its image or hex size: the image becomes the background at its
 * own size under a core hex grid. Running it again keeps the scene, its establishments and its hex fields.
 * @param {Scene} scene
 * @param {string} src            image path, as the FilePicker returns it
 * @param {object} [options]
 * @param {number} [options.gridSize]  hex size in px (default: the village's, else 200)
 * @param {{width:number,height:number}} [options.size]  image size, when the caller already measured it
 */
export async function setVillageMap(scene, src, { gridSize, size } = {}) {
  if (!game.user.isGM) throw new Error(t("Error.GMOnly"));
  if (!canBeVillage(scene)) throw new Error(t("Village.Error.NotPinScene", { name: scene?.name ?? "?" }));
  src = String(src ?? "").trim();
  if (!src) throw new Error(t("Village.Error.NoImage"));
  if (gridSize !== undefined) {
    gridSize = Math.round(Number(gridSize));
    if (!isInt(gridSize) || gridSize < MIN_HEX_SIZE) throw new Error(t("Village.Error.HexSize", { min: MIN_HEX_SIZE }));
  }
  const { width, height } = size ?? await imageSize(src);
  // In the write queue: a field or footprint write in flight is never overwritten by this whole-record write.
  return enqueue(async () => {
    const before = getVillage(scene);
    gridSize ??= before?.grid.size ?? DEFAULT_HEX_SIZE;
    const type = isHexGridType(scene.grid.type) ? scene.grid.type : CONST.GRID_TYPES.HEXODDR;
    // Hex records are keyed by q, r, which name another place once the hex size changes. Scene#grid is a new
    // object after the update (client/documents/scene.mjs builds it from the scene's data), so the old one still
    // answers in the old geometry and every record moves by area.
    // The old grid is rebuilt from the record (not taken from the scene, whose grid may have been changed in the scene
    // settings since the record was written).
    const oldGrid = before ? gridOf(before.grid, scene) : null;
    await scene.update({ width, height, padding: 0, grid: { type, size: gridSize } });
    await scene.firstLevel.update({ "background.src": src });
    const v = before ?? emptyVillage(scene);
    const moved = !!before && (before.grid.size !== scene.grid.size || before.grid.type !== scene.grid.type);
    const remap = { establishments: 0, hexes: 0 };
    if (moved) remap.hexes = remapVillage(scene, oldGrid, v, remap);
    v.grid = { type: scene.grid.type, size: scene.grid.size };
    const problems = validateVillage(v);
    if (problems.length) throw new Error(t("Village.Error.Invalid", { problems: problems.join("; ") }));
    await scene.update({ [`flags.${MODULE_ID}.village`]: v });
    return { scene, moved, remap };
  });
}

/**
 * Move a village's footprints and hex fields from an old grid to the scene's new one, by area: a new hex takes the
 * establishment and the fields of the old hex under its centre. An old hex no new centre fell into (the new hexes are
 * larger) still passes its fields, and an establishment left with no hex still gets one: the new hex under its old
 * centre, when free. Nothing the GM wrote is dropped while the map still holds its place.
 * @returns {number} the new hexes holding a field
 */
/** A hex grid object for a record's {type, size}, in the scene's frame (padding 0, as setVillageMap sets it). */
function gridOf({ type, size }, scene) {
  const T = CONST.GRID_TYPES;
  return new foundry.grid.HexagonalGrid({ size, distance: scene.grid.distance, units: scene.grid.units,
    columns: type === T.HEXODDQ || type === T.HEXEVENQ, even: type === T.HEXEVENR || type === T.HEXEVENQ });
}

function remapVillage(scene, oldGrid, v, remap) {
  const grid = scene.grid;
  const oldKey = (pt) => hexKey(oldGrid.offsetToCube(oldGrid.getOffset(pt)));
  const owner = new Map();
  for (const e of v.establishments) for (const h of e.footprint) owner.set(hexKey(h), e);
  const fields = new Map(v.hexes.map((h) => [hexKey(h), h]));
  const fp = new Map(v.establishments.map((e) => [e, []]));
  const next = new Map();
  const reached = new Set();
  // Several old hexes landing in one new hex: the first terrain, the highest elevation, every distinct description.
  const copy = (rec, h) => {
    if (h.terrain !== undefined && rec.terrain === undefined) {
      rec.terrain = h.terrain;
      if (h.confidence !== undefined) rec.confidence = h.confidence;
    }
    if (h.elevation !== undefined) rec.elevation = Math.max(rec.elevation ?? h.elevation, h.elevation);
    if (h.description !== undefined) {
      const parts = rec.description ? rec.description.split("\n") : [];
      if (!parts.includes(h.description)) rec.description = [...parts, h.description].join("\n");
    }
  };
  const taken = new Set();
  for (const o of mapHexes(scene)) {
    const c = grid.getCenterPoint(o);
    const k = oldKey(c);
    const { q, r } = grid.offsetToCube(o);
    const e = owner.get(k);
    if (e) { fp.get(e).push({ q, r }); taken.add(hexKey({ q, r })); }
    const h = fields.get(k);
    if (h) { reached.add(k); const rec = { q, r }; copy(rec, h); next.set(hexKey(rec), rec); }
  }
  for (const [k, h] of fields) {
    if (reached.has(k)) continue;
    const nh = hexAtPoint(scene, oldGrid.getCenterPoint(oldGrid.cubeToOffset(h)));
    if (!nh) continue; // its place is off the new map
    const rec = next.get(hexKey(nh)) ?? { q: nh.q, r: nh.r };
    copy(rec, h);
    next.set(hexKey(rec), rec);
  }
  for (const e of v.establishments) {
    if (!fp.get(e).length && e.footprint.length) {
      const nh = hexAtPoint(scene, oldGrid.getCenterPoint(oldGrid.cubeToOffset(e.footprint[0])));
      if (nh && !taken.has(hexKey(nh))) { fp.get(e).push(nh); taken.add(hexKey(nh)); }
    }
    e.footprint = fp.get(e);
    remap.establishments++;
  }
  v.hexes = [...next.values()];
  return v.hexes.length;
}

async function imageSize(src) {
  const tex = await foundry.canvas.loadTexture(src);
  if (!tex?.width) throw new Error(t("Error.ImageLoad", { src }));
  return { width: Math.round(tex.width), height: Math.round(tex.height) };
}

/** Add an establishment with an empty footprint; returns it. */
export async function createEstablishment(scene, { name, level = 1 } = {}) {
  name = String(name ?? "").trim();
  if (!name) throw new Error(t("Village.Error.NoName"));
  return mutate(scene, (v) => {
    const e = { id: foundry.utils.randomID(), name, description: "", level, footprint: [], rotation: 0,
      assets: { [String(level)]: { image2d: "", floors: [] } } };
    v.establishments.push(e);
    return e;
  });
}

function findEst(v, id) {
  const e = v.establishments.find((x) => x.id === id);
  if (!e) throw new Error(t("Village.Error.NoEstablishment", { id }));
  return e;
}

/** Rename an establishment, set its description, rotation (0-5), level (an assets entry is added for a new level) or linked journal. */
export async function updateEstablishment(scene, id, { name, description, rotation, level, journal } = {}) {
  return mutate(scene, (v) => {
    const e = findEst(v, id);
    // Any GM edit makes a mask building the GM's: a mask rerun then keeps it whole (its anchor stops a duplicate),
    // even when the rerun's blobs no longer give it a hex of its own.
    delete e.origin;
    if (name !== undefined) e.name = String(name).trim();
    if (description !== undefined) e.description = String(description ?? "").trim();
    if (rotation !== undefined) e.rotation = ((Math.round(Number(rotation)) % 6) + 6) % 6;
    // phase 5: the journal page a click on the building opens (a UUID; empty unlinks it)
    if (journal !== undefined) { if (journal) e.journal = String(journal); else delete e.journal; }
    if (level !== undefined) {
      e.level = Math.round(Number(level));
      e.assets[String(e.level)] ??= { image2d: "", floors: [] };
    }
    return foundry.utils.deepClone(e);
  });
}

/**
 * Phase 4: store a building generated from the GM's description as the establishment's next level (n + 1), with its
 * parts spec (assets[n+1].building) and floors; levels above n (left by a restore) are dropped, level n stays as the
 * one « Restore » goes back to. Returns the new level.
 */
export async function setBuildingLevel(scene, id, { spec, floors = [], description } = {}) {
  return mutate(scene, (v) => {
    const e = findEst(v, id);
    delete e.origin;
    const n = e.level + 1;
    for (const k of Object.keys(e.assets)) if (Number(k) >= n) delete e.assets[k];
    e.assets[String(n)] = { image2d: "", floors: floors.map((f) => ({ name: String(f.name), height: Number(f.height) })), building: spec,
      ...(description !== undefined ? { description: String(description).trim() } : {}) };
    e.level = n;
    if (description !== undefined) e.description = String(description).trim();
    return n;
  });
}

/** Phase 4: go back to the previous level (n − 1); level n is kept above it. Returns the level now shown. */
export async function restoreBuildingLevel(scene, id) {
  return mutate(scene, (v) => {
    const e = findEst(v, id);
    if (!(e.level > 1) || !e.assets[String(e.level - 1)]) throw new Error(t("Building.NoPrevious", { name: e.name }));
    e.level -= 1;
    const d = e.assets[String(e.level)].description;
    if (typeof d === "string") e.description = d;
    return e.level;
  });
}

/**
 * Phase 4, the watcher's rollback: the establishment's level, assets and description go back exactly to the snapshot
 * taken before a level the scene gate refused (levels a restore had kept above it included). Returns the level shown.
 */
export async function revertBuildingLevel(scene, id, snap) {
  return mutate(scene, (v) => {
    const e = findEst(v, id);
    e.level = snap.level;
    e.assets = foundry.utils.deepClone(snap.assets);
    if (snap.description !== undefined) e.description = snap.description;
    return e.level;
  });
}

export async function deleteEstablishment(scene, id) {
  return mutate(scene, (v) => {
    findEst(v, id);
    v.establishments = v.establishments.filter((e) => e.id !== id);
  });
}

/**
 * Add hex q, r to an establishment's footprint, or remove it when it is already there.
 * A hex of another establishment is refused (a hex belongs to at most one establishment).
 * @returns {Promise<"added"|"removed">}
 */
export async function toggleFootprintHex(scene, id, { q, r }) {
  return mutate(scene, (v) => {
    const e = findEst(v, id);
    const k = hexKey({ q, r });
    const other = v.establishments.find((x) => x.id !== id && x.footprint.some((h) => hexKey(h) === k));
    if (other) throw new Error(t("Village.Error.HexTaken", { hex: k, name: other.name }));
    // A footprint the GM edits is the GM's: a mask rerun keeps it (its anchor stays, so the mask's building is not
    // made a second time).
    delete e.origin;
    const n = e.footprint.findIndex((h) => hexKey(h) === k);
    if (n >= 0) { e.footprint.splice(n, 1); return "removed"; }
    e.footprint.push({ q, r });
    return "added";
  });
}

/**
 * Set terrain, elevation and/or description on hexes. A value of "" or null clears that field; undefined leaves it.
 * A terrain set by the GM drops the mask's confidence (the GM's word is certain). A hex left with no field is removed.
 */
export async function setHexFields(scene, hexes, { terrain, elevation, description } = {}) {
  return mutate(scene, (v) => {
    for (const { q, r } of hexes) {
      let h = v.hexes.find((x) => x.q === q && x.r === r);
      if (!h) { h = { q, r }; v.hexes.push(h); }
      if (terrain !== undefined) {
        const tx = String(terrain ?? "").trim();
        if (tx) h.terrain = tx; else delete h.terrain;
        delete h.confidence;
      }
      if (description !== undefined) {
        const d = String(description ?? "").trim();
        if (d) h.description = d; else delete h.description;
      }
      if (elevation !== undefined) {
        if (elevation === "" || elevation === null) delete h.elevation;
        else {
          const n = Number(elevation);
          if (!isInt(n)) throw new Error(t("Village.Error.Elevation"));
          h.elevation = n;
        }
      }
    }
    v.hexes = v.hexes.filter((h) => h.terrain !== undefined || h.elevation !== undefined || h.description !== undefined);
  });
}

/** Show or hide the establishments' outlines for players (the GM sees them while the village tools are open). */
export async function setOutlinesShown(scene, shown) {
  return mutate(scene, (v) => { v.showOutlines = !!shown; });
}

/* ---------------------------------------- Layout from a terrain mask ---------------------------------------- */

/** Every offset {i, j} of the grid whose hex centre lies on the map (the scene rectangle). */
export function mapHexes(scene) {
  const grid = scene.grid;
  const rect = scene.dimensions.sceneRect;
  const [i0, j0, i1, j1] = grid.getOffsetRange(rect);
  const out = [];
  for (let i = i0; i < i1; i++) {
    for (let j = j0; j < j1; j++) {
      const c = grid.getCenterPoint({ i, j });
      if (rect.contains(c.x, c.y)) out.push({ i, j });
    }
  }
  return out;
}

/** Decode a mask image in the browser only (never as a GPU texture: a 12000×8000 mask would take ~490 MB there). */
async function loadMaskImage(src) {
  const img = new Image();
  img.crossOrigin = "anonymous";
  img.src = foundry.utils.getRoute(src.startsWith("/") || /^https?:/.test(src) ? src : `/${src}`);
  try { await img.decode(); } catch { throw new Error(t("Error.ImageLoad", { src })); }
  return img;
}

function maskPixels(img, scale) {
  const w = Math.ceil(img.naturalWidth / scale);
  const h = Math.ceil(img.naturalHeight / scale);
  const cv = new OffscreenCanvas(w, h);
  const ctx = cv.getContext("2d", { willReadFrequently: true });
  ctx.imageSmoothingEnabled = false; // nearest: a mask colour is never blended into a colour of no terrain
  ctx.drawImage(img, 0, 0, w, h);
  return { data: ctx.getImageData(0, 0, w, h).data, w, h, width: img.naturalWidth, height: img.naturalHeight };
}

/**
 * Set every map hex's terrain by majority of a terrain mask's pixels inside it, and make each building of the mask an
 * establishment (« Building n », origin "mask"). The mask is an image of the map's size where each pixel holds one
 * TERRAINS colour (a mask of the same proportions at another size is scaled, e.g. the full-size mask on a half-size
 * copy of the map). Running it again (another hex size included) regenerates the layout: hexes' terrain and the
 * establishments of origin "mask"; the GM's own establishments (made, or mask ones edited: renamed, described,
 * rotated, levelled or repainted), elevations and descriptions are kept.
 * @param {Scene} scene
 * @param {string} src     the mask image path, as the FilePicker returns it
 * @param {object} [options]
 * @param {number} [options.buildingShare=0.3]  a hex joins a building's footprint when that building covers this share
 * @returns {Promise<{hexes, doubtful, doubtfulShare, byTerrain, establishments, unmatchedPixels}>}
 */
export async function applyTerrainMask(scene, src, { buildingShare = 0.3 } = {}) {
  if (!game.user.isGM) throw new Error(t("Error.GMOnly"));
  if (!getVillage(scene)) throw new Error(t("Village.Warn.SetMapFirst"));
  const grid = scene.grid;
  const img = await loadMaskImage(src);
  const mw = img.naturalWidth;
  const mh = img.naturalHeight;
  const ratio = scene.width / mw; // scene pixels per mask pixel
  if (Math.abs((scene.height / mh) - ratio) > ratio * 0.01) {
    throw new Error(t("Village.Error.MaskSize", { w: mw, h: mh, sw: scene.width, sh: scene.height }));
  }
  // About 2 000 samples per hex whatever the hex size; at least one mask pixel per sample.
  const scale = Math.max(1, Math.floor(grid.size / 50 / ratio));
  const m = maskPixels(img, scale);
  const step = scale * ratio; // scene pixels per sample
  const colour = new Map(TERRAINS.map((x, k) => [(x.rgb[0] << 16) | (x.rgb[1] << 8) | x.rgb[2], k]));
  const B = TERRAIN_KEYS.indexOf("building");
  const n = TERRAINS.length;
  const hexes = mapHexes(scene);
  const index = new Map(hexes.map((o, k) => [`${o.i},${o.j}`, k]));
  const counts = new Uint32Array(hexes.length * n);
  const cell = new Int32Array(m.w * m.h).fill(-1); // hex index of each sample
  const isB = new Uint8Array(m.w * m.h);
  let unmatched = 0;
  for (let y = 0; y < m.h; y++) {
    for (let x = 0; x < m.w; x++) {
      const p = (y * m.w + x);
      const d = p * 4;
      const k = colour.get((m.data[d] << 16) | (m.data[d + 1] << 8) | m.data[d + 2]);
      if (k === undefined) { unmatched++; continue; }
      const o = grid.getOffset({ x: (x + 0.5) * step, y: (y + 0.5) * step });
      const h = index.get(`${o.i},${o.j}`);
      if (h === undefined) continue; // a sliver of a hex whose centre is off the map
      counts[h * n + k]++;
      cell[p] = h;
      if (k === B) isB[p] = 1;
    }
  }
  // Buildings: 4-connected blobs of building samples, each counted per hex.
  const blob = new Int32Array(m.w * m.h).fill(-1);
  const blobHex = []; // per blob: Map(hex index -> samples)
  const blobAt = [];  // per blob: its centroid in scene pixels (the anchor that names it across reruns)
  const stack = [];
  for (let p0 = 0; p0 < isB.length; p0++) {
    if (!isB[p0] || blob[p0] >= 0) continue;
    const id = blobHex.length;
    const per = new Map();
    blobHex.push(per);
    let sx = 0, sy = 0, sn = 0;
    blob[p0] = id; stack.push(p0);
    while (stack.length) {
      const p = stack.pop();
      if (cell[p] >= 0) per.set(cell[p], (per.get(cell[p]) ?? 0) + 1);
      const x = p % m.w;
      sx += x; sy += (p - x) / m.w; sn++;
      for (const q of [p - m.w, p + m.w, x > 0 ? p - 1 : -1, x < m.w - 1 ? p + 1 : -1]) {
        if (q >= 0 && q < isB.length && isB[q] && blob[q] < 0) { blob[q] = id; stack.push(q); }
      }
    }
    blobAt.push({ x: Math.round((sx / sn + 0.5) * step), y: Math.round((sy / sn + 0.5) * step) });
  }
  const total = (h) => { let s = 0; for (let k = 0; k < n; k++) s += counts[h * n + k]; return s; };
  const cube = (h) => { const { q, r } = grid.offsetToCube(hexes[h]); return { q, r }; };
  // Each hex goes to the building blob covering most of it, when that blob covers at least buildingShare of the hex;
  // a blob left with no hex gets the hex holding most of it, if that hex is free (no building is lost to the grid).
  const owner = new Map();
  blobHex.forEach((per, id) => {
    for (const [h, c] of per) {
      const best = owner.get(h);
      if (c / Math.max(1, total(h)) >= buildingShare && (!best || c > best.c)) owner.set(h, { id, c });
    }
  });
  const footprints = blobHex.map(() => []);
  for (const [h, { id }] of owner) footprints[id].push(h);
  blobHex.forEach((per, id) => {
    if (footprints[id].length || !per.size) return;
    const [h] = [...per.entries()].sort((a, b) => b[1] - a[1])[0];
    if (!owner.has(h)) { owner.set(h, { id, c: per.get(h) }); footprints[id].push(h); }
  });
  const stats = { hexes: hexes.length, doubtful: 0, byTerrain: Object.fromEntries(TERRAIN_KEYS.map((k) => [k, 0])),
    establishments: 0, blobs: blobHex.length, unmatchedSamples: unmatched, samples: m.w * m.h, scale };
  await mutate(scene, (v) => {
    const keep = new Map(v.hexes.map((h) => [hexKey(h), h]));
    const next = [];
    hexes.forEach((o, h) => {
      const { q, r } = cube(h);
      const old = keep.get(hexKey({ q, r })) ?? {};
      keep.delete(hexKey({ q, r }));
      const tot = total(h);
      let best = 0;
      for (let k = 1; k < n; k++) if (counts[h * n + k] > counts[h * n + best]) best = k;
      const rec = { q, r };
      if (tot) {
        rec.terrain = TERRAIN_KEYS[best];
        rec.confidence = Math.round((counts[h * n + best] / tot) * 100) / 100;
      } else { rec.terrain = "void"; rec.confidence = 0; } // no mask colour inside: unknown, so doubtful
      stats.byTerrain[rec.terrain]++;
      if (rec.confidence < DOUBTFUL_BELOW) stats.doubtful++;
      if (old.elevation !== undefined) rec.elevation = old.elevation;
      if (old.description !== undefined) rec.description = old.description;
      next.push(rec);
    });
    for (const h of keep.values()) next.push(h); // fields set off the map stay
    v.hexes = next;
    // Establishments: the GM's own are kept and their hexes are never taken; the mask's are rebuilt. A mask building
    // is the same establishment across reruns (another hex size, a renamed one) when its blob's centroid lies within
    // one hex of the old one's anchor: it keeps its id, name, description, level, rotation and assets.
    const own = v.establishments.filter((e) => e.origin !== "mask");
    const taken = new Set(own.flatMap((e) => e.footprint.map(hexKey)));
    const near = (a, b) => !!a && !!b && Math.hypot(a.x - b.x, a.y - b.y) <= grid.size;
    let prev = v.establishments.filter((e) => e.origin === "mask");
    const made = [];
    footprints.forEach((hs, id) => {
      if (own.some((e) => near(e.anchor, blobAt[id]))) return; // the GM adopted this building
      const fp = hs.map(cube).filter((c) => !taken.has(hexKey(c)));
      if (fp.length) made.push({ fp, anchor: blobAt[id] });
    });
    // Reading order (top to bottom, then left to right) gives stable neutral names « Building n ».
    made.sort((a, b) => (a.anchor.y - b.anchor.y) || (a.anchor.x - b.anchor.x));
    for (const m of made) {
      let best = null;
      for (const e of prev) {
        const d = near(e.anchor, m.anchor) ? Math.hypot(e.anchor.x - m.anchor.x, e.anchor.y - m.anchor.y) : Infinity;
        if (d < (best?.d ?? Infinity)) best = { e, d };
      }
      if (best) { m.prev = best.e; prev = prev.filter((e) => e !== best.e); }
    }
    const names = new Set([...own, ...made.map((m) => m.prev).filter(Boolean)].map((e) => e.name));
    let num = 0;
    const freshName = () => { let nm; do nm = t("Village.DefaultName", { n: ++num }); while (names.has(nm)); names.add(nm); return nm; };
    const mask = made.map(({ fp, anchor, prev: p }) => ({ id: p?.id ?? foundry.utils.randomID(), name: p?.name ?? freshName(),
      description: p?.description ?? "", level: p?.level ?? 1, footprint: fp, rotation: p?.rotation ?? 0, origin: "mask",
      anchor, assets: p?.assets ?? { "1": { image2d: "", floors: [] } } }));
    v.establishments = [...own, ...mask];
    stats.establishments = mask.length;
    v.layout = { mask: src, gridSize: grid.size, sampledAt: new Date().toISOString(), hexes: hexes.length,
      doubtful: stats.doubtful };
  });
  stats.doubtfulShare = stats.hexes ? Math.round((stats.doubtful / stats.hexes) * 1000) / 10 : 0;
  return stats;
}

/* ---------------------------------------- Layout export ---------------------------------------- */

export const LAYOUT_FORMAT = "foundryrealm-layout";
export const LAYOUT_SCHEMA = 1;

/** The layout of a village scene as a plain object: every map hex and every establishment (see exportLayout). */
export function buildLayout(scene) {
  const v = getVillage(scene);
  if (!v) throw new Error(t("Village.Warn.SetMapFirst"));
  const grid = scene.grid;
  const fields = new Map(v.hexes.map((h) => [hexKey(h), h]));
  const ownerOf = new Map();
  for (const e of v.establishments) for (const h of e.footprint) ownerOf.set(hexKey(h), e.id);
  const typeName = Object.entries(CONST.GRID_TYPES).find(([, n]) => n === grid.type)?.[0] ?? String(grid.type);
  const hexes = mapHexes(scene).map(({ i, j }) => {
    const { q, r } = grid.offsetToCube({ i, j });
    const f = fields.get(hexKey({ q, r })) ?? {};
    const c = grid.getCenterPoint({ i, j });
    return { q, r, i, j, x: Math.round(c.x), y: Math.round(c.y), terrain: f.terrain ?? null,
      confidence: f.confidence ?? null, elevation: f.elevation ?? null,
      establishmentId: ownerOf.get(hexKey({ q, r })) ?? null, description: f.description ?? "" };
  });
  return {
    format: LAYOUT_FORMAT, schema: LAYOUT_SCHEMA, exportedAt: new Date().toISOString(),
    module: game.modules.get(MODULE_ID)?.version ?? null,
    scene: { id: scene.id, name: scene.name, width: scene.width, height: scene.height,
      background: scene.firstLevel?.background?.src ?? null },
    grid: { type: grid.type, typeName, size: grid.size, sizeX: grid.sizeX, sizeY: grid.sizeY,
      columns: !!grid.columns, even: !!grid.even, axial: "q, r = HexagonalGrid#offsetToCube({i, j}); s = -q - r" },
    // D-31: one scale for tokens, rulers and voxels, the scene's own grid (feet per hex / px per hex)
    scale: { ftPerPx: grid.distance / grid.size, distance: grid.distance, units: grid.units ?? "" },
    terrains: TERRAINS,
    layout: v.layout ?? null,
    hexes,
    establishments: v.establishments.map((e) => ({ id: e.id, name: e.name, description: e.description,
      level: e.level, rotation: e.rotation, origin: e.origin ?? "gm", footprint: e.footprint, assets: e.assets })),
  };
}

/**
 * Check an exported layout's shape (the voxel pipeline's input contract).
 * @returns {string[]} the problems found; empty when valid
 */
export function validateLayout(L) {
  const err = [];
  if (!L || typeof L !== "object") return ["layout is not an object"];
  if (L.format !== LAYOUT_FORMAT) err.push(`format must be ${LAYOUT_FORMAT}`);
  if (L.schema !== LAYOUT_SCHEMA) err.push(`schema must be ${LAYOUT_SCHEMA}`);
  if (!L.grid || !isHexGridType(L.grid.type) || !isInt(L.grid.size)) err.push("grid must hold a hex type and an integer size");
  if (!Array.isArray(L.hexes) || !L.hexes.length) err.push("hexes must be a non-empty list");
  if (!Array.isArray(L.establishments)) err.push("establishments must be a list");
  if (L.scale !== undefined && !(Number(L.scale?.ftPerPx) > 0)) err.push("scale.ftPerPx must be a positive number (grid distance / grid size)");
  if (err.length) return err;
  const vocab = new Set((L.terrains ?? TERRAINS).map((x) => x.terrain));
  const at = new Map();
  const ids = new Set(L.establishments.map((e) => e?.id));
  L.hexes.forEach((h, n) => {
    const w = `hexes[${n}]`;
    if (!h || !isInt(h.q) || !isInt(h.r)) { err.push(`${w} needs integer q, r`); return; }
    const k = hexKey(h);
    if (at.has(k)) err.push(`${w}: hex ${k} listed twice`);
    at.set(k, h);
    if (h.terrain !== null && !vocab.has(h.terrain)) err.push(`${w}.terrain ${h.terrain} is not in the vocabulary`);
    if (h.elevation !== null && !isInt(h.elevation)) err.push(`${w}.elevation must be an integer or null`);
    if (typeof h.description !== "string") err.push(`${w}.description must be a text`);
    if (h.establishmentId !== null && !ids.has(h.establishmentId)) err.push(`${w}.establishmentId ${h.establishmentId} names no establishment`);
  });
  L.establishments.forEach((e, n) => {
    const w = `establishments[${n}]`;
    if (!e || typeof e.id !== "string" || typeof e.name !== "string" || typeof e.description !== "string") {
      err.push(`${w} needs id, name and description texts`); return;
    }
    if (!isInt(e.level) || e.level < 1) err.push(`${w}.level must be an integer >= 1`);
    if (!isInt(e.rotation) || e.rotation < 0 || e.rotation > 5) err.push(`${w}.rotation must be 0 to 5`);
    if (!Array.isArray(e.footprint)) { err.push(`${w}.footprint must be a list (empty while the GM has not painted it)`); return; }
    for (const h of e.footprint) {
      const cell = at.get(hexKey(h ?? {}));
      if (!cell) err.push(`${w}.footprint hex ${hexKey(h ?? {})} is not a map hex`);
      else if (cell.establishmentId !== e.id) err.push(`${w}.footprint hex ${hexKey(h)} is marked as ${cell.establishmentId}`);
    }
  });
  return err;
}

/**
 * Write the layout of a village scene as JSON in the world's data: worlds/<world>/foundryrealm/layout-<scene id>.json
 * (the voxel pipeline reads that file). Refuses to write a layout that fails validateLayout.
 * @returns {Promise<{path: string, layout: object, hexes: number, establishments: number}>}
 */
export async function exportLayout(scene) {
  if (!game.user.isGM) throw new Error(t("Error.GMOnly"));
  const layout = buildLayout(scene);
  const problems = validateLayout(layout);
  if (problems.length) throw new Error(t("Village.Error.Invalid", { problems: problems.join("; ") }));
  const FP = foundry.applications.apps.FilePicker.implementation;
  const dir = `worlds/${game.world.id}/${MODULE_ID}`;
  try { await FP.createDirectory("data", dir, { notify: false }); } catch (err) {
    if (!/exists/i.test(err?.message ?? "")) throw err; // an existing folder is fine; any other failure is not
  }
  const name = `layout-${scene.id}.json`;
  const file = new File([JSON.stringify(layout, null, 1)], name, { type: "application/json" });
  const res = await FP.upload("data", dir, file, {}, { notify: false });
  if (!res || res.status === "error") throw new Error(t("Village.Error.Export", { msg: res?.message ?? "upload failed" }));
  return { path: res.path ?? `${dir}/${name}`, layout, hexes: layout.hexes.length, establishments: layout.establishments.length };
}

/* ---------------------------------------- The canvas layer ---------------------------------------- */

const COLORS = [0xe6194b, 0x3cb44b, 0x4363d8, 0xf58231, 0x911eb4, 0x42d4f4, 0xf032e6, 0xbfef45, 0xfabed4, 0x469990,
  0xdcbeff, 0x9a6324, 0xfffac8, 0x800000, 0xaaffc3, 0x808000, 0xffd8b1, 0x000075];
function colorOf(id) {
  let h = 0;
  for (const c of id) h = ((h * 31) + c.charCodeAt(0)) >>> 0;
  return COLORS[h % COLORS.length];
}

/** Client-side painter state (GM only): the establishment being painted and the hexes selected for fields. */
export const painter = { establishmentId: null, selected: new Map() };

export const PAINT_TOOL = "paint";
export const FIELDS_TOOL = "fields";

/**
 * The village layer: draws each establishment's footprint (light tint, outline, name) and, for the GM while its tools
 * are open, the hexes holding fields and the hexes selected. Its clicks are the painter's.
 */
export class VillageLayer extends foundry.canvas.layers.InteractionLayer {
  static get layerOptions() {
    // Between regions (100) and tokens (200) in the interface group: under token borders and bars.
    return foundry.utils.mergeObject(super.layerOptions, { name: MODULE_ID, zIndex: 150 });
  }

  async _draw(options) {
    await super._draw(options);
    this.shapes = this.addChild(new PIXI.Graphics());
    this.labels = this.addChild(new PIXI.Container());
    this.refresh();
  }

  async _tearDown(options) {
    this.shapes = null;
    this.labels = null;
    return super._tearDown(options);
  }

  _activate() { this.refresh(); }
  _deactivate() { this.refresh(); }

  /** Redraw from the viewed scene's record. */
  refresh() {
    if (!this.shapes || this.shapes.destroyed) return;
    this.shapes.clear();
    for (const c of this.labels.removeChildren()) c.destroy();
    const scene = canvas.scene;
    const v = getVillage(scene);
    this.visible = !!v;
    if (!v || !isHexGridType(scene.grid.type)) return;
    const editing = game.user.isGM && this.active;
    if (v.showOutlines || editing) {
      for (const e of v.establishments) {
        const color = colorOf(e.id);
        const current = editing && e.id === painter.establishmentId;
        for (const h of e.footprint) {
          this.shapes.lineStyle({ width: current ? 6 : 3, color, alpha: 0.9 });
          this.shapes.beginFill(color, current ? 0.35 : 0.18);
          this.shapes.drawPolygon(hexVertices(scene, h));
          this.shapes.endFill();
        }
        if (e.footprint.length) this.#label(scene, e, current);
      }
    }
    if (editing && game.activeTool === FIELDS_TOOL) {
      for (const h of v.hexes) {
        const c = hexCenter(scene, h);
        if (h.confidence !== undefined && h.confidence < DOUBTFUL_BELOW) {
          this.shapes.lineStyle({ width: 4, color: 0xff00ff, alpha: 0.9 });
          this.shapes.drawPolygon(hexVertices(scene, h));
        }
        const txt = [h.terrain, h.elevation !== undefined ? `↑${h.elevation}` : null, h.description ? "✎" : null].filter(Boolean).join(" ");
        const label = new PIXI.Text(txt, { fontFamily: "Signika, sans-serif", fontSize: Math.max(14, scene.grid.size / 8),
          fill: 0xffffff, stroke: 0x000000, strokeThickness: 4, align: "center" });
        label.anchor.set(0.5);
        label.position.set(c.x, c.y);
        this.labels.addChild(label);
      }
      for (const h of painter.selected.values()) {
        this.shapes.lineStyle({ width: 6, color: 0xffffff, alpha: 1 });
        this.shapes.beginFill(0xffffff, 0.15);
        this.shapes.drawPolygon(hexVertices(scene, h));
        this.shapes.endFill();
      }
    }
  }

  #label(scene, e, current) {
    const pts = e.footprint.map((h) => hexCenter(scene, h));
    const x = pts.reduce((s, p) => s + p.x, 0) / pts.length;
    const y = pts.reduce((s, p) => s + p.y, 0) / pts.length;
    const label = new PIXI.Text(e.name, { fontFamily: "Signika, sans-serif", fontSize: Math.max(18, scene.grid.size / 5),
      fill: current ? 0xffff66 : 0xffffff, stroke: 0x000000, strokeThickness: 5, align: "center" });
    label.anchor.set(0.5);
    label.position.set(x, y);
    this.labels.addChild(label);
  }

  /** The painter: a click adds or removes a hex (paint tool) or selects it (fields tool). */
  async _onClickLeft(event) {
    if (!game.user.isGM) return;
    const scene = canvas.scene;
    if (!getVillage(scene)) return ui.notifications.warn(t("Village.Warn.SetMapFirst"));
    const hex = hexAtPoint(scene, event.getLocalPosition(canvas.stage));
    if (!hex) return;
    try {
      if (game.activeTool === PAINT_TOOL) {
        if (!painter.establishmentId || !getEstablishments(scene).some((e) => e.id === painter.establishmentId)) {
          const e = await newEstablishmentDialog(scene);
          if (!e) return;
        }
        await toggleFootprintHex(scene, painter.establishmentId, hex);
      } else if (game.activeTool === FIELDS_TOOL) {
        const k = hexKey(hex);
        if (painter.selected.has(k)) painter.selected.delete(k); else painter.selected.set(k, hex);
        this.refresh();
      }
    } catch (err) {
      ui.notifications.warn(err.message);
    }
  }
}

/* ---------------------------------------- GM dialogs ---------------------------------------- */

const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

function pickImage(current = "") {
  return new Promise((resolve) => {
    const FP = foundry.applications.apps.FilePicker.implementation;
    new FP({ type: "image", current, callback: (path) => resolve(path) }).render(true);
  });
}

/** « Set village map »: image and hex size for the viewed pin scene. */
export async function setVillageMapDialog(scene = canvas.scene) {
  if (!canBeVillage(scene)) throw new Error(t("Village.Error.NotPinScene", { name: scene?.name ?? "?" }));
  const v = getVillage(scene);
  const current = scene.firstLevel?.background?.src ?? "";
  const content = `
    <div class="form-group"><label>${t("Village.Dialog.Image")}</label>
      <div class="form-fields"><input type="text" name="src" value="${esc(v ? current : "")}" required>
      <button type="button" data-fr-pick><i class="fa-solid fa-file-image"></i></button></div></div>
    <div class="form-group"><label>${t("Village.Dialog.HexSize")}</label>
      <input type="number" name="gridSize" min="${MIN_HEX_SIZE}" step="1" value="${v?.grid.size ?? DEFAULT_HEX_SIZE}"></div>
    <p class="hint">${t("Village.Dialog.HexSizeHint")}</p>
    ${v && (v.establishments.length || v.hexes.length) ? `<p class="hint">${t("Village.Dialog.KeepsData")}</p>` : ""}`;
  const data = await foundry.applications.api.DialogV2.input({
    window: { title: t("Village.Dialog.SetMap", { name: scene.name }) }, content,
    render: (_event, dialog) => {
      dialog.element.querySelector("[data-fr-pick]")?.addEventListener("click", async () => {
        const input = dialog.element.querySelector("input[name=src]");
        const path = await pickImage(input.value);
        if (path) input.value = path;
      });
    },
  });
  if (!data?.src) return null;
  const res = await setVillageMap(scene, data.src, { gridSize: data.gridSize });
  ui.notifications.info(t("Village.Info.MapSet", { name: scene.name }));
  if (res.moved) ui.notifications.info(t("Village.Info.GridRemapped", { est: res.remap.establishments, hexes: res.remap.hexes }), { permanent: true });
  return res;
}

async function newEstablishmentDialog(scene) {
  const n = getEstablishments(scene).length + 1;
  const data = await foundry.applications.api.DialogV2.input({
    window: { title: t("Village.Dialog.NewEstablishment") },
    content: `<div class="form-group"><label>${t("Dialog.Name")}</label>
      <input type="text" name="name" value="${esc(t("Village.DefaultName", { n }))}" required autofocus></div>`,
  });
  if (!data?.name?.trim()) return null;
  const e = await createEstablishment(scene, { name: data.name });
  painter.establishmentId = e.id;
  ui.notifications.info(t("Village.Info.Painting", { name: e.name }));
  return e;
}

/** « Establishments »: list, pick the one to paint, new, rename, rotate, delete. */
export async function establishmentsDialog(scene = canvas.scene) {
  if (!getVillage(scene)) throw new Error(t("Village.Warn.SetMapFirst"));
  const list = getEstablishments(scene);
  const rows = list.map((e) => `<tr data-id="${e.id}"${e.id === painter.establishmentId ? ' class="fr-current"' : ""}>
      <td>${esc(e.name)}</td><td>${e.footprint.length}</td><td>${e.rotation * 60}°</td>
      <td class="fr-actions">
        <button type="button" data-act="paint" title="${t("Village.Manage.Paint")}"><i class="fa-solid fa-paintbrush"></i></button>
        <button type="button" data-act="rename" title="${t("Village.Manage.Rename")}"><i class="fa-solid fa-pen"></i></button>
        <button type="button" data-act="rotate" title="${t("Village.Manage.Rotate")}"><i class="fa-solid fa-rotate-right"></i></button>
        <button type="button" data-act="describe" title="${t("Building.Describe")}"><i class="fa-solid fa-wand-magic-sparkles"></i></button>
        <button type="button" data-act="paste" title="${t("Building.Paste")}"><i class="fa-solid fa-paste"></i></button>
        ${e.level > 1 ? `<button type="button" data-act="restore" title="${t("Building.Restore", { level: e.level - 1 })}"><i class="fa-solid fa-clock-rotate-left"></i></button>` : ""}
        <button type="button" data-act="delete" title="${t("Village.Manage.Delete")}"><i class="fa-solid fa-trash"></i></button>
      </td></tr>`).join("");
  const content = (list.length
    ? `<table class="foundryrealm-establishments"><thead><tr><th>${t("Dialog.Name")}</th><th>${t("Village.Manage.Hexes")}</th><th>${t("Village.Manage.Rotation")}</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
    : `<p>${t("Village.Manage.None")}</p>`)
    + `<p><button type="button" data-act="new"><i class="fa-solid fa-plus"></i> ${t("Village.Manage.New")}</button></p>`;
  const { DialogV2 } = foundry.applications.api;
  const dlg = new DialogV2({ window: { title: t("Village.Manage.Title", { name: scene.name }) }, content,
    buttons: [{ action: "close", label: t("Manage.Close"), default: true }] });
  await dlg.render({ force: true });
  const reopen = async () => { await dlg.close(); canvas.foundryrealm?.refresh(); return establishmentsDialog(scene); };
  dlg.element.querySelector("button[data-act=new]")?.addEventListener("click", async () => {
    try {
      if (await newEstablishmentDialog(scene)) ui.controls.activate({ control: MODULE_ID, tool: PAINT_TOOL });
    } catch (err) { ui.notifications.warn(err.message); }
    return reopen();
  });
  dlg.element.querySelectorAll("tr[data-id] button").forEach((b) => b.addEventListener("click", async () => {
    const id = b.closest("tr").dataset.id;
    const e = getEstablishments(scene).find((x) => x.id === id);
    if (!e) return reopen();
    try {
      const act = b.dataset.act;
      if (act === "paint") {
        painter.establishmentId = id;
        ui.controls.activate({ control: MODULE_ID, tool: PAINT_TOOL });
        ui.notifications.info(t("Village.Info.Painting", { name: e.name }));
        await dlg.close();
        canvas.foundryrealm?.refresh();
        return;
      }
      if (act === "rename") {
        const r = await DialogV2.input({ window: { title: t("Village.Manage.Rename") },
          content: `<div class="form-group"><label>${t("Dialog.Name")}</label><input type="text" name="name" value="${esc(e.name)}" autofocus></div>
            <div class="form-group stacked"><label>${t("Village.Dialog.Description")}</label>
            <textarea name="description" rows="4">${esc(e.description)}</textarea></div>` });
        if (r?.name?.trim()) await updateEstablishment(scene, id, { name: r.name, description: r.description ?? "" });
      } else if (act === "rotate") {
        await updateEstablishment(scene, id, { rotation: e.rotation + 1 });
      } else if (act === "describe") {
        await describeBuildingDialog(scene, e);
      } else if (act === "paste") {
        await pasteBuildingDialog(scene, e);
      } else if (act === "restore") {
        await restoreBuildingDialog(scene, e);
      } else if (act === "delete") {
        const ok = await DialogV2.confirm({ window: { title: t("Village.Manage.Delete") },
          content: `<p>${t("Village.Manage.DeleteAsk", { name: esc(e.name), n: e.footprint.length })}</p>` });
        if (ok) {
          await deleteEstablishment(scene, id);
          if (painter.establishmentId === id) painter.establishmentId = null;
        }
      }
    } catch (err) { ui.notifications.warn(err.message); }
    return reopen();
  }));
  return dlg;
}

/** « Hex fields »: terrain and elevation on the selected hexes. */
export async function hexFieldsDialog(scene = canvas.scene) {
  if (!getVillage(scene)) throw new Error(t("Village.Warn.SetMapFirst"));
  const hexes = [...painter.selected.values()];
  if (!hexes.length) return ui.notifications.warn(t("Village.Warn.SelectHexes"));
  const v = getVillage(scene);
  const recs = hexes.map((x) => v.hexes.find((h) => h.q === x.q && h.r === x.r) ?? {});
  // A field the selected hexes share is shown; a mixed one is left blank, and a field left as shown is not written
  // (so a multi-selection never copies one hex's values onto the others, nor drops the mask's confidence).
  const shared = (f) => (recs.every((h) => h[f] === recs[0][f]) ? recs[0][f] : undefined);
  const first = { terrain: shared("terrain"), elevation: shared("elevation"), description: shared("description") };
  const data = await foundry.applications.api.DialogV2.input({
    window: { title: t("Village.Dialog.Fields", { n: hexes.length }) },
    content: `<div class="form-group"><label>${t("Village.Dialog.Terrain")}</label>
        <select name="terrain"><option value="">—</option>${TERRAIN_KEYS.map((k) => `<option value="${k}"${k === first.terrain ? " selected" : ""}>${k}</option>`).join("")}</select></div>
      <div class="form-group"><label>${t("Village.Dialog.Elevation")}</label>
        <input type="text" name="elevation" inputmode="numeric" value="${first.elevation ?? ""}"></div>
      <div class="form-group stacked"><label>${t("Village.Dialog.Description")}</label>
        <textarea name="description" rows="3">${esc(first.description ?? "")}</textarea></div>
      <p class="hint">${t("Village.Dialog.FieldsHint")}</p>`,
  });
  if (!data) return null;
  const terrain = data.terrain ?? "";
  const elevation = String(data.elevation ?? "").trim();
  const description = String(data.description ?? "").trim();
  const change = {};
  if (terrain !== (first.terrain ?? "")) change.terrain = terrain;
  if (elevation !== String(first.elevation ?? "")) change.elevation = elevation;
  if (description !== (first.description ?? "")) change.description = description;
  if (Object.keys(change).length) await setHexFields(scene, hexes, change);
  painter.selected.clear();
  canvas.foundryrealm?.refresh();
  ui.notifications.info(t("Village.Info.FieldsSet", { n: hexes.length }));
}

/** « Terrain from a mask »: pick the mask image, sample it, report the doubtful share. */
export async function terrainMaskDialog(scene = canvas.scene) {
  if (!getVillage(scene)) throw new Error(t("Village.Warn.SetMapFirst"));
  const src = await pickImage(getVillage(scene).layout?.mask ?? "");
  if (!src) return null;
  ui.notifications.info(t("Village.Info.Sampling"));
  const s = await applyTerrainMask(scene, src);
  ui.notifications.info(t("Village.Info.Sampled", { hexes: s.hexes, doubtful: s.doubtful, share: s.doubtfulShare, n: s.establishments }));
  return s;
}

/** « Export layout »: writes the JSON into the world's data and says where. */
export async function exportLayoutDialog(scene = canvas.scene) {
  const res = await exportLayout(scene);
  ui.notifications.info(t("Village.Info.Exported", { path: res.path, hexes: res.hexes, n: res.establishments }), { permanent: true });
  return res;
}

/* ---------------------------------------- Wiring ---------------------------------------- */

/** Register the layer and the hooks; called from main.js at import time. */
export function registerVillage() {
  Hooks.once("init", () => {
    CONFIG.Canvas.layers[MODULE_ID] = { layerClass: VillageLayer, group: "interface" };
  });

  Hooks.on("getSceneControlButtons", (controls) => {
    if (!game.user.isGM) return;
    const scene = canvas?.scene;
    const village = getVillage(scene);
    const run = (fn) => () => fn().catch((e) => ui.notifications.error(e.message));
    controls[MODULE_ID] = {
      name: MODULE_ID, order: Object.keys(controls).length + 1, title: "FOUNDRYREALM.Village.Control",
      icon: "fa-solid fa-chess-rook", layer: MODULE_ID, visible: true, activeTool: PAINT_TOOL,
      onChange: (_event, active) => { if (active) canvas.foundryrealm?.activate(); },
      onToolChange: () => canvas.foundryrealm?.refresh(),
      tools: {
        [PAINT_TOOL]: { name: PAINT_TOOL, order: 1, title: "FOUNDRYREALM.Village.Tool.Paint", icon: "fa-solid fa-paintbrush" },
        [FIELDS_TOOL]: { name: FIELDS_TOOL, order: 2, title: "FOUNDRYREALM.Village.Tool.Select", icon: "fa-solid fa-hand-pointer" },
        editFields: { name: "editFields", order: 3, title: "FOUNDRYREALM.Village.Tool.EditFields", icon: "fa-solid fa-mountain",
          button: true, onChange: run(() => hexFieldsDialog()) },
        establishments: { name: "establishments", order: 4, title: "FOUNDRYREALM.Village.Tool.Establishments", icon: "fa-solid fa-list",
          button: true, onChange: run(() => establishmentsDialog()) },
        mask: { name: "mask", order: 7, title: "FOUNDRYREALM.Village.Tool.Mask", icon: "fa-solid fa-layer-group",
          button: true, onChange: run(() => terrainMaskDialog()) },
        export: { name: "export", order: 8, title: "FOUNDRYREALM.Village.Tool.Export", icon: "fa-solid fa-file-export",
          button: true, onChange: run(() => exportLayoutDialog()) },
        setMap: { name: "setMap", order: 5, title: "FOUNDRYREALM.Village.Tool.SetMap", icon: "fa-solid fa-image",
          button: true, onChange: run(() => setVillageMapDialog()) },
        outlines: { name: "outlines", order: 6, title: "FOUNDRYREALM.Village.Tool.Outlines", icon: "fa-solid fa-eye",
          toggle: true, active: village?.showOutlines ?? true,
          onChange: (_event, toggled) => { if (getVillage(canvas.scene)) setOutlinesShown(canvas.scene, toggled).catch((e) => ui.notifications.error(e.message)); } },
      },
    };
  });

  // Every client redraws when the viewed scene's village record changes (players follow the GM's show/hide choice).
  Hooks.on("updateScene", (scene, changes) => {
    if (scene !== canvas.scene || !foundry.utils.hasProperty(changes, `flags.${MODULE_ID}.village`)) return;
    canvas.foundryrealm?.refresh();
    if (game.user.isGM && "showOutlines" in (changes.flags[MODULE_ID].village ?? {})) ui.controls.render({ reset: true });
  });

  // The selection belongs to one scene; the scene-controls toggle reflects the new scene's choice.
  Hooks.on("canvasReady", () => {
    painter.selected.clear();
    if (game.user.isGM) ui.controls?.render({ reset: true });
    const v = getVillage(canvas.scene);
    if (game.user.isGM && v && (v.grid.size !== canvas.scene.grid.size || v.grid.type !== canvas.scene.grid.type)) {
      ui.notifications.warn(t("Village.Warn.GridMoved"));
    }
  });
}
