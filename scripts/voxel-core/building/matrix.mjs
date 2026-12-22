// The matrix form of a building (phase 5b, D-36): layers of characters over the footprint, bottom-up.
//
// Why a second form: a chat model that cannot hold the parts language's rules can still draw a building layer by
// layer, like a plan. The grid is coarse on purpose: one character is a CELL of 2 × 2 voxel columns and one layer is
// 2 voxels tall (a 10 ft hex is 8 cells across; at D-31's scale a cell is 1.25 ft), and a layer group repeats, so a
// two-storey house is a dozen short groups, not 40 full slices.
//
// Compiled like the parts (compile.mjs): clipped to the footprint's body columns; the outer ring of columns stays ground
// (earth + plaza), so the street beside keeps its edges; the body stands on a stone foundation up to the site's base.
// Everything here is deterministic.

import { P } from "../gen/palette.mjs";

export const MATRIX_VERSION = 1;
/** Voxel columns per cell side and voxel layers per matrix layer (cubic cells). */
export const CELL = 2;

/** The fixed legend: one character per material, all `building`-class palette entries (the edge check reads class). */
export const LEGEND = [
  [".", null, "empty (air)"],
  ["S", "building.stone", "stone"],
  ["K", "building.stone.dark", "dark stone (foundations, chimneys, steps)"],
  ["T", "building.timber", "timber (walls, beams, shingle roof)"],
  ["D", "building.timber.dark", "door (dark timber); a door is D cells on a street wall, from layer 0 up"],
  ["P", "building.plaster", "plaster (white walls)"],
  ["B", "building.brick", "brick (red walls or roof tiles)"],
  ["H", "building.thatch", "thatch (straw roof)"],
  ["L", "building.slate", "slate (grey roof)"],
  ["G", "building.glass", "glass (windows)"],
  ["M", "building.metal", "metal (doors, roofs, fittings)"],
  // phase 5c (D-37): materials for trees, obstacles, decoration, lights and props (appended; the characters above keep
  // their meaning)
  ["F", "building.leaf", "foliage (leaves, bushes, hedges)"],
  ["E", "building.leaf.dark", "dark foliage (pine needles, deep shade)"],
  ["W", "building.bark", "bark (tree trunks, logs, roots)"],
  ["R", "building.rock", "rock (boulders, rubble, standing stones)"],
  ["O", "building.fire", "fire (flames, embers, lava glow)"],
  ["Y", "building.light", "light (lamp glass, glowing things)"],
  ["C", "building.crystal", "crystal (gems, magic stone)"],
  ["A", "building.water", "water (a basin, a trough, a pool)"],
  ["N", "building.cloth", "cloth (banners, awnings, tents)"],
];
const CHAR = new Map(LEGEND.map(([c, name]) => [c, name ? P[name] : 0]));
const CHAR_OF_ID = new Map(LEGEND.filter(([, n]) => n).map(([c, n]) => [P[n], c]));
const STREET = new Set(["road", "plaza"]);

/**
 * The cell grid of a site: which cells hold body columns (#), only outer-ring columns (-), or nothing ( ).
 * Rows run north to south (canvas y), characters west to east (canvas x).
 */
export function cellGrid(site) {
  let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity;
  for (const c of site.columns) { a0 = Math.min(a0, c.a); b0 = Math.min(b0, c.b); a1 = Math.max(a1, c.a); b1 = Math.max(b1, c.b); }
  const w = Math.floor((a1 - a0) / CELL) + 1, h = Math.floor((b1 - b0) / CELL) + 1;
  const cells = Array.from({ length: h }, () => Array.from({ length: w }, () => ({ body: [], ring: [] })));
  for (const c of site.columns) {
    const cell = cells[Math.floor((c.b - b0) / CELL)][Math.floor((c.a - a0) / CELL)];
    (c.inset ? cell.ring : cell.body).push(c);
  }
  const mask = cells.map((row) => row.map((x) => (x.body.length ? "#" : x.ring.length ? "-" : " ")).join(""));
  return { a0, b0, w, h, cells, mask };
}

