// FoundryRealm phase 5d (D-38): a FoundryRealm scene, as pure data and maths (no Foundry API here, so Node tests run it).
//
// A FoundryRealm scene is a normal Foundry scene with the flag foundryrealm.realm (D-33, D-34):
//   { version, shape: { type: "hexagon", sides: [A, B, C] } | { type: "image", src, width, height }
//       | { type: "rect", cols, rows } (phase 5e),
//     scale: "local" | "realm", hexSize, distance, units, cells: { "q,r": { tile, rot, attrs } | { part: "q,r" } } }
// Each cell holds a library tile id, a rotation (0..5, 60° steps) and per-cell attribute overrides; a fixed model of
// 2 or 3 hexes sits on its anchor cell and its other cells say { part: <anchor key> }. Tokens, walls and vision stay
// Foundry's own: this file only computes what the module writes (voxels, pictures, walls, a difficult Region).
//
// The voxels are built HERE, in the GM's browser, by the phase 3-5c generator itself (./voxel-core/, a byte copy of
// FoundryRealm/voxel/ checked by `npm test`), so a placed tile needs no Node watcher on the server.

import { buildScene, loadLayout } from "./voxel-core/gen/scene.mjs";
import { makeGrid, cubeToPoint, hexOfPoint, DIRS, key } from "./voxel-core/gen/hex.mjs";
import { meshRegion } from "./voxel-core/gen/mesh.mjs";
import { toGLB } from "./voxel-core/gen/export.mjs";
import { tileJSON, bytesHash, chunkGroups, rebuildSet, CHUNK_HEXES } from "./voxel-core/gen/tile.mjs";
import { groupsOf } from "./voxel-core/gen/styles.mjs";
import { checkEdges } from "./voxel-core/check/edge-core.mjs";
import { PALETTE } from "./voxel-core/gen/palette.mjs";
import { REALM_VERSION, DEFAULT_TILE, SCALES, libraryScale, MAX_SIDE, MAX_RECT, MIN_HEX, hexagonCells, rectCells, gmTileId, SHAPE_OFFSETS, gmTileRecord } from "./voxel-core/gen/realm-grid.mjs";
import { LOCATION_FORMAT, locationToRealm, realmToLocation } from "./voxel-core/location/convert.mjs";

export { REALM_VERSION, DEFAULT_TILE, SCALES, libraryScale, MAX_SIDE, MAX_RECT, MIN_HEX, hexagonCells, rectCells, gmTileId, SHAPE_OFFSETS, gmTileRecord };
export { LOCATION_FORMAT, locationToRealm, realmToLocation }; // phase 5e: a location file ↔ a realm (D-43)

export const EXPORT_FORMAT = "foundryrealm.realm-scene";
/** The library's own voxel scale (phase 5c sampler, D-31): 10 ft per hex, whatever the hex size in pixels. */
export const FT_PER_HEX = 10;
/** The sentence the GM reads when R is pressed on autotiled terrain (D-40.1). */
export const AUTOTILED = "this tile shapes itself from its neighbours: a road, river, bridge or wall takes its direction from what it joins";
/* ------------------------------------------------ shapes ------------------------------------------------ */

export const hexagonCount = (A, B, C) => A * B + B * C + C * A - A - B - C + 1;

/** The cells of a hex grid over an image of width × height px: every hex whose centre lies on the image (D-14). */
export function imageCells(width, height, hexSize) {
  const g = makeGrid("hexoddr", hexSize);
  const out = [];
  const rows = Math.ceil(height / (g.sizeY * 0.75)) + 1, cols = Math.ceil(width / g.sizeX) + 1;
  for (let i = 0; i <= rows; i++) for (let j = 0; j <= cols; j++) {
    const q = j - ((i - (i & 1)) >> 1), r = i; // HEXODDR offset → cube (hex.mjs offsetToCube)
    const c = cubeToPoint(g, { q, r });
    if (c.x >= 0 && c.y >= 0 && c.x <= width && c.y <= height) out.push({ q, r });
  }
  return out;
}

/** The scene rectangle (px) holding every cell with one hex of margin. */
export function sceneSize(realm) {
  if (realm.shape.type === "image") return { width: realm.shape.width, height: realm.shape.height };
  const g = makeGrid("hexoddr", realm.hexSize);
  let w = 0, h = 0;
  for (const k of Object.keys(realm.cells)) {
    const [q, r] = k.split(",").map(Number);
    const c = cubeToPoint(g, { q, r });
    w = Math.max(w, c.x + g.sizeX); h = Math.max(h, c.y + g.sizeY);
  }
  return { width: Math.ceil(w), height: Math.ceil(h) };
}

/** A new realm flag: { shape, scale, hexSize } → the flag with every cell grass. */
export function newRealm({ shape, scale = "local", hexSize = 200 }) {
  if (!SCALES[scale]) throw new Error(`scale is local or realm: ${scale}`);
  if (!Number.isInteger(hexSize) || hexSize < MIN_HEX) throw new Error(`hex size is a whole number of px, at least ${MIN_HEX}: ${hexSize}`);
  let cells;
  if (shape?.type === "hexagon") cells = hexagonCells(...shape.sides);
  else if (shape?.type === "image") cells = imageCells(shape.width, shape.height, hexSize);
  else if (shape?.type === "rect") cells = rectCells(shape.cols, shape.rows);
  else throw new Error("shape is a hexagon (sides A, B, C), a rect (cols × rows) or an image");
  return {
    version: REALM_VERSION, shape, scale, hexSize, ...SCALES[scale],
    cells: Object.fromEntries(cells.map((c) => [key(c.q, c.r), { tile: DEFAULT_TILE, rot: 0, attrs: {} }])),
  };
}

