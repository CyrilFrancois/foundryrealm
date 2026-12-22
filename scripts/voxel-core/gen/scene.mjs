// Layout → voxel columns, one tile per hex, joined to its neighbours (D-19, D-22).
//
// How tiles join by construction (so the edge check is a test, not a hope):
// - All tiles share ONE voxel lattice over the scene (column (a, b) centred at ((a+.5)v, (b+.5)v) canvas px), and a
//   column belongs to the hex Foundry would put its centre in. Tiles therefore partition the ground: no gap, no overlap.
// - Ground height is the piecewise-linear interpolation of hex elevations over the triangles of hex centres (the dual
//   lattice). Two tiles meeting at an edge read the same triangle, so heights agree on both sides.
// - Linear features (road, river channel, wall) are bands around the segment joining two hex centres; each tile draws
//   the half of the segment inside itself, so the band crosses the edge at the same place on both sides.
// A tile depends only on its own hex, its 6 neighbours and, for a building, its establishment.

import { makeGrid, cubeToPoint, hexOfPoint, DIRS, neighbour, key, opposite } from "./hex.mjs";
import { P, normaliseTerrain } from "./palette.mjs";
import { siteOf, compileBuilding, specHash, DEFAULT_FT_PER_PX } from "../building/compile.mjs";
import { compileMatrix } from "../building/matrix.mjs";
import { STYLES, groupsOf, sharedGroup, GROUP_EDGE } from "./styles.mjs";

/** A layout's terrain word: a phase 5c style word as is, else the phase 3 keywords and their aliases. */
export function terrainWord(w) {
  const t = String(w ?? "").trim().toLowerCase();
  return STYLES[t] ? t : normaliseTerrain(w);
}

export const DEFAULTS = {
  perHex: 16, // voxels across a hex (flat to flat = grid size): v = size / 16 → 12.5 px at 200 px hexes
  // Heights are in feet on the scene's own scale (D-31: ftPerPx = the grid's feet per hex / its size in px; a voxel is
  // cubic, so a layer is ftPerPx × voxel px feet). Layer counts are derived per scene by sceneHeights().
  maxHeight: null, // voxel layers per tile; null = derived: the highest ground + maxHeightFt, at most 256 (the schema's cap)
  maxHeightFt: 60, // room above the highest ground for a building, its roof, towers and chimneys
  base: 4, // ground voxels under elevation 0
  perElevation: 4, // voxel layers per elevation unit of the layout
  roadHalf: 1.6, riverHalf: 2.4, wallHalf: 1.5, // half-widths in voxels
  wallHeightFt: 10, // a town wall or palisade
  plainBlockFt: 20, // D-31: a building with no description is a plain block of 2 storeys (20 ft), never taller
  treeTrunkFt: [6, 10], treeCanopyFt: 6,
  riverDepth: 2,
  lakeMinWaterNeighbours: 3,
  seed: 1,
};