/** A cell's centre in canvas px and the site wall it is nearest to (as compile.mjs's edgeOf, for a cell). */
function nearestWall(site, g, ci, cj) {
  const v = site.v;
  const p = { x: (g.a0 + ci * CELL + CELL / 2) * v, y: (g.b0 + cj * CELL + CELL / 2) * v };
  let best = null, bd = Infinity;
  for (const e of site.edges) {
    const dx = p.x - e.mid.x, dy = p.y - e.mid.y;
    const t = dx * e.side.x + dy * e.side.y, nrm = dx * e.nrm.x + dy * e.nrm.y;
    const tc = Math.max(-e.halfSide, Math.min(e.halfSide, t));
    const d = Math.hypot(t - tc, nrm);
    if (d < bd - 1e-9) { bd = d; best = e; }
  }
  return best;
}

/** Expand the layer groups into one row array per layer (bottom-up). */
export function expandLayers(body) {
  const out = [];
  for (const g of body.layers ?? []) for (let k = 0; k < (g.repeat ?? 1); k++) out.push(g.rows);
  return out;
}

/**
 * The matrix gate: shape, legend, door, support, height. Errors are { path, what, fix } for the verifier.
 * `site` from compile.mjs siteOf; returns { errors, warnings, layers, grid }.
 */