/** Every reason a realm flag is not one (strings; empty = valid). `lib` (Map id → entry) also checks the tile ids. */
export function validateRealm(realm, lib = null) {
  const e = [];
  if (!realm || typeof realm !== "object") return ["not an object"];
  if (realm.version !== REALM_VERSION) e.push(`version ${realm.version} (this module reads ${REALM_VERSION})`);
  if (!["hexagon", "rect", "image"].includes(realm.shape?.type)) e.push("shape.type is hexagon, rect or image");
  if (realm.shape?.type === "rect" && ![realm.shape.cols, realm.shape.rows].every((x) => Number.isInteger(x) && x >= 1 && x <= MAX_RECT)) e.push(`shape.cols and shape.rows are whole numbers from 1 to ${MAX_RECT}`);
  if (realm.shape?.type === "hexagon" && !(Array.isArray(realm.shape.sides) && realm.shape.sides.length === 3 && realm.shape.sides.every((x) => Number.isInteger(x) && x >= 1 && x <= MAX_SIDE))) e.push(`shape.sides is three whole numbers from 1 to ${MAX_SIDE}`);
  if (realm.shape?.type === "image" && !(typeof realm.shape.src === "string" && Number.isInteger(realm.shape.width) && Number.isInteger(realm.shape.height))) e.push("an image shape has src, width and height");
  if (!(Number(realm.distance) > 0) || typeof realm.units !== "string") e.push("distance is a number above 0 and units a word");
  if (!SCALES[realm.scale]) e.push("scale is local or realm");
  if (!Number.isInteger(realm.hexSize) || realm.hexSize < MIN_HEX) e.push(`hexSize is a whole number ≥ ${MIN_HEX}`);
  if (!realm.cells || typeof realm.cells !== "object" || !Object.keys(realm.cells).length) e.push("cells is a non-empty object");
  for (const [k, c] of Object.entries(realm.cells ?? {})) {
    if (!/^-?\d+,-?\d+$/.test(k)) { e.push(`cell key « ${k} » is not q,r`); continue; }
    if (!c || typeof c !== "object" || Array.isArray(c)) { e.push(`cell ${k} is not an object`); continue; }
    if (c.part) { if (!realm.cells[c.part]?.tile) e.push(`cell ${k}: part of ${c.part}, which holds no tile`); continue; }
    if (typeof c.tile !== "string") e.push(`cell ${k}: no tile id`);
    else if (lib && !lib.has(c.tile)) e.push(`cell ${k}: tile « ${c.tile} » is not in the library`);
    if (!Number.isInteger(c.rot) || c.rot < 0 || c.rot > 5) e.push(`cell ${k}: rot is 0..5`);
    if (c.attrs !== undefined && (typeof c.attrs !== "object" || c.attrs === null || Array.isArray(c.attrs))) e.push(`cell ${k}: attrs is an object`);
  }
  if (e.length > 30) return [...e.slice(0, 30), `… ${e.length - 30} more`];
  return e;
}

/* ------------------------------------------------ editing ------------------------------------------------ */

const clone = (x) => JSON.parse(JSON.stringify(x));

/** The anchor cell key of a cell (itself, or the anchor of the model it is part of). */
export const anchorOf = (realm, k) => realm.cells[k]?.part ?? k;

/** The keys a fixed model would cover when anchored at k: [keys] or null when one is outside the scene. */
export function footprintAt(realm, k, entry) {
  const [q, r] = k.split(",").map(Number);
  const offs = entry?.offsets ?? [[0, 0]];
  const keys = offs.map(([dq, dr]) => key(q + dq, r + dr));
  return keys.every((x) => realm.cells[x]) ? keys : null;
}

/** What a place keeps when the GM gives it another tile that can lead to a scene (a village made a castle, D-46.3): its
 *  name, its links and the pin it came from. Any other placement starts clean. */
const PLACE_ATTRS = ["name", "description", "enter", "enterName", "journal", "pin"];
function keptOnSwap(cell, from, to) {
  if (to?.behaviour?.type !== "enterScene" || !(from?.behaviour?.type === "enterScene" || cell.attrs?.enter)) return {};
  return Object.fromEntries(PLACE_ATTRS.filter((x) => cell.attrs?.[x] !== undefined).map((x) => [x, clone(cell.attrs[x])]));
}

/** Clear the model anchored at a (its part cells back to grass). Mutates cells. */
function clearModel(cells, a) {
  for (const [k, c] of Object.entries(cells)) if (c.part === a) cells[k] = { tile: DEFAULT_TILE, rot: 0, attrs: {} };
  cells[a] = { tile: DEFAULT_TILE, rot: 0, attrs: {} };
}

/**
 * One edit → a new realm (the input is never changed) and the cells it touched:
 *   { op: "place", key, tile, entry } | { op: "rotate", key, by } | { op: "remove", key } | { op: "attrs", key, attrs }
 * Returns { realm, changed: [keys] } or throws a sentence the GM reads.
 */
