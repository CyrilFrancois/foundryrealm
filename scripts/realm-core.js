// FoundryRealm phase 5d (D-38): a FoundryRealm scene, as pure data and maths (no Foundry API here, so Node tests run it).
//
// A FoundryRealm scene is a normal Foundry scene with the flag foundryrealm.realm (D-33, D-34):
//   { version, shape: { type: "hexagon", sides: [A, B, C] } | { type: "image", src, width, height },
//     scale: "local" | "realm", hexSize, distance, units, cells: { "q,r": { tile, rot, attrs } | { part: "q,r" } } }
// Each cell holds a library tile id, a rotation (0..5, 60° steps) and per-cell attribute overrides; a fixed model of
// 2 or 3 hexes sits on its anchor cell and its other cells say { part: <anchor key> }. Tokens, walls and vision stay
// Foundry's own: this file only computes what the module writes (voxels, pictures, walls, a difficult Region).
//
// The voxels are built HERE, in the GM's browser, by the phase 3-5c generator itself (./voxel-core/, a byte copy of
// FoundryRealm/voxel/ checked by `npm test`), so a placed tile needs no Node watcher on the server.

import { buildScene } from "./voxel-core/gen/scene.mjs";
import { makeGrid, cubeToPoint, hexOfPoint, DIRS, key } from "./voxel-core/gen/hex.mjs";
import { meshRegion } from "./voxel-core/gen/mesh.mjs";
import { toGLB } from "./voxel-core/gen/export.mjs";
import { tileJSON, bytesHash } from "./voxel-core/gen/tile.mjs";
import { checkEdges } from "./voxel-core/check/edge-core.mjs";
import { PALETTE } from "./voxel-core/gen/palette.mjs";

export const REALM_VERSION = 1;
export const EXPORT_FORMAT = "foundryrealm.realm-scene";
export const DEFAULT_TILE = "grass";
/** The library's own voxel scale (phase 5c sampler, D-31): 10 ft per hex, whatever the hex size in pixels. */
export const FT_PER_HEX = 10;
export const SCALES = {
  local: { distance: 10, units: "ft" },
  realm: { distance: 6, units: "mi" }, // a realm hex is a day's walk split in four (hypothesis: the GM may change it)
};
export const MAX_SIDE = 12;
export const MIN_HEX = 50; // Foundry's minimum grid size (https://foundryvtt.com/article/scenes/, read 2026-12-16)

/* ------------------------------------------------ shapes ------------------------------------------------ */

/**
 * The cells of a hexagon whose sides, going round, are A, B, C, A, B, C cells long (A = B = C = n is the regular
 * hexagon of 3n² − 3n + 1 cells). Axial cells with 0 ≤ q ≤ A+B−2, 0 ≤ r ≤ A+C−2 and A−1 ≤ q+r ≤ A+B+C−3, shifted by
 * one hex so every cell lies inside the scene with a margin. Returns [{ q, r }] in row order.
 */
export function hexagonCells(A, B, C) {
  for (const s of [A, B, C]) if (!Number.isInteger(s) || s < 1 || s > MAX_SIDE) throw new Error(`a side is a whole number from 1 to ${MAX_SIDE}: ${s}`);
  const out = [];
  for (let r = 0; r <= A + C - 2; r++) for (let q = 0; q <= A + B - 2; q++) {
    if (q + r < A - 1 || q + r > A + B + C - 3) continue;
    out.push({ q: q + 1, r: r + 1 });
  }
  return out;
}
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
  else throw new Error("shape is a hexagon (sides A, B, C) or an image");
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
  if (!["hexagon", "image"].includes(realm.shape?.type)) e.push("shape.type is hexagon or image");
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
export function applyEdit(realm, edit) {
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
    clearModel(cells, a);
    cells[k] = { tile: edit.tile, rot: edit.rot ?? 0, attrs: {} };
    for (const x of fp.slice(1)) cells[x] = { part: k };
    fp.forEach((x) => changed.add(x));
  } else if (edit.op === "rotate") {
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
    const doc = buildings.get(entry.id);
    if (!doc) throw new Error(`the building file of « ${entry.name} » is not loaded`);
    const fp = Object.entries(realm.cells).filter(([x, y]) => x === k || y.part === k).map(([x]) => { const [fq, fr] = x.split(",").map(Number); return { q: fq, r: fr }; });
    establishments.push({ id: `cell-${q}_${r}`, footprint: fp, rotation: anchor.rot ?? 0, level: 1, assets: { 1: { building: storedBuilding(doc) } } });
  }
  return { format: "foundryrealm.layout", name: "realm", grid: { type: "hexoddr", size: realm.hexSize }, scale: { ftPerPx: FT_PER_HEX / realm.hexSize }, hexes, establishments };
}