export function validateMatrix(body, site, { prop = false } = {}) {
  const errors = [], warnings = [];
  const g = cellGrid(site);
  const E = (path, what, fix) => errors.push({ path, what, fix });
  const groups = body.layers ?? [];
  groups.forEach((grp, gi) => {
    const p = `/body/layers/${gi}`;
    if (!Array.isArray(grp.rows)) return;
    if (grp.rows.length !== g.h) E(`${p}/rows`, `has ${grp.rows.length} rows, the footprint grid has ${g.h}`, `give exactly ${g.h} rows, one per line of the mask, north first`);
    grp.rows.forEach((row, ri) => {
      if (typeof row !== "string") return;
      if (row.length !== g.w) E(`${p}/rows/${ri}`, `is ${row.length} characters long, the grid is ${g.w} wide`, `make every row exactly ${g.w} characters, using . for empty cells`);
      const bad = [...new Set([...row].filter((ch) => !CHAR.has(ch)))];
      if (bad.length) E(`${p}/rows/${ri}`, `uses ${bad.map((c) => JSON.stringify(c)).join(", ")}, not in the legend`, `use only ${LEGEND.map(([c]) => c).join(" ")}`);
    });
  });
  const layers = expandLayers(body);
  if (errors.length) return { errors, warnings, layers, grid: g };

  const filled = (L, i, j) => L >= 0 && L < layers.length && j >= 0 && j < g.h && i >= 0 && i < g.w && g.mask[j][i] === "#" && layers[L][j][i] !== ".";
  // clipped characters: material drawn outside the body (the ring or outside the footprint) is dropped
  let clipped = 0;
  for (const L of layers) for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) if (g.mask[j][i] !== "#" && L[j][i] !== ".") clipped++;
  if (clipped) warnings.push(`${clipped} cell(s) drawn outside the # cells of the mask were dropped (the outer ring stays ground)`);

  const bodyCells = [];
  for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) if (g.mask[j][i] === "#") bodyCells.push([i, j]);
  const ground = bodyCells.filter(([i, j]) => filled(0, i, j)).length;
  if (!layers.length) E("/body/layers", "has no layer", "give the layers bottom-up, the ground floor first");
  else if (prop && !ground) E("/body/layers/0", "fills none of the # cells", "the bottom layer stands on the ground: fill at least the cells the thing rests on (a trunk, a post, a base)");
  else if (!prop && ground * 2 < bodyCells.length) E("/body/layers/0", `fills ${ground} of the ${bodyCells.length} # cells`, "the bottom layer is the ground floor: fill at least half of the # cells (walls and floor), not only a few posts");

  // door: a D cell in layer 0 on the body's border, nearest a wall that faces a road or plaza (when the site has one)
  const street = site.edges.filter((e) => STREET.has(e.faces)).map((e) => e.i);
  // « on the border »: within 2 cells of a cell that is not #, so a door behind a porch deck still counts
  const border = (i, j) => { for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) { const ii = i + di, jj = j + dj; if (jj < 0 || jj >= g.h || ii < 0 || ii >= g.w || g.mask[jj][ii] !== "#") return true; } return false; };
  // a prop (5c: tree, lantern, cart…) has no door
  const doors = prop ? [] : layers.length ? bodyCells.filter(([i, j]) => (layers[0][j][i] === "D" || layers[1]?.[j]?.[i] === "D") && border(i, j)) : [];
  if (!prop && layers.length && !doors.length) E("/body/layers/0", "has no door: no D cell in layer 0 or 1 near the border of the # cells", `put 2 or 3 D cells side by side on the border cells${street.length ? ` nearest a street wall (walls ${street.join(", ")})` : ""}, in layer 0 and the layers above up to about 7 ft`);
  else if (!prop && street.length && !doors.some(([i, j]) => street.includes(nearestWall(site, g, i, j).i))) {
    const at = doors.map(([i, j]) => nearestWall(site, g, i, j)).map((e) => `wall ${e.i} (${e.compass}, ${e.faces})`);
    E("/body/layers/0", `has its door on ${[...new Set(at)].join(", ")}, which faces no street`, `move the D cells to the border on the side of a street wall: walls ${street.join(", ")} (${street.map((s) => site.edges[s].compass).join(", ")})`);
  }

  // support: every filled cell joins the ground floor through filled cells (6 neighbours); nothing floats
  if (layers.length && !errors.length) {
    const seen = new Set(), k = (L, i, j) => `${L}:${i}:${j}`, stack = [];
    for (const [i, j] of bodyCells) if (filled(0, i, j)) { seen.add(k(0, i, j)); stack.push([0, i, j]); }
    while (stack.length) {
      const [L, i, j] = stack.pop();
      for (const [dl, di, dj] of [[1, 0, 0], [-1, 0, 0], [0, 1, 0], [0, -1, 0], [0, 0, 1], [0, 0, -1]]) {
        const n = [L + dl, i + di, j + dj];
        if (filled(...n) && !seen.has(k(...n))) { seen.add(k(...n)); stack.push(n); }
      }
    }
    const floating = [];
    for (let L = 0; L < layers.length; L++) for (const [i, j] of bodyCells) if (filled(L, i, j) && !seen.has(k(L, i, j))) floating.push([L, i, j]);
    if (floating.length) {
      const [L, i, j] = floating[0];
      E(`/body/layers/${groupOf(groups, L)}`, `${floating.length} cell(s) float with nothing under or beside them (first: layer ${L}, row ${j}, column ${i})`, "every filled cell must touch a filled cell below or beside it: fill the cells under it or remove it");
    }
  }

  // height: the top within the tile's layers
  const top = site.base + layers.length * CELL;
  if (top >= site.maxHeight) E("/body/layers", `stacks ${layers.length} layers, ${Math.ceil((top - site.maxHeight + 1) * site.ftPerVoxel)} ft above the highest allowed`, `use at most ${Math.floor((site.maxHeight - 1 - site.base) / CELL)} layers in all (repeat counts included)`);
  return { errors, warnings, layers, grid: g };
}

function groupOf(groups, L) {
  let n = 0;
  for (let gi = 0; gi < groups.length; gi++) { n += groups[gi].repeat ?? 1; if (L < n) return gi; }
  return Math.max(0, groups.length - 1);
}