export function applyEdit(realm, edit, lib = null) {
  const next = clone(realm);
  const cells = next.cells;
  const k = edit.key;
  if (!cells[k]) throw new Error(`no cell ${k} on this scene`);
  const a = anchorOf(next, k);
  const changed = new Set([a, ...Object.entries(cells).filter(([, c]) => c.part === a).map(([x]) => x)]);
  if (edit.op === "place") {
    const fp = footprintAt(next, k, edit.entry);
    if (!fp) throw new Error(`« ${edit.entry?.name ?? edit.tile} » needs ${edit.entry.offsets.length} cells in a row from here: one is outside the scene`);
    // whatever stood on the cells it covers goes (a model under any of them is cleared whole)
    for (const x of fp) { const ax = anchorOf(next, x); for (const [y, c] of Object.entries(cells)) if (y === ax || c.part === ax) changed.add(y); clearModel(cells, ax); }
    const was = realm.cells[a];
    clearModel(cells, a);
    cells[k] = { tile: edit.tile, rot: edit.rot ?? 0, attrs: { ...(a === k && !edit.attrs ? keptOnSwap(was, lib?.get(was.tile), edit.entry) : edit.attrs ?? {}) } };
    for (const x of fp.slice(1)) cells[x] = { part: k };
    fp.forEach((x) => changed.add(x));
  } else if (edit.op === "rotate") {
    // D-40.1: terrain is autotiled (D-37), its rotation is never read; a turn that changes nothing is refused, not « ok »
    const entry = lib?.get(cells[a].tile) ?? edit.entry;
    if (!entry) throw new Error(`rotate needs the library entry of « ${cells[a].tile} »`);
    if (entry.kind !== "fixed") throw new Error(AUTOTILED);
    cells[a].rot = (((cells[a].rot ?? 0) + (edit.by ?? 1)) % 6 + 6) % 6;
  } else if (edit.op === "remove") {
    clearModel(cells, a);
  } else if (edit.op === "attrs") {
    cells[a].attrs = { ...(cells[a].attrs ?? {}), ...edit.attrs };
    for (const [x, v] of Object.entries(cells[a].attrs)) if (v === null || v === "") delete cells[a].attrs[x];
  } else throw new Error(`unknown edit ${edit.op}`);
  return { realm: next, changed: [...changed] };
}

/* ------------------------------------------------ the layout ------------------------------------------------ */

/**
 * The levels of a fixed tile: a GM tile imported from an establishment keeps every generated level (D-40.5),
 * { levels: { "1": path, "2": path }, level: n } ; a library tile has one building and no levels.
 */
export const tileLevels = (entry) => Object.keys(entry?.levels ?? {}).map(Number).filter((n) => Number.isInteger(n)).sort((a, b) => a - b);
/** Which level a cell shows: its own override, else the tile's current level, else its highest. */
export function cellLevel(entry, cell) {
  const ls = tileLevels(entry);
  if (!ls.length) return null;
  const want = Number(cell?.attrs?.level ?? entry.level);
  return ls.includes(want) ? want : ls.at(-1);
}
/** The key of the building file a cell needs: the tile id, or « id@level » for a tile with levels. */
export function buildingKey(entry, cell) {
  const l = cellLevel(entry, cell);
  return l === null ? entry.id : `${entry.id}@${l}`;
}
/** Where that building file is: the entry's building, or its level's. */
export function buildingPath(entry, bkey) {
  const l = bkey.split("@")[1];
  return l === undefined ? entry.building : entry.levels[l];
}

/** The building body a fixed model compiles from (verify.mjs storedBuilding, same rule; tested equal). */
export const storedBuilding = (doc) => (doc.form === "matrix" ? { form: "matrix", ...(doc.kind === "prop" ? { kind: "prop" } : {}), ...doc.body } : doc.body);

/** What a cell IS for the rules: its entry with the cell's overrides (movement, elevation…). */
export function cellRules(realm, k, lib) {
  const a = anchorOf(realm, k);
  const c = realm.cells[a];
  const entry = lib.get(c?.tile);
  return { anchor: a, entry, movement: c?.attrs?.movement ?? entry?.movement ?? "open", elevation: Number(c?.attrs?.elevation ?? entry?.elevation ?? 0) || 0 };
}

/**
 * The realm → a generator layout (the phase 3-5c format buildScene reads). Terrain kinds are hex words (autotiled: a
 * road, a river, a wall joins its neighbours by itself, D-37); a fixed model is an establishment over its cells,
 * compiled on this scene's own voxel lattice (any row: tested), turned by the cell's rotation (the roof ridge of a
 * parts building; a matrix prop is drawn as it is). buildings: Map id → building file (the library's building.json).
 */
export function realmLayout(realm, lib, buildings) {
  const hexes = [], establishments = [];
  for (const [k, c] of Object.entries(realm.cells)) {
    const [q, r] = k.split(",").map(Number);
    const a = anchorOf(realm, k);
    const anchor = realm.cells[a];
    const entry = lib.get(anchor?.tile) ?? lib.get(DEFAULT_TILE);
    const elevation = cellRules(realm, k, lib).elevation;
    if (entry?.kind === "terrain") hexes.push({ q, r, terrain: entry.terrain, elevation });
    else hexes.push({ q, r, terrain: "grass", elevation });
    if (c.part || entry?.kind !== "fixed") continue;
    const bk = buildingKey(entry, anchor);
    const doc = buildings.get(bk);
    if (!doc) throw new Error(`the building file of « ${entry.name} »${bk !== entry.id ? ` (level ${bk.split("@")[1]})` : ""} is not loaded`);
    // the footprint in the entry's own offset order: a building's walls (its door, its street walls) are numbered in
    // footprint order (compile.mjs siteOf), the order its file was written and verified for (verify.mjs SHAPES)
    const fp = (entry.offsets ?? [[0, 0]]).map(([dq, dr]) => ({ q: q + dq, r: r + dr }));
    const level = Number(bk.split("@")[1] ?? 1);
    establishments.push({ id: `cell-${q}_${r}`, footprint: fp, rotation: anchor.rot ?? 0, level, assets: { [level]: { building: storedBuilding(doc) } } });
  }
  return { format: "foundryrealm.layout", name: "realm", grid: { type: "hexoddr", size: realm.hexSize }, scale: { ftPerPx: FT_PER_HEX / realm.hexSize }, hexes, establishments };
}

/* ------------------------------------------------ build ------------------------------------------------ */

/** One hex's top picture from its voxel columns: RGBA, ppc px per voxel column, north up, height-shaded (D-37). */
export function topRaster(scene, k, ppc = 4) { return topRasterOf(scene, scene.tiles.get(k).columns, ppc); }