// ---- deterministic noise -------------------------------------------------------------------------------------
function hash3(seed, a, b) {
  let h = (seed * 374761393 + a * 668265263 + b * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

// ---- layout ------------------------------------------------------------------------------------------------------
/**
 * Normalise a layout (W268's exportLayout shape, or a hand-written fixture) into
 * { name, grid, hexes: Map(key → hex), establishments: Map(id → est) }.
 * Accepted: grid {type, size} (type a Foundry number 2..5 or a name hexoddr…); hexes [{q, r, terrain, elevation,
 * establishmentId, description}]; establishments [{id, footprint: [{q, r}], rotation, level, description}].
 */
export function loadLayout(layout) {
  const g = layout.grid ?? {};
  const grid = makeGrid(g.type ?? "hexoddr", g.size ?? 200);
  grid.type = g.type ?? "hexoddr";
  const hexes = new Map();
  for (const h of layout.hexes ?? []) {
    const q = Number(h.q), r = Number(h.r);
    if (!Number.isInteger(q) || !Number.isInteger(r)) throw new Error(`hex without integer q, r: ${JSON.stringify(h)}`);
    hexes.set(key(q, r), {
      q, r,
      terrain: h.establishmentId ? "building" : terrainWord(h.terrain),
      rawTerrain: h.terrain ?? "",
      elevation: Number.isFinite(Number(h.elevation)) ? Math.round(Number(h.elevation)) : 0,
      establishmentId: h.establishmentId ?? null,
    });
  }
  const establishments = new Map();
  for (const e of layout.establishments ?? []) {
    establishments.set(e.id, { id: e.id, footprint: e.footprint ?? [], rotation: e.rotation ?? 0, level: e.level ?? 1 });
    for (const f of e.footprint ?? []) {
      const h = hexes.get(key(f.q, f.r));
      if (h) { h.establishmentId = e.id; h.terrain = "building"; }
      else hexes.set(key(f.q, f.r), { q: f.q, r: f.r, terrain: "building", rawTerrain: "", elevation: 0, establishmentId: e.id });
    }
  }
  // Building hexes the GM has not painted into an establishment yet (mask-sampled): each connected patch becomes an
  // automatic establishment « auto-n », so it rises as one block instead of disappearing.
  let n = 0;
  for (const h of hexes.values()) {
    if (h.terrain !== "building" || h.establishmentId) continue;
    const id = `auto-${++n}`;
    const footprint = [];
    const stack = [h];
    h.establishmentId = id;
    while (stack.length) {
      const c = stack.pop();
      footprint.push({ q: c.q, r: c.r });
      for (let d = 0; d < 6; d++) {
        const o = hexes.get(key(neighbour(c, d).q, neighbour(c, d).r));
        if (o && o.terrain === "building" && !o.establishmentId) { o.establishmentId = id; stack.push(o); }
      }
    }
    establishments.set(id, { id, footprint, rotation: 0, level: 1, auto: true });
  }
  // W268's export carries each hex's centre (x, y, rounded) from Foundry's own grid: it must equal ours.
  for (const h of layout.hexes ?? []) {
    if (!Number.isFinite(h.x) || !Number.isFinite(h.y)) continue;
    const c = cubeToPoint(grid, { q: Number(h.q), r: Number(h.r) });
    if (Math.abs(c.x - h.x) > 1 || Math.abs(c.y - h.y) > 1) {
      throw new Error(`hex ${h.q},${h.r}: layout centre ${h.x},${h.y} differs from ${c.x.toFixed(1)},${c.y.toFixed(1)} (grid type ${g.type})`);
    }
  }
  // phase 4: a building spec (parts language) per establishment, for its current level (assets[level].building)
  for (const e of layout.establishments ?? []) {
    const spec = e.assets?.[String(e.level ?? 1)]?.building ?? null;
    if (spec && establishments.has(e.id)) establishments.get(e.id).building = spec;
  }
  const ftPerPx = Number(layout.scale?.ftPerPx) > 0 ? Number(layout.scale.ftPerPx) : DEFAULT_FT_PER_PX;
  return { name: layout.name ?? layout.scene?.name ?? "scene", grid, hexes, establishments, ftPerPx };
}

// ---- features -----------------------------------------------------------------------------------------------------
/** Which neighbours each linear feature of this hex reaches, per group (road, water, wall, lava; D-22, 5c). */
function linksByGroup(hex, nb) {
  const gs = groupsOf(hex.terrain);
  const out = {};
  for (const g of Object.keys(gs)) {
    if (gs[g] !== "linear") continue;
    out[g] = [];
    for (let d = 0; d < 6; d++) if (nb[d] && groupsOf(nb[d].terrain)[g]) out[g].push(d);
  }
  return out;
}
// the phase 3 keywords draw one feature: their own group's links
const OWN_GROUP = { road: "road", water: "water", wall: "wall" };

/** The typed edge between two hexes (symmetric: edgeType(a, b) equals edgeType(b, a)). */
export function edgeType(a, b, opts = DEFAULTS) {
  if (!a || !b || a.terrain === "void" || b.terrain === "void") {
    return { type: "open", height: a && b ? null : null };
  }
  const height = opts.base + ((a.elevation + b.elevation) / 2) * opts.perElevation;
  if (a.establishmentId && a.establishmentId === b.establishmentId) return { type: "building", height };
  if (a.terrain === "building" || b.terrain === "building") return { type: "buildingWall", height };
  // a shared linear group (road: road, plaza and the 5c road words; water; wall; lava → water)
  const g = sharedGroup(a.terrain, b.terrain);
  if (g) return { type: GROUP_EDGE[g], height };
  return { type: "ground", height };
}

/**
 * The scene's heights in voxel layers, from its scale (D-31). A voxel is cubic: ftPerVoxel = ftPerPx × (grid size /
 * perHex). Returns { ftPerVoxel, maxHeight, plainBlockLayers, wallLayers, trunkLayers, canopyLayers }; an explicit
 * opts.maxHeight (a test, an old tile) wins over the derived one.
 */
export function sceneHeights(L, opts, baseV) {
  const v = L.grid.size / opts.perHex;
  const ftPerVoxel = (L.ftPerPx ?? DEFAULT_FT_PER_PX) * v;
  const layers = (ft, min = 1) => Math.max(min, Math.round(ft / ftPerVoxel));
  const maxE = Math.max(0, ...[...L.hexes.values()].map((h) => h.elevation ?? 0));
  const maxHeight = opts.maxHeight ?? Math.min(256, baseV + maxE * opts.perElevation + Math.ceil(opts.maxHeightFt / ftPerVoxel));
  return {
    ftPerVoxel, maxHeight,
    plainBlockLayers: layers(opts.plainBlockFt, 3),
    wallLayers: layers(opts.wallHeightFt, 2),
    trunkLayers: opts.treeTrunkFt.map((ft) => layers(ft, 2)),
    canopyLayers: layers(opts.treeCanopyFt, 2),
  };
}

function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + t * dx), py - (ay + t * dy));
}