/** Compile a matrix body over a site, with the same contract as compile.mjs compileBuilding. */
export function compileMatrix(body, site, groundCol) {
  const H = site.maxHeight, base = site.base;
  const errors = [];
  const g = cellGrid(site);
  const layers = expandLayers(body);
  const vox = new Map(site.columns.map((c) => [`${c.a}:${c.b}`, new Uint8Array(H)]));
  const put = (c, y0, y1, p) => { const x = vox.get(`${c.a}:${c.b}`); for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) x[y] = p; };
  // a prop (phase 5c) stands on grass: ring and body columns are earth and grass, the layers start at the ground
  const prop = body.kind === "prop";
  for (const c of site.columns) {
    const gr = groundCol(c);
    if (prop) { put(c, 0, gr - 1, P.earth); put(c, gr - 1, gr, (c.a + c.b) % 2 ? P["grass.0"] : P["grass.1"]); }
    else if (c.inset) { put(c, 0, gr - 1, P.earth); put(c, gr - 1, gr, (c.a + c.b) % 2 ? P["plaza.0"] : P["plaza.1"]); }
    else put(c, 0, base, P["building.stone.dark"]);
  }
  let top = base;
  layers.forEach((rows, L) => {
    for (let j = 0; j < g.h; j++) for (let i = 0; i < g.w; i++) {
      const id = CHAR.get(rows?.[j]?.[i] ?? ".") ?? 0;
      if (!id) continue;
      for (const c of g.cells[j][i].body) put(c, base + L * CELL, base + (L + 1) * CELL, id);
      top = Math.max(top, base + (L + 1) * CELL);
    }
  });
  if (top >= H) errors.push(`too tall: the building needs ${top} layers and a tile holds ${H - 1}`);
  const cellFt = CELL * site.ftPerVoxel;
  const floors = (body.floors?.length ? body.floors : [{ name: "ground floor", layer: 0 }]).map((f) => ({ name: f.name, height: Math.round((f.layer ?? 0) * cellFt) }));
  return { voxels: vox, floors, top, errors };
}

/**
 * Voxels → matrix (the reverse, for worked examples and converting a parts building): each cell takes the most common
 * material of its body voxels over its 2 layers, or « . » when fewer than half are filled; equal consecutive layers
 * become one group with a repeat count.
 */
export function matrixFromVoxels(site, voxels) {
  const g = cellGrid(site);
  let topL = 0;
  for (const c of site.columns) if (!c.inset) { const x = voxels.get(`${c.a}:${c.b}`); for (let y = x.length - 1; y >= site.base; y--) if (x[y]) { topL = Math.max(topL, Math.ceil((y + 1 - site.base) / CELL)); break; } }
  const layers = [];
  for (let L = 0; L < topL; L++) {
    const rows = [];
    for (let j = 0; j < g.h; j++) {
      let row = "";
      for (let i = 0; i < g.w; i++) {
        const cols = g.cells[j][i].body;
        if (!cols.length) { row += "."; continue; }
        const count = new Map(); let n = 0, filledN = 0;
        for (const c of cols) for (let y = site.base + L * CELL; y < site.base + (L + 1) * CELL; y++) { n++; const id = voxels.get(`${c.a}:${c.b}`)[y]; if (id) { filledN++; count.set(id, (count.get(id) ?? 0) + 1); } }
        if (filledN * 2 < n) { row += "."; continue; }
        // a door voxel anywhere in the cell keeps the cell a door (doors are thin); else the most common material
        const best = count.has(P["building.timber.dark"]) ? P["building.timber.dark"] : [...count.entries()].sort((x, y) => y[1] - x[1] || x[0] - y[0])[0][0];
        row += CHAR_OF_ID.get(best) ?? "S";
      }
      rows.push(row);
    }
    const last = layers.at(-1);
    if (last && last.rows.join("|") === rows.join("|")) last.repeat++;
    else layers.push({ repeat: 1, rows });
  }
  while (layers.length && layers.at(-1).rows.every((r) => /^\.*$/.test(r))) layers.pop(); // no empty slice on top
  return { layers };
}

/** What the model is told about a site for the matrix form: the mask and the cell size. */
export function describeMatrixSite(site) {
  const g = cellGrid(site);
  return { mask: g.mask, width: g.w, rows: g.h, cellFt: +(CELL * site.ftPerVoxel).toFixed(3), maxLayers: Math.floor((site.maxHeight - 1 - site.base) / CELL) };
}