/** The top picture of any set of columns (one hex, or a chunk of hexes whose box is its mesh's: void columns left out). */
export function topRasterOf(scene, columns, ppc = 4) {
  let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity;
  for (const c of columns) { a0 = Math.min(a0, c.a); b0 = Math.min(b0, c.b); a1 = Math.max(a1, c.a); b1 = Math.max(b1, c.b); }
  const nx = a1 - a0 + 1, ny = b1 - b0 + 1, W = nx * ppc, H = ny * ppc;
  const data = new Uint8ClampedArray(W * H * 4);
  const rgb = new Map(PALETTE.map((e) => { const n = parseInt(e.rgb.slice(1), 16); return [e.id, [(n >> 16) & 255, (n >> 8) & 255, n & 255]]; }));
  const top = scene.opts.maxHeight;
  const topAt = (a, b) => { const o = scene.columns.get(scene.colKey(a, b)); if (!o?.voxels) return null; let y = o.voxels.length - 1; while (y >= 0 && !o.voxels[y]) y--; return y + 1; };
  for (const c of columns) {
    let y = c.voxels.length - 1;
    while (y >= 0 && !c.voxels[y]) y--;
    if (y < 0) continue;
    const col = rgb.get(c.voxels[y]) ?? [255, 0, 255];
    // higher is lighter, and a hill shade from the north-west (a slope facing it lighter, one facing away darker), so
    // roofs, walls and banks read from straight above (5c's known limit: roofs looked flat)
    const h = y + 1, hw = topAt(c.a - 1, c.b) ?? h, hn = topAt(c.a, c.b - 1) ?? h;
    const shade = Math.max(0.6, Math.min(1.3, 1 + 0.07 * ((h - hw) + (h - hn))));
    const f = (0.62 + 0.38 * Math.min(1, h / Math.max(8, top * 0.6))) * shade;
    const i0 = c.a - a0, j0 = c.b - b0;
    for (let dy = 0; dy < ppc; dy++) for (let dx = 0; dx < ppc; dx++) {
      const p = ((j0 * ppc + dy) * W + (i0 * ppc + dx)) * 4;
      data[p] = col[0] * f; data[p + 1] = col[1] * f; data[p + 2] = col[2] * f; data[p + 3] = 255;
    }
  }
  return { width: W, height: H, data, box: { x: a0 * scene.v, y: b0 * scene.v, width: nx * scene.v, height: ny * scene.v } };
}

const enc = new TextEncoder();
export { CHUNK_HEXES };

/**
 * What the Tiles of a scene were built FROM, besides its realm: the module version, every library entry (shipped and
 * the world's GM tiles) and the chunk size. An incremental build trusts the stored realm as « what the Tiles show »
 * only when this signature is the stored one (a module update or a changed library tile rebuilds the whole scene).
 */
export function buildSignature(version, lib) {
  const entries = [...lib.values()].map((e) => JSON.stringify(e)).sort();
  return bytesHash(enc.encode(JSON.stringify({ version, chunk: CHUNK_HEXES, entries })));
}
const sceneSig = (s) => JSON.stringify({ v: s.v, baseV: s.baseV, opts: s.opts, grid: s.grid });

/**
 * The hexes whose generator input differs between two realms (null: the whole scene must be built again: another
 * grid, other hexes, or a scene-wide height that moved). Read from the generator's own input (realmLayout), not from
 * the edited cells, so an autotiled neighbour that changes with the edit is in it.
 */
export function layoutChanges(prevRealm, realm, lib, buildings) {
  const A = loadLayout(realmLayout(prevRealm, lib, buildings)), B = loadLayout(realmLayout(realm, lib, buildings));
  if (JSON.stringify(A.grid) !== JSON.stringify(B.grid) || A.hexes.size !== B.hexes.size) return null;
  for (const k of B.hexes.keys()) if (!A.hexes.has(k)) return null;
  // scene-wide heights (gen/scene.mjs sceneHeights) read every hex: built with no hex, so it costs little
  if (sceneSig(buildScene(A, { seed: 1, only: new Set() })) !== sceneSig(buildScene(B, { seed: 1, only: new Set() }))) return null;
  const changed = new Set();
  for (const [k, h] of B.hexes) if (JSON.stringify(h) !== JSON.stringify(A.hexes.get(k))) changed.add(k);
  for (const L of [A, B]) {
    const other = L === A ? B : A;
    for (const [id, e] of L.establishments) if (JSON.stringify(e) !== JSON.stringify(other.establishments.get(id))) for (const f of e.footprint) changed.add(key(f.q, f.r));
  }
  return { changed, layout: B };
}

/**
 * Build the realm in this browser (D-38), merged by chunk (D-42.1): the scene's voxels (one generator pass, so every
 * hex is exactly what a whole build makes), one mesh (.glb), top picture and revision per chunk of CHUNK_HEXES ×
 * CHUNK_HEXES hexes (gen/tile.mjs, the phase 3 builder's own chunks), and the edge gate over every hex built.
 * opts.isolate: one hex built as if it had no neighbours (the planted mismatch the gate must catch).
 * opts.prev: the realm the scene holds now. Given, only the chunks the change can reach are built (gen/tile.mjs
 *   rebuildSet: the changed hexes, their neighbours, and the chunks of the hexes beside those); each is byte-identical
 *   to the same chunk of a whole build (tested). A change that moves the whole scene falls back to a whole build.
 * Returns { scene, chunks: Map(id → { keys, glb, mesh, raster, rev, hexRevs } | { keys, mesh: null }),
 *   hexes: Map(k → { rev, chunk }), top(k) → one hex's picture, partial: Set of chunk ids built | null (all),
 *   gate: { edges, mismatches, badEdges, violations }, ms }.
 */