/* ------------------------------------------------ build ------------------------------------------------ */

/** One hex's top picture from its voxel columns: RGBA, ppc px per voxel column, north up, height-shaded (D-37). */
export function topRaster(scene, k, ppc = 4) {
  const t = scene.tiles.get(k);
  let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity;
  for (const c of t.columns) { a0 = Math.min(a0, c.a); b0 = Math.min(b0, c.b); a1 = Math.max(a1, c.a); b1 = Math.max(b1, c.b); }
  const nx = a1 - a0 + 1, ny = b1 - b0 + 1, W = nx * ppc, H = ny * ppc;
  const data = new Uint8ClampedArray(W * H * 4);
  const rgb = new Map(PALETTE.map((e) => { const n = parseInt(e.rgb.slice(1), 16); return [e.id, [(n >> 16) & 255, (n >> 8) & 255, n & 255]]; }));
  const top = scene.opts.maxHeight;
  const topAt = (a, b) => { const o = scene.columns.get(scene.colKey(a, b)); if (!o?.voxels) return null; let y = o.voxels.length - 1; while (y >= 0 && !o.voxels[y]) y--; return y + 1; };
  for (const c of t.columns) {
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

/**
 * Build the whole realm in this browser: the scene's voxels (one generator pass, so every hex is exactly what a whole
 * build makes), each hex's mesh (.glb), top picture and revision, and the edge gate over every hex.
 * opts.isolate: one hex built as if it had no neighbours (the planted mismatch the gate must catch).
 * Returns { scene, hexes: Map(k → { glb, mesh, raster, rev }), gate: { edges, mismatches, badEdges, violations }, ms }.
 */
export function buildRealm(realm, lib, buildings, { isolate = null, ppc = 4 } = {}) {
  const t0 = Date.now();
  const scene = buildScene(realmLayout(realm, lib, buildings), { seed: 1, isolate });
  const hexes = new Map();
  for (const [k, t] of scene.tiles) {
    const m0 = meshRegion(scene, t.columns);
    if (!m0) continue;
    const mesh = withHeight(m0, scene.v);
    const glb = toGLB(mesh, `hex ${k.replace(",", "_")}`);
    const raster = topRaster(scene, k, ppc);
    const rev = `${bytesHash(glb)}${bytesHash(raster.data).slice(0, 4)}`;
    hexes.set(k, { glb, mesh, raster, rev });
  }
  const gate = checkEdges([...scene.tiles.keys()].map((k) => tileJSON(scene, k)));
  return { scene, hexes, gate, ms: Date.now() - t0 };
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
/** Parse an exported file's text: { name, realm } or throws the reasons. */
export function importRealm(text, lib = null) {
  let doc;
  try { doc = JSON.parse(text); } catch (e) { throw new Error(`not JSON: ${e.message}`); }
  if (doc?.format !== EXPORT_FORMAT) throw new Error(`not a FoundryRealm scene file (format « ${doc?.format} »)`);
  const errs = validateRealm(doc.realm, lib);
  if (errs.length) throw new Error(`the scene file is not valid: ${errs.join("; ")}`);
  return { name: String(doc.name ?? "FoundryRealm scene"), realm: doc.realm };
}

export { DIRS };