// ---- the scene -----------------------------------------------------------------------------------------------------
/**
 * Build every column of the scene.
 * opts.isolate: a hex key generated as if it had no neighbours (used only to plant a broken tile for the check).
 * Returns { grid, v, opts, hexes, establishments, columns: Map(colKey → {a, b, hex, voxels: Uint8Array}), tiles }.
 */
export function buildScene(layoutIn, optsIn = {}) {
  const L = layoutIn.hexes instanceof Map ? layoutIn : loadLayout(layoutIn);
  const { grid, hexes, establishments } = L;
  const opts = { ...DEFAULTS, ...optsIn };
  const v = grid.size / opts.perHex;
  const minE = Math.min(0, ...[...hexes.values()].map((h) => h.elevation));
  const baseV = opts.base - minE * opts.perElevation; // keeps every ground ≥ base voxels
  Object.assign(opts, sceneHeights(L, opts, baseV));
  const isolated = opts.isolate ?? null;
  // opts.only: build the columns of these hexes only (incremental rebuild); every other input stays the whole scene's,
  // so a hex built alone is byte-identical to the same hex in a whole build (tested)
  const only = opts.only ? new Set(opts.only) : null;
  if (only) for (const [id, e] of establishments) if (e.footprint.some((f) => only.has(key(f.q, f.r)))) for (const f of e.footprint) only.add(key(f.q, f.r));

  const neighboursOf = (h) => {
    if (key(h.q, h.r) === isolated) return [null, null, null, null, null, null];
    return DIRS.map((_, d) => hexes.get(key(neighbour(h, d).q, neighbour(h, d).r)) ?? null);
  };
  const groundOf = (h) => baseV + h.elevation * opts.perElevation;

  // establishment roof level: highest ground under its footprint + building height
  const estTop = new Map();
  for (const [id, e] of establishments) {
    let g = -Infinity;
    for (const f of e.footprint) { const h = hexes.get(key(f.q, f.r)); if (h) g = Math.max(g, groundOf(h)); }
    estTop.set(id, Math.min(opts.maxHeight - 1, (Number.isFinite(g) ? g : baseV) + opts.plainBlockLayers));
  }

  // precompute per hex: centre, neighbours, links
  const info = new Map();
  for (const [k, h] of hexes) {
    const c = cubeToPoint(grid, h);
    const nb = neighboursOf(h);
    const waterN = nb.filter((n) => n && groupsOf(n.terrain).water).length;
    const linksBy = linksByGroup(h, nb);
    info.set(k, { h, c, nb, linksBy, links: linksBy[OWN_GROUP[h.terrain]] ?? [], lake: h.terrain === "water" && waterN >= opts.lakeMinWaterNeighbours });
  }

  // ground height at a canvas point inside hex h (piecewise-linear over hex-centre triangles)
  function groundAt(I, px, py) {
    const { h, c, nb } = I;
    const ang = Math.atan2(py - c.y, px - c.x);
    // directions of the 6 neighbours' centres from this centre, sorted by angle (cached per hex)
    if (!I.dirs) {
      I.dirs = DIRS.map((_, d) => { const p = cubeToPoint(grid, neighbour(h, d)); return { d, x: p.x, y: p.y, ang: Math.atan2(p.y - c.y, p.x - c.x) }; });
      I.dirs.sort((u, w) => u.ang - w.ang);
    }
    const dirs = I.dirs;
    let i0 = dirs.length - 1;
    for (let i = 0; i < dirs.length; i++) if (dirs[i].ang <= ang) i0 = i;
    const n1 = dirs[i0], n2 = dirs[(i0 + 1) % 6];
    const e0 = groundOf(h);
    // A missing corner (scene border, void) takes the mean of the two others, which both tiles of the edge compute
    // the same way, so heights still agree at the scene's border.
    const has1 = nb[n1.d] && nb[n1.d].terrain !== "void", has2 = nb[n2.d] && nb[n2.d].terrain !== "void";
    let e1 = has1 ? groundOf(nb[n1.d]) : null, e2 = has2 ? groundOf(nb[n2.d]) : null;
    if (e1 === null && e2 === null) { e1 = e0; e2 = e0; }
    else if (e1 === null) e1 = (e0 + e2) / 2;
    else if (e2 === null) e2 = (e0 + e1) / 2;
    // barycentric in triangle (c, n1, n2)
    const x0 = c.x, y0 = c.y, x1 = n1.x, y1 = n1.y, x2 = n2.x, y2 = n2.y;
    const det = (y1 - y2) * (x0 - x2) + (x2 - x1) * (y0 - y2);
    const l0 = ((y1 - y2) * (px - x2) + (x2 - x1) * (py - y2)) / det;
    const l1 = ((y2 - y0) * (px - x2) + (x0 - x2) * (py - y2)) / det;
    const l2 = 1 - l0 - l1;
    return Math.round(l0 * e0 + l1 * e1 + l2 * e2);
  }

  // the lattice range covering all hexes
  let minA = Infinity, minB = Infinity, maxA = -Infinity, maxB = -Infinity;
  for (const I of info.values()) {
    if (only && !only.has(key(I.h.q, I.h.r))) continue;
    minA = Math.min(minA, Math.floor((I.c.x - grid.sizeX / 2) / v) - 1);
    maxA = Math.max(maxA, Math.ceil((I.c.x + grid.sizeX / 2) / v) + 1);
    minB = Math.min(minB, Math.floor((I.c.y - grid.sizeY / 2) / v) - 1);
    maxB = Math.max(maxB, Math.ceil((I.c.y + grid.sizeY / 2) / v) + 1);
  }

  // pass 1: assign columns to hexes
  const columns = new Map();
  const colKey = (a, b) => `${a}:${b}`;
  const hexColumns = new Map([...hexes.keys()].map((k) => [k, []]));
  for (let a = minA; a <= maxA; a++) {
    for (let b = minB; b <= maxB; b++) {
      const px = (a + 0.5) * v, py = (b + 0.5) * v;
      const hc = hexOfPoint(grid, { x: px, y: py });
      const k = key(hc.q, hc.r);
      if (!hexes.has(k) || (only && !only.has(k))) continue;
      const col = { a, b, hex: k, voxels: null };
      columns.set(colKey(a, b), col);
      hexColumns.get(k).push(col);
    }
  }
  // with opts.only, a column of a hex outside the subset reads as null, i.e. « another hex »: every user of hexAt
  // (inset, borders) only asks « is it this hex / this establishment », and only always holds whole establishments
  const hexAt = (a, b) => columns.get(colKey(a, b))?.hex ?? null;
  // distance (in lattice steps, Chebyshev) from a column to the nearest column of another hex, capped at cap
  function borderDist(col, cap) {
    for (let r = 1; r <= cap; r++) {
      for (let da = -r; da <= r; da++) for (let db = -r; db <= r; db++) {
        if (Math.max(Math.abs(da), Math.abs(db)) !== r) continue;
        if (hexAt(col.a + da, col.b + db) !== col.hex) return r;
      }
    }
    return cap + 1;
  }

  // the half width a neighbour draws its band of a group with: a member (plaza, lake) fills its hex, so it never narrows
  const bandHalf = (n, grp) => {
    if (!n) return Infinity;
    const S = STYLES[n.terrain];
    if (S) return S.bands?.[grp]?.half ?? Infinity;
    if (OWN_GROUP[n.terrain] !== grp) return Infinity;
    return n.terrain === "road" ? opts.roadHalf : n.terrain === "water" ? opts.riverHalf : opts.wallHalf;
  };
  // phase 5c: a style word's column (gen/styles.mjs). Bands are drawn at the interpolated ground g, which both tiles of
  // an edge share; « inner » changes (bumps, terraces, puddles) only where the column is 3+ columns from another hex.
  const layersOf = (ft) => Math.max(1, Math.round(ft / opts.ftPerVoxel));
  function styled(I, k, col, vox, g, px, py, shade, fine, fill) {
    const S = STYLES[I.h.terrain];
    const lx = px / v, ly = py / v, cx = I.c.x / v, cy = I.c.y / v;
    const c = {
      a: col.a, b: col.b, g, seed: opts.seed, shade, fine, lx, ly, cx, cy, dist: Math.hypot(lx - cx, ly - cy), L: layersOf,
      elev: (g - baseV) / opts.perElevation, band: {}, bandD: {}, // elev: the column's ground in elevation units (snow lines)
      bd: (cap) => borderDist(col, cap), bdAt: (a, b, cap) => borderDist({ a, b, hex: k }, cap), sameHex: (a, b) => hexAt(a, b) === k,
    };
    for (const [grp, B] of Object.entries(S.bands ?? {})) {
      let d = c.dist, on = c.dist <= B.half;
      for (const dd of I.linksBy[grp] ?? []) {
        const n = cubeToPoint(grid, neighbour(I.h, dd)), sd = segDist(lx, ly, cx, cy, n.x / v, n.y / v);
        d = Math.min(d, sd);
        if (sd <= Math.min(B.half, bandHalf(I.nb[dd], grp))) on = true; // the narrower width of the two hexes
      }
      c.bandD[grp] = d; c.band[grp] = on;
    }
    c.railLine = c.band.road && Math.abs((c.bandD.road ?? 9) - 1.2) < 0.5;
    let top = g, surf = S.surface ? S.surface(c) : P.earth;
    if (S.inner && c.bd(3) > 3) { const x = S.inner(c); if (x) { if (x.dy) top = Math.max(2, Math.min(opts.maxHeight - 2, g + x.dy)); if (x.surface) surf = x.surface; } }
    const depth = opts.riverDepth;
    if (S.lake) { fill(0, top - depth - 1, P.earth); fill(top - depth - 1, top - depth, S.lake(c)); }
    else { fill(0, top - 1, P.earth); fill(top - 1, top, surf); }
    for (const grp of ["water", "lava"]) {
      if (!c.band[grp]) continue;
      const B = S.bands[grp], dep = B.depth ?? depth;
      vox.fill(0, Math.max(0, g - dep - 1));
      fill(0, g - dep - 1, P.earth); fill(g - dep - 1, g - dep, B.pid(c));
    }
    if (c.band.road) { if (!S.lake && !c.band.water) fill(0, g - 1, P.earth); fill(g - 1, g, S.bands.road.pid(c)); }
    if (c.band.wall && !(S.gate && c.band.road)) {
      const B = S.bands.wall, n = layersOf(B.ft);
      const hgt = S.wallJag ? Math.max(2, Math.round(n * (0.45 + 0.55 * fine))) : n;
      fill(g, g + hgt, B.pid(c));
    }
    const dec = S.decor?.(c);
    if (dec) { const t0 = topOf(vox); for (const [y0, y1, p] of dec) fill(t0 + y0, t0 + y1, p); }
  }

  // pass 2: voxels
  for (const [k, cols] of hexColumns) {
    const I = info.get(k);
    const { h, c, nb, links } = I;
    for (const col of cols) {
      const vox = new Uint8Array(opts.maxHeight);
      col.voxels = vox;
      if (h.terrain === "void") continue;
      const px = (col.a + 0.5) * v, py = (col.b + 0.5) * v;
      const g = Math.max(1, Math.min(opts.maxHeight - 1, groundAt(I, px, py)));
      const fill = (y0, y1, p) => { for (let y = Math.max(0, y0); y < Math.min(opts.maxHeight, y1); y++) vox[y] = p; };
      // linear feature membership (distance in voxels to this hex's half segments, or the hub)
      const lx = px / v, ly = py / v, cx = c.x / v, cy = c.y / v;
      const half = h.terrain === "road" ? opts.roadHalf : h.terrain === "water" ? opts.riverHalf : opts.wallHalf;
      let onFeature = Math.hypot(lx - cx, ly - cy) <= half;
      for (const d of links) {
        const n = cubeToPoint(grid, neighbour(h, d));
        // a link is drawn at the narrower of the two hexes' widths, so both sides cross the edge alike (phase 5c)
        if (segDist(lx, ly, cx, cy, n.x / v, n.y / v) <= Math.min(half, bandHalf(nb[d], OWN_GROUP[h.terrain]))) onFeature = true;
      }
      const shade = hash3(opts.seed, Math.floor(col.a / 5), Math.floor(col.b / 5));
      const fine = hash3(opts.seed + 7, col.a, col.b);

      switch (h.terrain) {
        case "grass":
          fill(0, g - 1, P.earth); fill(g - 1, g, shade < 0.4 ? P["grass.0"] : shade < 0.75 ? P["grass.1"] : P["grass.2"]); break;
        case "field":
          fill(0, g - 1, P.earth); fill(g - 1, g, ((col.b % 4) + 4) % 4 < 2 ? P["field.crop"] : P["field.furrow"]); break;
        case "plaza":
          fill(0, g - 1, P.earth); fill(g - 1, g, (col.a + col.b) % 2 ? P["plaza.0"] : P["plaza.1"]); break;
        case "road":
          fill(0, g - 1, P.earth);
          fill(g - 1, g, onFeature ? (fine < 0.5 ? P["road.0"] : P["road.1"]) : shade < 0.5 ? P["grass.0"] : P["grass.1"]); break;
        case "water":
          if (I.lake) { fill(0, g - opts.riverDepth - 1, P.earth); fill(g - opts.riverDepth - 1, g - opts.riverDepth, P["water.open"]); }
          else if (onFeature) { fill(0, g - opts.riverDepth - 1, P.earth); fill(g - opts.riverDepth - 1, g - opts.riverDepth, P["water.channel"]); }
          else { fill(0, g - 1, P.earth); fill(g - 1, g, P["grass.2"]); }
          break;
        case "wall":
          fill(0, g - 1, P.earth); fill(g - 1, g, P["grass.0"]);
          if (onFeature) fill(g, g + opts.wallLayers, fine < 0.5 ? P["wall.0"] : P["wall.1"]);
          break;
        case "rock": {
          const bump = fine < 0.3 && borderDist(col, 2) > 2 ? 1 : 0;
          fill(0, g - 1 + bump, P.earth); fill(g - 1 + bump, g + bump, shade < 0.5 ? P["rock.0"] : P["rock.1"]); break;
        }
        case "forest":
          fill(0, g - 1, P.earth); fill(g - 1, g, P["forest.floor"]); break;
        case "building": {
          // plain block of the footprint (phase 3); inset by one column where it faces another hex not of its establishment
          let inset = false;
          // 8-neighbourhood: both hexes of an inner edge then make the same choice near the outer wall (no notch)
          for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) {
            const o = hexAt(col.a + da, col.b + db);
            if (o !== k) { const oh = o ? hexes.get(o) : null; if (!oh || oh.establishmentId !== h.establishmentId) inset = true; }
          }
          if (inset || !h.establishmentId) { fill(0, g - 1, P.earth); fill(g - 1, g, (col.a + col.b) % 2 ? P["plaza.0"] : P["plaza.1"]); }
          else { const top = estTop.get(h.establishmentId); fill(0, top - 2, P["building.wall"]); fill(top - 2, top, P["building.roof"]); }
          break;
        }
        default:
          if (STYLES[h.terrain]) styled(I, k, col, vox, g, px, py, shade, fine, fill);
      }
    }
    // forest trees: trunks at least 3 columns from any other hex, canopy within the hex; heights in feet (D-31)
    if (h.terrain === "forest") {
      const [t0, t1] = opts.trunkLayers;
      for (const col of cols) {
        if (hash3(opts.seed + 11, col.a, col.b) > 0.045 || borderDist(col, 3) <= 3) continue;
        const g = topOf(col.voxels);
        const trunk = t0 + Math.floor(hash3(opts.seed + 13, col.a, col.b) * (t1 - t0 + 1));
        for (let y = g; y < g + trunk && y < opts.maxHeight; y++) col.voxels[y] = P["forest.trunk"];
        for (let da = -1; da <= 1; da++) for (let db = -1; db <= 1; db++) {
          const o = columns.get(colKey(col.a + da, col.b + db));
          if (!o || o.hex !== k) continue;
          const leaf = (da + db) % 2 ? P["forest.leaf.1"] : P["forest.leaf.0"];
          const crown = opts.canopyLayers - (da && db ? Math.ceil(opts.canopyLayers / 3) : 0);
          for (let y = g + trunk; y < g + trunk + crown && y < opts.maxHeight; y++) o.voxels[y] = leaf;
        }
      }
    }
  }

  // phase 4: establishments with a building spec are compiled over their footprint's columns (D-25)
  const buildings = new Map();
  const siteFor = (id) => siteOf({
    grid, v, hexes, est: establishments.get(id), colsOfHex: (k) => hexColumns.get(k) ?? [],
    isOutside: (a, b) => { const o = hexAt(a, b); return !o || hexes.get(o).establishmentId !== id; },
    groundOfHex: groundOf, maxHeight: opts.maxHeight, ftPerPx: L.ftPerPx,
  });
  for (const [id, e] of establishments) {
    if (!e.building) continue;
    if (!e.footprint.some((f) => hexColumns.has(key(f.q, f.r)) && hexColumns.get(key(f.q, f.r)).length)) continue;
    const site = siteFor(id);
    const groundCol = (c) => Math.max(1, Math.min(opts.maxHeight - 1, groundAt(info.get(columns.get(colKey(c.a, c.b)).hex), (c.a + 0.5) * v, (c.b + 0.5) * v)));
    // phase 5b (D-36): a building is either a parts spec (D-25) or a matrix body ({ form: "matrix", layers })
    const isMatrix = e.building.form === "matrix";
    const r = isMatrix ? compileMatrix(e.building, site, groundCol) : compileBuilding(e.building, site, groundCol);
    for (const [ck, vox] of r.voxels) columns.get(ck).voxels = vox;
    buildings.set(id, { source: isMatrix ? "matrix" : "parts", hash: specHash(e.building), floors: r.floors, top: r.top, errors: r.errors, site });
  }

  // tiles: per hex, its columns in local coordinates and its declared edges
  const tiles = new Map();
  for (const [k, cols] of hexColumns) {
    const { h, c, nb } = info.get(k);
    const edges = DIRS.map((_, d) => edgeType(h, nb[d], opts));
    if (only && !only.has(k)) continue;
    const b = h.establishmentId ? buildings.get(h.establishmentId) : null;
    tiles.set(k, { hex: h, centre: c, edges, columns: cols, building: b ? { source: b.source, hash: b.hash } : null });
  }
  return { name: L.name, grid, v, opts, baseV, hexes, establishments, columns, colKey, tiles, buildings, siteFor, bounds: { minA, minB, maxA, maxB } };
}

export function topOf(vox) {
  for (let y = vox.length - 1; y >= 0; y--) if (vox[y]) return y + 1;
  return 0;
}

export { opposite };