export function buildRealm(realm, lib, buildings, { isolate = null, ppc = 4, prev = null, chunk = CHUNK_HEXES } = {}) {
  const t0 = Date.now();
  const diff = prev ? layoutChanges(prev, realm, lib, buildings) : null;
  const layout = diff?.layout ?? loadLayout(realmLayout(realm, lib, buildings));
  let groups, partial = null, only = null;
  if (diff) {
    const set = rebuildSet(layout, [...diff.changed, ...(isolate ? [isolate] : [])], chunk);
    partial = set.chunkIds; only = set.only;
    groups = new Map([...set.chunkIds].map((id) => [id, set.all.get(id)]));
  }
  const scene = buildScene(layout, { seed: 1, isolate, ...(only ? { only } : {}) });
  groups ??= chunkGroups(scene, [...scene.tiles.keys()], chunk);
  const hexes = new Map();
  const json = new Map();
  for (const k of scene.tiles.keys()) { const j = tileJSON(scene, k); json.set(k, j); hexes.set(k, { rev: bytesHash(enc.encode(JSON.stringify(j))) }); }
  const chunks = new Map();
  for (const id of [...groups.keys()].sort()) {
    const keys = groups.get(id);
    for (const k of keys) hexes.get(k).chunk = id;
    const cols = keys.flatMap((k) => scene.tiles.get(k).columns).filter((c) => c.voxels && c.voxels.some((x) => x));
    const m0 = meshRegion(scene, cols);
    if (!m0) { chunks.set(id, { keys, mesh: null }); continue; }
    const mesh = withHeight(m0, scene.v);
    const glb = toGLB(mesh, `chunk ${id}`);
    const raster = topRasterOf(scene, cols, ppc);
    const rev = `${bytesHash(glb)}${bytesHash(raster.data).slice(0, 4)}`;
    chunks.set(id, { keys, glb, mesh, raster, rev, hexRevs: Object.fromEntries(keys.map((k) => [k, hexes.get(k).rev])) });
  }
  // the gate over every hex built (each exactly as a whole build makes it): with prev, the rebuilt chunks and one ring
  // round them, so every edge of a changed hex is in it
  const gate = checkEdges([...json.values()]);
  return { scene, chunks, hexes, partial, gate, top: (k) => topRaster(scene, k, ppc), ms: Date.now() - t0 };
}

/**
 * 3D Canvas places a model with fillType « stretch » by scaling its height to the Tile's depth flag: depth / model
 * height, with the height floored at 1e-5 (levels-3d-preview 10.6.10, Tile3D.initModel, read 2026-12-22). A flat hex
 * inside the realm keeps only its top faces (its sides are hidden by its neighbours), so its height is 0 and it was
 * stretched about 100 000 times into a tall white prism (W299 recorded run). Every hex model gets a height of at least
 * one voxel: one zero-area triangle (two of its corners coincide, so it draws nothing) reaching one voxel below the
 * top; the box, the Tile's elevation and its depth follow, so the scale is exactly 1.
 * v: one voxel in canvas px (one voxel is v / 1000 in model units, gen/mesh.mjs).
 */
export function withHeight(mesh, v) {
  if (mesh.bbox.depth > 0) return mesh;
  const s = v / 1000, n = mesh.positions.length / 3;
  const [x, y, z] = mesh.positions.subarray(0, 3);
  const grow = (arr, extra) => { const o = new Float32Array(arr.length + extra.length); o.set(arr); o.set(extra, arr.length); return o; };
  const c = [...mesh.colors.subarray(0, 3)];
  const indices = n + 3 > 65535 ? new Uint32Array(mesh.indices.length + 3) : new Uint16Array(mesh.indices.length + 3);
  indices.set(mesh.indices); indices.set([n, n + 1, n + 2], mesh.indices.length);
  return { ...mesh,
    positions: grow(mesh.positions, [x, y, z, x, y - s, z, x, y, z]),
    normals: grow(mesh.normals, [0, 1, 0, 0, 1, 0, 0, 1, 0]),
    colors: grow(mesh.colors, [...c, ...c, ...c]),
    indices, triangles: mesh.triangles + 1,
    bbox: { ...mesh.bbox, bottom: mesh.bbox.bottom - v, depth: v } };
}

/** The gate's mismatches that touch these hexes: [{ edge, rule, detail }]. */
export function mismatchesTouching(gate, keys) {
  const s = new Set(keys);
  const bad = gate.badEdges.filter((e) => e.split("|").some((k) => s.has(k)));
  return bad.map((edge) => gate.violations.find((v) => v.edge === edge) ?? { edge, rule: "?", detail: "" });
}

/* ------------------------------------------------ movement ------------------------------------------------ */

/** A hex's six corners (px), pointy-top rows (Foundry HEXODDR), rounded to whole px so neighbours share them. */
export function hexCorners(hexSize, k) {
  const g = makeGrid("hexoddr", hexSize);
  const [q, r] = k.split(",").map(Number);
  const c = cubeToPoint(g, { q, r });
  const w = g.sizeX / 2, h = g.sizeY / 2;
  return [[0, -h], [w, -h / 2], [w, h / 2], [0, h], [-w, h / 2], [-w, -h / 2]].map(([dx, dy]) => [Math.round(c.x + dx), Math.round(c.y + dy)]);
}

/**
 * Movement as data (D-1: no PF2e check here). A « blocked » cell is ringed by walls where it meets a cell that is not
 * blocked (or the scene's edge), so two blocked neighbours share no wall; a « difficult » cell is a polygon of the
 * difficult Region. Returns { walls: [[x0, y0, x1, y1]], difficult: [[x0, y0, …]] }.
 */
export function movementShapes(realm, lib) {
  const g = makeGrid("hexoddr", realm.hexSize);
  const mv = (k) => (realm.cells[k] ? cellRules(realm, k, lib).movement : null);
  const walls = [], difficult = [];
  for (const k of Object.keys(realm.cells).sort()) {
    const m = mv(k);
    const corners = hexCorners(realm.hexSize, k);
    if (m === "difficult") difficult.push(corners.flat());
    if (m !== "blocked") continue;
    const [q, r] = k.split(",").map(Number);
    const c = cubeToPoint(g, { q, r });
    for (let i = 0; i < 6; i++) {
      const [x0, y0] = corners[i], [x1, y1] = corners[(i + 1) % 6];
      // the hex across this side: a point just beyond the side's middle
      const mx = (x0 + x1) / 2, my = (y0 + y1) / 2;
      const o = hexOfPoint(g, { x: mx + (mx - c.x) * 0.2, y: my + (my - c.y) * 0.2 });
      if (mv(key(o.q, o.r)) === "blocked") continue;
      walls.push([x0, y0, x1, y1]);
    }
  }
  return { walls, difficult };
}

/* ------------------------------------------------ export / import ------------------------------------------------ */

export function exportRealm(name, realm) {
  return { format: EXPORT_FORMAT, version: REALM_VERSION, name, realm: clone(realm) };
}
/** Is this text a location file (phase 5e), bare or inside one code fence as a chat model gives it? */
export const isLocationText = (text) => { try { return JSON.parse(String(text).trim().replace(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/, "$1")).format === LOCATION_FORMAT; } catch { return /"foundryrealm\.location"/.test(String(text)); } };
/** Parse an exported file's text: { name, realm } or throws the reasons. */
export function importRealm(text, lib = null) {
  let doc;
  try { doc = JSON.parse(text); } catch (e) { throw new Error(`not JSON: ${e.message}`); }
  if (doc?.format !== EXPORT_FORMAT) throw new Error(`not a FoundryRealm scene file (format « ${doc?.format} »)`);
  const errs = validateRealm(doc.realm, lib);
  if (errs.length) throw new Error(`the scene file is not valid: ${errs.join("; ")}`);
  return { name: String(doc.name ?? "FoundryRealm scene"), realm: doc.realm };
}

/* ------------------------------------------------ characters (D-35, D-40.3) ------------------------------------------------ */

/** A realm-scale token: a third of a hex (D-40.3). */
export const REALM_TOKEN = 1 / 3;
/** A character is 5 ft across (D-31). */
export const CHARACTER_FT = 5;
/**
 * A token's default size on this realm, in grid spaces: a third of a hex on the realm map; life-size in a village or a
 * building (5 ft over the hex's own feet: 0.5 on a 10 ft hex). The GM's own value (realm.tokenSize) wins.
 */
export function defaultTokenSize(realm) {
  if (realm.scale === "realm") return REALM_TOKEN;
  const ft = /^(ft|feet|')$/i.test(String(realm.units ?? "ft").trim()) ? Number(realm.distance) : NaN;
  return ft > 0 ? CHARACTER_FT / ft : REALM_TOKEN;
}
export function tokenSize(realm) {
  const own = Number(realm?.tokenSize);
  return own > 0 ? own : defaultTokenSize(realm);
}
/** « Show characters in voxel » (D-35): a scene setting, on unless the GM turned it off. */
export const showTokens3D = (realm) => realm?.showTokens3D !== false;

/* ------------------------------------------------ nesting (D-34, D-40.2) ------------------------------------------------ */

/** The « enter scene » link a cell carries: { scene, cell? } or null (attrs.enter on the cell or its anchor). */
export function enterLink(realm, k) {
  const a = anchorOf(realm, k);
  const e = realm?.cells?.[a]?.attrs?.enter;
  return e && typeof e.scene === "string" && e.scene ? { scene: e.scene, ...(typeof e.cell === "string" && e.cell ? { cell: e.cell } : {}) } : null;
}
/** The tile a converted pin stands as when the map draws no place there: the GM picks another (D-46.3). */
export const PIN_TILE = "realm-village";
const sameName = (a, b) => { const n = (s) => String(s ?? "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").trim().toLowerCase(); return !!n(a) && n(a) === n(b); };
/**
 * Phase 1's pins → « enter scene » cells of a realm map (D-46.2). pins: [{ id, name, x, y, scene, journal, from: { width,
 * height } }], x and y on a map of size `from` (the same picture, whatever its size here).
 * A pin goes to the place of its name within two hexes, else to its own hex, else to the nearest that is free: never on
 * water, a road or a bridge (the line would be cut), never on another place. A cell that already holds the pin is left as
 * it is, so a second run changes nothing. Returns { realm, placed: [{ id, key, tile }], already: [{ id, key }] }; throws
 * when a pin has no free cell, before anything is changed.
 */
export function pinsToCells(realm, pins, lib) {
  if (realm.scale !== "realm") throw new Error("pins become tiles on a scene of scale « realm »");
  const next = clone(realm), placed = [], already = [];
  const g = makeGrid("hexoddr", realm.hexSize), size = sceneSize(realm);
  const at = Object.keys(next.cells).filter((k) => !next.cells[k].part).map((k) => { const [q, r] = k.split(",").map(Number); return { k, c: cubeToPoint(g, { q, r }) }; });
  const has = new Map(at.filter(({ k }) => next.cells[k].attrs?.pin).map(({ k }) => [next.cells[k].attrs.pin, k]));
  const isPlace = (k) => lib.get(next.cells[k].tile)?.behaviour?.type === "enterScene";
  const linked = (k) => { const a = next.cells[k].attrs ?? {}; return !!(a.enter || a.enterName || a.pin); };
  const land = (k) => { const e = lib.get(next.cells[k].tile); return e?.kind === "terrain" && e.movement !== "swim" && !Object.values(groupsOf(e.terrain)).includes("linear"); };
  for (const p of pins) {
    if (has.has(p.id)) { already.push({ id: p.id, key: has.get(p.id) }); continue; }
    const x = p.x * size.width / (p.from?.width ?? size.width), y = p.y * size.height / (p.from?.height ?? size.height);
    const near = at.map(({ k, c }) => ({ k, d: Math.hypot(c.x - x, c.y - y) })).sort((a, b) => a.d - b.d || (a.k < b.k ? -1 : 1));
    const named = near.find(({ k, d }) => d <= 2.2 * realm.hexSize && isPlace(k) && !linked(k) && sameName(next.cells[k].attrs?.name, p.name));
    const free = named ?? near.find(({ k }) => !linked(k) && (land(k) || (isPlace(k) && !next.cells[k].attrs?.name)));
    if (!free) throw new Error(`no free cell for the pin « ${p.name} »`);
    const c = next.cells[free.k], kept = isPlace(free.k);
    next.cells[free.k] = { tile: kept ? c.tile : PIN_TILE, rot: kept ? c.rot ?? 0 : 0,
      attrs: { ...(kept ? c.attrs : {}), name: p.name, enter: { scene: p.scene }, ...(p.journal ? { journal: p.journal } : {}), pin: p.id } };
    delete next.cells[free.k].attrs.doubt;
    has.set(p.id, free.k); placed.push({ id: p.id, key: free.k, tile: next.cells[free.k].tile });
  }
  return { realm: next, placed, already };
}
/** The cells the draft was not sure of (attrs.doubt says between what), row by row: what the GM has to look at (D-46.1). */
export const doubtfulCells = (realm) => Object.keys(realm?.cells ?? {}).filter((k) => realm.cells[k].attrs?.doubt)
  .map((k) => k.split(",").map(Number)).sort((a, b) => a[1] - b[1] || a[0] - b[0]).map((c) => c.join(","));

/** The cell a party enters a scene by: the link's cell, else the scene's own entry, else its middle cell. */
export function entryCell(realm, link = null) {
  for (const k of [link?.cell, realm.entry]) if (k && realm.cells[k] && !realm.cells[k].part) return k;
  const keys = Object.keys(realm.cells);
  const pts = keys.map((k) => k.split(",").map(Number));
  const mq = pts.reduce((s, p) => s + p[0], 0) / pts.length, mr = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  let best = keys[0], d = Infinity;
  for (const [i, [q, r]] of pts.entries()) { const x = Math.abs(q - mq) + Math.abs(r - mr) + Math.abs(q + r - mq - mr); if (x < d) { d = x; best = keys[i]; } }
  return best;
}
/**
 * Where n tokens of size `size` (grid spaces) stand inside one hex, as offsets from its centre in px: in a ring round
 * the centre, each a token apart, so a party never stacks on one point. hexSize in px.
 */
export function partyOffsets(n, size, hexSize) {
  if (n <= 1) return [{ x: 0, y: 0 }];
  // every token's centre stays inside the hex's inner circle less the token's own half-width (a 0.5 token on a 10 ft
  // hex: 100 px from the centre at most), so the whole party stands on the entry cell; a big party overlaps rather
  // than spill onto the neighbours (a wall, a house)
  const maxDist = Math.max(0, hexSize / 2 - (size * hexSize) / 2);
  const rings = Math.ceil((n - 1) / 6);
  const out = [];
  for (let i = 0; i < n; i++) {
    const ring = Math.ceil(i / 6), a = ((i - 1) % 6) * Math.PI / 3 + (ring % 2 ? 0 : Math.PI / 6);
    const d = maxDist * ring / rings;
    out.push(i === 0 ? { x: 0, y: 0 } : { x: Math.round(Math.cos(a) * d), y: Math.round(Math.sin(a) * d) });
  }
  return out;
}
/** A token's size in px on a hex-rows grid (Foundry 14.371 TokenDocument#getSize, common/documents/token.mjs 480–493). */
export function tokenPx(w, hexSize) {
  const g = makeGrid("hexoddr", hexSize);
  return { width: w * g.sizeX, height: (0.75 * Math.floor(w) + 0.5 * (w % 1) + 0.25) * g.sizeY };
}
/**
 * The breadcrumb a scene keeps (flag foundryrealm.nest, D-40.2): { parent: scene id, cell: the cell of the parent the
 * party left by, tokens: [{ actorId, x, y, width, height, name }] as they stood there }.
 */
export function validateNest(nest) {
  const e = [];
  if (!nest || typeof nest !== "object") return ["no breadcrumb"];
  if (typeof nest.parent !== "string" || !nest.parent) e.push("parent is a scene id");
  if (typeof nest.cell !== "string" || !/^-?\d+,-?\d+$/.test(nest.cell)) e.push("cell is q,r");
  if (!Array.isArray(nest.tokens)) e.push("tokens is a list");
  return e;
}
/** The chain from the top scene down to this one: [{ id, name }], following each scene's parent (no loops). */
export function breadcrumbChain(sceneId, getScene) {
  const out = [];
  const seen = new Set();
  let id = sceneId;
  while (id && !seen.has(id) && out.length < 12) {
    seen.add(id);
    const s = getScene(id);
    if (!s) break;
    out.unshift({ id, name: s.name });
    id = s.nest?.parent ?? null;
  }
  return out;
}

/* ------------------------------------------------ GM tiles (D-40.4) ------------------------------------------------ */

/** Every reason a GM tile record cannot join the library (empty = it can). */
export function validateGmTile(t) {
  const e = [];
  if (!t || typeof t !== "object") return ["not an object"];
  if (!/^gm-[a-z0-9-]+$/.test(t.id ?? "")) e.push(`id « ${t.id} » is gm-<name>`);
  if (t.madeBy !== "gm") e.push("madeBy is gm");
  if (!["fixed", "terrain"].includes(t.kind)) e.push("kind is fixed or terrain");
  if (t.kind === "fixed" && !(typeof t.building === "string" || Object.keys(t.levels ?? {}).length)) e.push("a fixed tile has a building file");
  if (t.kind === "terrain" && typeof t.terrain !== "string") e.push("a terrain tile has a terrain word");
  if (!Array.isArray(t.offsets) || !t.offsets.length) e.push("offsets is a list of [dq, dr]");
  for (const p of [t.building, t.top, ...Object.values(t.levels ?? {})]) if (p && (/^modules\//.test(p) || /(^|\/)library\//.test(p))) e.push(`${p}: a GM tile lives in the world's data, never in the module's library`);
  return e;
}

/* ------------------------------------------------ import a layout scene (D-40.5) ------------------------------------------------ */

/** A phase 2 layout's terrain word → the library tile drawn with that word (null: none in the library). */
export function terrainTile(word, lib) {
  if (word === "water") return lib.has("river") ? "river" : null;
  const order = ["grass", "dirt-road", "plaza", "wheat-field", "stone-wall"];
  const all = [...lib.values()].filter((t) => t.kind === "terrain" && t.scale === "local" && t.terrain === word && t.madeBy !== "gm");
  all.sort((a, b) => ((order.indexOf(a.id) + 1 || 99) - (order.indexOf(b.id) + 1 || 99)));
  return all[0]?.id ?? null;
}
/**
 * A layout scene (the D-14 image grid: buildLayout's JSON) → a realm, without regenerating anything:
 *   - each hex becomes a cell of the terrain tile drawn with its word (a word the library lacks gets a world terrain
 *     tile « gm-terrain-<word> », drawn by the same generator style);
 *   - each establishment becomes a GM tile carrying its building at every level it has (the files are written by the
 *     caller: paths(estId, level) says where), anchored on its first footprint hex, at its rotation and level.
 * Returns { realm, tiles: [GM tile records], files: [{ estId, level, doc }], skipped: [{ id, why }] }.
 */
export function realmFromLayout(layout, lib, { src, width, height, paths, taken = new Set() }) {
  const hexSize = Math.round(layout.grid?.size ?? 0);
  if (!(hexSize >= MIN_HEX)) throw new Error(`the layout has no hex size (grid.size ${layout.grid?.size})`);
  if (!/^hexoddr$/i.test(layout.grid?.typeName ?? "") && layout.grid?.type !== 2) throw new Error(`the layout's grid is ${layout.grid?.typeName ?? layout.grid?.type}, a FoundryRealm scene is hex rows (HEXODDR)`);
  const distance = Number(layout.scale?.distance ?? 10), units = String(layout.scale?.units ?? "ft");
  const cells = {}, tiles = [], files = [], skipped = [];
  const ids = new Set(taken);
  const terrainIds = new Map();
  for (const h of layout.hexes) {
    if (h.terrain === "void") continue;
    let tile = h.terrain === "building" ? DEFAULT_TILE : terrainTile(h.terrain, lib);
    if (!tile) {
      if (!terrainIds.has(h.terrain)) {
        const id = gmTileId(`terrain ${h.terrain}`, ids); ids.add(id); terrainIds.set(h.terrain, id);
        tiles.push({ id, scale: "local", category: "gm", name: h.terrain, description: `Imported ground « ${h.terrain} ».`, movement: "open", behaviour: { type: "none" }, attributes: {},
          madeBy: "gm", kind: "terrain", form: null, footprint: { hexes: 1, shape: 0 }, terrain: h.terrain, elevation: 0, offsets: [[0, 0]], top: null, building: null, origin: "import" });
      }
      tile = terrainIds.get(h.terrain);
    }
    const attrs = {};
    if (Number.isFinite(h.elevation) && h.elevation) attrs.elevation = h.elevation;
    cells[key(h.q, h.r)] = { tile, rot: 0, attrs };
  }
  for (const e of layout.establishments ?? []) {
    const fp = (e.footprint ?? []).filter((f) => cells[key(f.q, f.r)]);
    if (!fp.length || fp.length !== (e.footprint ?? []).length) { skipped.push({ id: e.id, why: "a footprint hex is outside the grid" }); continue; }
    const levels = Object.entries(e.assets ?? {}).filter(([, a]) => a?.building).map(([l, a]) => [Number(l), a.building]);
    if (!levels.length) { skipped.push({ id: e.id, why: "no generated building at any level" }); continue; }
    const id = gmTileId(e.name || e.id, ids); ids.add(id);
    const a = fp[0];
    const offsets = fp.map((f) => [f.q - a.q, f.r - a.r]);
    const lv = {};
    for (const [l, b] of levels) {
      const matrix = b.form === "matrix";
      const { form: _f, kind, ...body } = b;
      const doc = { format: "foundryrealm.building", version: 1, name: e.name || e.id, description: e.description ?? "", form: matrix ? "matrix" : "parts",
        ...(matrix && kind ? { kind } : {}), footprint: { establishment: e.id, hexes: fp.length }, body: matrix ? body : b };
      lv[l] = paths(id, l);
      files.push({ tileId: id, estId: e.id, level: l, doc, path: lv[l] });
    }
    const have = levels.map(([l]) => l);
    const level = have.includes(Number(e.level)) ? Number(e.level) : have.at(-1);
    tiles.push({ id, scale: "local", category: "gm", name: e.name || e.id, description: e.description ?? "", movement: "blocked", behaviour: { type: "none" }, attributes: {},
      madeBy: "gm", kind: "fixed", form: null, footprint: { hexes: fp.length, shape: null }, terrain: null, elevation: 0, offsets, top: null, building: null,
      levels: lv, level, origin: "import", establishment: e.id });
    for (const f of fp.slice(1)) cells[key(f.q, f.r)] = { part: key(a.q, a.r) };
    cells[key(a.q, a.r)] = { tile: id, rot: Number(e.rotation) || 0, attrs: {} };
  }
  const realm = { version: REALM_VERSION, shape: { type: "image", src, width, height }, scale: "local", hexSize, distance, units, cells };
  return { realm, tiles, files, skipped };
}

export { DIRS };
