// The building compiler (D-25): parts (schema.json) + the establishment's site → voxel columns on the scene lattice.
//
// Deterministic: the same spec and site give the same voxels. Everything is clipped to the footprint's columns: the
// compiler only ever writes the columns it is handed. The outer ring of columns (the « inset », the columns touching
// a column of another establishment, as in phase 3's plain block) stays ground, so the street beside keeps its
// ground and the edge check's R3 is unaffected; only a roof overhang, a sign or outside stairs may stand in it.
//
// Units: a spec speaks in feet; the site gives ftPerVoxel (map scale × voxel px), so a building has the same height
// in feet at 200 px and 400 px hexes (W269 DONE: « heights in feet, not voxel layers »).
//
// Export: siteOf() builds the site from buildScene's data, validateSpec() is the semantic gate (what a JSON schema
// cannot say: a door facing the street, a part outside the footprint, too tall), compileBuilding() writes voxels.

import { cubeToPoint, DIRS, neighbour, key } from "../gen/hex.mjs";
import { P } from "../gen/palette.mjs";

export const COMPILER_VERSION = 2; // 2: D-31 scale (feet per px from the scene), porch depth capped, chimney 2.5 ft square
// D-31 (DIRECTOR, 2026-12-21): one scale from the village map's squares, 200 px = 5 ft, so a 400 px hex is 10 ft and a
// storey of 10 ft is 400 px tall. A layout carries its scene's own scale (scale.ftPerPx = grid distance / grid size);
// this default applies to a layout without one. Replaces W273's 0.1 ft per px (D-30 (1)).
export const DEFAULT_FT_PER_PX = 0.025;

const MAT = {
  stone: P["building.stone"], timber: P["building.timber"], plaster: P["building.plaster"], thatch: P["building.thatch"],
  slate: P["building.slate"], brick: P["building.brick"], glass: P["building.glass"], metal: P["building.metal"],
};
const DARK = { stone: P["building.stone.dark"], timber: P["building.timber.dark"], plaster: P["building.stone"], brick: P["building.brick"], metal: P["building.metal"] };
const PITCH = { low: 0.5, medium: 0.8, steep: 1.2 }; // roof layers per column of run
const WINDOW_PERIOD = { sparse: 7, regular: 5, dense: 3 };
const STREET = new Set(["road", "plaza"]);

/** FNV-1a 32-bit over a canonical JSON (keys sorted), hex string: the spec's identity in tiles (R2) and manifests. */
export function specHash(spec) {
  const canon = (x) => Array.isArray(x) ? `[${x.map(canon).join(",")}]`
    : x && typeof x === "object" ? `{${Object.keys(x).sort().map((k) => `${JSON.stringify(k)}:${canon(x[k])}`).join(",")}}`
      : JSON.stringify(x);
  const s = `v${COMPILER_VERSION}|${canon(spec)}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

function compassOf(dx, dy) {
  const ang = (Math.atan2(-dy, dx) * 180) / Math.PI; // canvas y points south
  const names = ["east", "north-east", "north", "north-west", "west", "south-west", "south", "south-east"];
  return names[((Math.round(ang / 45) % 8) + 8) % 8];
}

/**
 * The site of an establishment, from buildScene's internals.
 * @param s {grid, v, hexes: Map, est: {id, footprint, rotation}, colsOfHex: (key) → [{a, b}], isOutside: (a, b) → bool,
 *           groundOfHex: (hex) → layer, maxHeight, ftPerPx}
 */
export function siteOf(s) {
  const { grid, v, hexes, est } = s;
  const fpKeys = new Set(est.footprint.map((f) => key(f.q, f.r)));
  const hexList = est.footprint.map((f, i) => ({ i, q: f.q, r: f.r, key: key(f.q, f.r), c: cubeToPoint(grid, f) }));
  const mean = hexList.reduce((m, h) => ({ x: m.x + h.c.x / hexList.length, y: m.y + h.c.y / hexList.length }), { x: 0, y: 0 });
  const halfSide = grid.size / (2 * Math.sqrt(3));
  const edges = [];
  for (const h of hexList) {
    for (let d = 0; d < 6; d++) {
      const nq = neighbour(h, d);
      const nk = key(nq.q, nq.r);
      if (fpKeys.has(nk)) continue;
      const n = hexes.get(nk);
      const nc = cubeToPoint(grid, nq);
      const mid = { x: (h.c.x + nc.x) / 2, y: (h.c.y + nc.y) / 2 };
      const len = Math.hypot(nc.x - h.c.x, nc.y - h.c.y);
      const nrm = { x: (nc.x - h.c.x) / len, y: (nc.y - h.c.y) / len };
      const side = { x: -nrm.y, y: nrm.x };
      const faces = !n || n.terrain === "void" ? "open" : n.terrain;
      edges.push({ i: edges.length, hex: h.i, d, faces, compass: compassOf(nrm.x, nrm.y), mid, nrm, side, halfSide });
    }
  }
  let base = -Infinity;
  for (const h of hexList) { const hx = hexes.get(h.key); if (hx) base = Math.max(base, s.groundOfHex(hx)); }
  const columns = [];
  for (const h of hexList) {
    for (const c of s.colsOfHex(h.key)) {
      let inset = false;
      for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]]) if (s.isOutside(c.a + da, c.b + db)) inset = true;
      columns.push({ a: c.a, b: c.b, hex: h.i, inset });
    }
  }
  return {
    id: est.id, rotation: est.rotation ?? 0, grid, v, hexes: hexList, edges, columns, centre: mean,
    base, maxHeight: s.maxHeight, ftPerVoxel: (s.ftPerPx ?? DEFAULT_FT_PER_PX) * v,
  };
}

/** What Claude is told about the site: hexes and walls by index, what each wall faces, the scale. */
export function describeSite(site) {
  const ft = (px) => Math.round(px * (site.ftPerVoxel / site.v));
  return {
    hexes: site.hexes.map((h) => ({ index: h.i, position: site.hexes.length === 1 ? "centre" : compassOf(h.c.x - site.centre.x, h.c.y - site.centre.y) })),
    walls: site.edges.map((e) => ({ edge: e.i, hex: e.hex, side: e.compass, faces: e.faces })),
    hexAcrossFt: ft(site.grid.size),
    maxHeightFt: Math.floor((site.maxHeight - 1 - site.base) * site.ftPerVoxel),
    streetEdges: site.edges.filter((e) => STREET.has(e.faces)).map((e) => e.i),
  };
}

// ---- semantic gate ------------------------------------------------------------------------------------------
/** Errors a JSON schema cannot catch, each one sentence Claude can act on. Empty = accepted (then compile checks height). */
export function validateSpec(spec, site) {
  const err = [];
  const nh = site.hexes.length, ne = site.edges.length;
  const edgeOk = (e, what) => { if (!Number.isInteger(e) || e < 0 || e >= ne) err.push(`${what} names wall ${e}, outside the footprint (walls are 0..${ne - 1})`); };
  const hexOk = (h, what) => { if (!Number.isInteger(h) || h < 0 || h >= nh) err.push(`${what} names hex ${h}, outside the footprint (hexes are 0..${nh - 1})`); };
  if (spec.floors?.length !== spec.walls?.floors) err.push(`floors lists ${spec.floors?.length} storeys but walls.floors is ${spec.walls?.floors}: give one name per storey`);
  edgeOk(spec.door?.edge, "the door");
  const street = site.edges.filter((e) => STREET.has(e.faces)).map((e) => e.i);
  if (street.length && Number.isInteger(spec.door?.edge) && spec.door.edge < ne && !street.includes(spec.door.edge)) {
    err.push(`the door is on wall ${spec.door.edge}, which faces ${site.edges[spec.door.edge].faces}; a door must face a road or plaza when one exists: walls ${street.join(", ")}`);
  }
  (spec.chimneys ?? []).forEach((c, i) => hexOk(c.hex, `chimney ${i}`));
  (spec.towers ?? []).forEach((t, i) => hexOk(t.hex, `tower ${i}`));
  const tHex = (spec.towers ?? []).map((t) => t.hex);
  if (new Set(tHex).size !== tHex.length) err.push("two towers stand on the same hex: put each tower on its own hex");
  if (spec.stairs) edgeOk(spec.stairs.edge, "the stairs");
  if (spec.porch) {
    edgeOk(spec.porch.edge, "the porch");
    if (spec.porch.edge !== spec.door?.edge) err.push(`the porch is on wall ${spec.porch.edge} but the door on wall ${spec.door?.edge}: a porch shelters the door`);
  }
  if (spec.sign) edgeOk(spec.sign.edge, "the sign");
  if (spec.stairs?.kind === "outside" && spec.walls?.floors < 2) err.push("outside stairs need at least 2 floors");
  return err;
}

// ---- compiler -----------------------------------------------------------------------------------------------
const L = (ft, fpv, min = 1) => Math.max(min, Math.round(ft / fpv));

/**
 * @returns {{ voxels: Map<"a:b", Uint8Array>, floors: [{name, height}], top: number, errors: string[] }}
 *   errors: compile-time refusals (too tall for the tile's layers); voxels are still returned for inspection.
 */
export function compileBuilding(spec, site, groundCol) {
  const { v, ftPerVoxel: fpv, maxHeight: H } = site;
  const base = site.base;
  const errors = [];
  const ck = (a, b) => `${a}:${b}`;
  const all = new Map(site.columns.map((c) => [ck(c.a, c.b), c]));
  // position of a column centre in canvas px
  const pos = (c) => ({ x: (c.a + 0.5) * v, y: (c.b + 0.5) * v });
  // nearest outer edge of a column (distance to the hex side segment), restricted to the column's own hex first
  const edgeOf = (c) => {
    const p = pos(c);
    let best = null, bd = Infinity;
    for (const e of site.edges) {
      const dx = p.x - e.mid.x, dy = p.y - e.mid.y;
      const t = dx * e.side.x + dy * e.side.y;
      const nrm = dx * e.nrm.x + dy * e.nrm.y;
      const tc = Math.max(-e.halfSide, Math.min(e.halfSide, t));
      const dist = Math.hypot(t - tc, nrm) + (e.hex === c.hex ? 0 : 0.5 * v);
      if (dist < bd - 1e-9) { bd = dist; best = e; }
    }
    return best;
  };
  const tAlong = (c, e) => { const p = pos(c); return ((p.x - e.mid.x) * e.side.x + (p.y - e.mid.y) * e.side.y) / v; };

  const SL = L(spec.walls.storeyFt, fpv, 2);
  const nFl = spec.walls.floors;
  const wallTop = base + nFl * SL;
  const wallMat = MAT[spec.walls.material];
  const trimMat = spec.walls.trim === "none" ? null : MAT[spec.walls.trim];
  const roofMat = MAT[spec.roof.material];

  // body = footprint columns that are not the inset ring
  let body = new Set(site.columns.filter((c) => !c.inset).map((c) => ck(c.a, c.b)));
  const ring = site.columns.filter((c) => c.inset);
  const vox = new Map(site.columns.map((c) => [ck(c.a, c.b), new Uint8Array(H)]));
  const put = (c, y0, y1, p) => { const x = vox.get(ck(c.a, c.b)); for (let y = Math.max(0, y0); y < Math.min(H, y1); y++) x[y] = p; };
  const clear = (c, y0, y1) => put(c, y0, y1, 0);

  // ground under everything: the ring keeps its own ground (plaza), the body a stone foundation up to base
  for (const c of site.columns) {
    const g = groundCol(c);
    if (c.inset) { put(c, 0, g - 1, P.earth); put(c, g - 1, g, (c.a + c.b) % 2 ? P["plaza.0"] : P["plaza.1"]); }
    else put(c, 0, base, P["building.stone.dark"]);
  }

  // porch: body columns facing the porch wall within its depth become a deck; the wall moves in behind it
  const porchCols = [];
  if (spec.porch) {
    const e = site.edges[spec.porch.edge];
    // 6 ft deep, but never more than a quarter of a hex across: deeper, the door's wall would fall behind the hex centre
    // and no column would face the door's side any more (a 10 ft hex at D-31's scale)
    const depth = Math.min(L(6, fpv, 2), Math.max(2, Math.floor(site.grid.size / v / 4)));
    for (const k of body) {
      const c = all.get(k);
      if (edgeOf(c) !== e) continue;
      // distance from the outer side line, in voxels
      const p = pos(c);
      const out = ((e.mid.x - p.x) * e.nrm.x + (e.mid.y - p.y) * e.nrm.y) / v;
      if (out <= depth + 1.5) porchCols.push(c);
    }
    // keep at least the core: never let the porch eat the whole body
    if (porchCols.length >= body.size * 0.5) porchCols.length = 0;
    for (const c of porchCols) body.delete(ck(c.a, c.b));
  }

  const bodyCols = [...body].map((k) => all.get(k));
  if (!bodyCols.length) { errors.push("the footprint has no room for a building inside its outer ring"); return { voxels: vox, floors: [], top: base, errors }; }
  const inBody = (a, b) => body.has(ck(a, b));
  // distance (voxels) to the nearest column outside the body, centre to centre
  const outsideCols = [];
  for (const c of bodyCols) for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) if (!inBody(c.a + da, c.b + db)) outsideCols.push({ a: c.a + da, b: c.b + db });
  const dEdge = new Map();
  for (const c of bodyCols) {
    let d = Infinity;
    for (const o of outsideCols) d = Math.min(d, Math.hypot(c.a - o.a, c.b - o.b));
    dEdge.set(ck(c.a, c.b), d);
  }
  const boundary = bodyCols.filter((c) => dEdge.get(ck(c.a, c.b)) <= 1.0001);

  // ridge direction: the footprint's long axis, else the establishment's rotation (60° steps)
  const cx = bodyCols.reduce((s, c) => s + c.a, 0) / bodyCols.length, cy = bodyCols.reduce((s, c) => s + c.b, 0) / bodyCols.length;
  let sxx = 0, syy = 0, sxy = 0;
  for (const c of bodyCols) { sxx += (c.a - cx) ** 2; syy += (c.b - cy) ** 2; sxy += (c.a - cx) * (c.b - cy); }
  const tr = sxx + syy, det = sxx * syy - sxy * sxy, disc = Math.sqrt(Math.max(0, tr * tr / 4 - det));
  const l1 = tr / 2 + disc, l2 = tr / 2 - disc;
  let theta = l1 > 1.3 * Math.max(l2, 1e-9) ? 0.5 * Math.atan2(2 * sxy, sxx - syy) : (site.rotation % 6) * Math.PI / 3;
  if (spec.roof.ridge === "across") theta += Math.PI / 2;
  const rx = Math.cos(theta), ry = Math.sin(theta), px = -ry, py = rx;

  const pitch = PITCH[spec.roof.pitch];
  const maxRise = Math.max(2, Math.round(1.6 * SL));
  const rcx = cx, rcy = cy;
  let Rmax = 0;
  for (const c of bodyCols) Rmax = Math.max(Rmax, Math.hypot(c.a - rcx, c.b - rcy));
  const rise = (c) => {
    switch (spec.roof.shape) {
      case "flat": return 0;
      case "hip": return Math.min(maxRise, Math.round(pitch * (dEdge.get(ck(c.a, c.b)) - 0.5)));
      case "conical": return Math.min(maxRise, Math.round(pitch * (Rmax + 0.5 - Math.hypot(c.a - rcx, c.b - rcy))));
      case "gable": {
        // run perpendicular to the ridge until leaving the body, both ways
        const run = (sx, sy) => { let k = 0; while (k < 64 && inBody(Math.floor(c.a + 0.5 + sx * (k + 0.5)), Math.floor(c.b + 0.5 + sy * (k + 0.5)))) k += 0.5; return k; };
        const dp = Math.min(run(px, py), run(-px, -py));
        return Math.min(maxRise, Math.round(pitch * dp));
      }
    }
    return 0;
  };

  // walls and roof
  const roofTop = new Map();
  for (const c of bodyCols) {
    const top = wallTop + rise(c) + (spec.roof.shape === "flat" ? 1 : 1);
    roofTop.set(ck(c.a, c.b), top);
    put(c, base, top - (spec.roof.shape === "flat" ? 1 : 2), wallMat);
    put(c, top - (spec.roof.shape === "flat" ? 1 : 2), top, roofMat);
  }
  if (spec.roof.shape === "flat") for (const c of boundary) { const t = roofTop.get(ck(c.a, c.b)); put(c, t - 1, t + 1, wallMat); roofTop.set(ck(c.a, c.b), t + 1); }

  // trim: a band at every storey line and a base course, on the outer face
  if (trimMat) for (const c of boundary) { put(c, base, base + 1, trimMat); for (let s = 1; s < nFl; s++) put(c, base + s * SL, base + s * SL + 1, trimMat); }

  // door, windows (on boundary columns, by the wall each faces)
  const doorE = site.edges[spec.door.edge];
  const doorW = L(4, fpv, 1), doorH = Math.min(SL - 1, L(7, fpv, 2));
  const doorCols = boundary.filter((c) => edgeOf(c) === doorE).sort((u, w) => tAlong(u, doorE) - tAlong(w, doorE));
  let doorSet = new Set();
  if (doorCols.length) {
    // the door sits on the columns nearest the wall's middle
    const byMid = [...doorCols].sort((u, w) => Math.abs(tAlong(u, doorE)) - Math.abs(tAlong(w, doorE)) || u.a - w.a || u.b - w.b);
    const centreT = tAlong(byMid[0], doorE);
    for (const c of doorCols) if (Math.abs(tAlong(c, doorE) - centreT) < doorW / 2 + 0.01) doorSet.add(ck(c.a, c.b));
    if (!doorSet.size) doorSet.add(ck(byMid[0].a, byMid[0].b));
    for (const k of doorSet) put(all.get(k), base, base + doorH, DARK[spec.door.material] ?? MAT.timber);
  } else errors.push(`the door's wall ${spec.door.edge} has no outer wall left to hold it`);

  if (spec.windows.rhythm !== "none") {
    const period = WINDOW_PERIOD[spec.windows.rhythm];
    const ww = L(2.5, fpv, 1), wh = Math.min(SL - 2, L(3.5, fpv, 1));
    const streetSet = new Set(site.edges.filter((e) => STREET.has(e.faces)).map((e) => e.i));
    const wantWall = (e) => spec.windows.walls === "all" || !streetSet.size ? true : spec.windows.walls === "street" ? streetSet.has(e.i) : !streetSet.has(e.i);
    for (const c of boundary) {
      const e = edgeOf(c);
      if (!wantWall(e)) continue;
      const t = tAlong(c, e) + 0.5 * period;
      if (Math.abs(tAlong(c, e)) > e.halfSide / v - 1.5) continue; // keep corners solid
      if (((Math.round(t) % period) + period) % period >= ww) continue;
      for (let s = 0; s < nFl; s++) {
        if (s === 0 && doorSet.has(ck(c.a, c.b))) continue;
        const y0 = base + s * SL + Math.max(1, Math.round(SL * 0.35));
        if (spec.walls.thickness === "thick") {
          clear(c, y0, y0 + wh); // recessed: the outer column is open, the glass one column in
          for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const k = ck(c.a + da, c.b + db);
            if (body.has(k) && dEdge.get(k) > 1.0001) { put(all.get(k), y0, y0 + wh, MAT.glass); break; }
          }
        } else put(c, y0, y0 + wh, MAT.glass);
      }
    }
  }

  // roof overhang: ring columns next to the body get one roof voxel at the eaves
  if (spec.roof.overhang && spec.roof.shape !== "flat") {
    for (const c of ring) {
      let eave = -1;
      for (const [da, db] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) { const t = roofTop.get(ck(c.a + da, c.b + db)); if (t !== undefined) eave = Math.max(eave, t - 1); }
      if (eave > groundCol(c) + 1) put(c, eave - 1, eave, roofMat);
    }
  }

  // porch: deck one voxel above the base, posts at its outer corners, a lean-to roof at the first storey line
  if (porchCols.length) {
    const e = site.edges[spec.porch.edge];
    const pm = MAT[spec.porch.roofMaterial];
    const ts = porchCols.map((c) => tAlong(c, e));
    const tMin = Math.min(...ts), tMax = Math.max(...ts);
    for (const c of porchCols) {
      put(c, base, base + 1, MAT.timber);
      const t = tAlong(c, e);
      const p = pos(c);
      const out = ((e.mid.x - p.x) * e.nrm.x + (e.mid.y - p.y) * e.nrm.y) / v;
      const outer = porchCols.every((o) => { const q = pos(o); return ((e.mid.x - q.x) * e.nrm.x + (e.mid.y - q.y) * e.nrm.y) / v >= out - 0.75; });
      if (outer && (t - tMin < 1 || tMax - t < 1 || Math.abs(t - (tMin + tMax) / 2) < 0.6)) put(c, base + 1, base + SL, MAT.timber);
      put(c, base + SL - (out < 1.5 ? 0 : 1), base + SL + 1 - (out < 1.5 ? 0 : 1), pm);
    }
  }

  // towers: a round or square shaft on a footprint hex, from the base to its height, with its own roof
  for (const t of spec.towers ?? []) {
    const h = site.hexes[t.hex];
    const tcx = h.c.x / v - 0.5, tcy = h.c.y / v - 0.5;
    const R = Math.max(2, Math.round((site.grid.size / v) * 0.3));
    const top = base + L(t.heightFt, fpv, SL);
    const shaft = bodyCols.filter((c) => t.shape === "round" ? Math.hypot(c.a - tcx, c.b - tcy) <= R + 0.01 : Math.max(Math.abs(c.a - tcx), Math.abs(c.b - tcy)) <= R - 0.5);
    const rimD = (c) => t.shape === "round" ? R - Math.hypot(c.a - tcx, c.b - tcy) : R - 0.5 - Math.max(Math.abs(c.a - tcx), Math.abs(c.b - tcy));
    for (const c of shaft) {
      const k = ck(c.a, c.b);
      let ct = top, mat = MAT[t.roofMaterial];
      if (t.roof === "conical") ct = top + Math.round(1.3 * (rimD(c) + 0.5));
      else if (t.roof === "crenellated" && rimD(c) < 1 && (Math.round(c.a + c.b) % 2 === 0)) ct = top + 1;
      if (ct <= roofTop.get(k)) continue; // a tower lower than the roof there stays inside it
      put(c, base, ct - (t.roof === "conical" ? 2 : 1), MAT[t.material]);
      put(c, ct - (t.roof === "conical" ? 2 : 1), ct, t.roof === "crenellated" ? MAT[t.material] : mat);
      // slit windows on the shaft's rim
      if (rimD(c) < 1 && spec.windows.rhythm !== "none" && (c.a * 7 + c.b * 3) % 5 === 0) for (let y = base + SL + 1; y < top - 2; y += SL) put(c, y, y + 2, MAT.glass);
      roofTop.set(k, ct);
    }
  }

  // chimneys: a stack about 2.5 ft square (at least 2×2 columns) at the highest roof point of its hex, nearest the hex
  // centre; in feet, so it is not a pole at D-31's 0.6 ft voxels
  for (const ch of spec.chimneys ?? []) {
    const h = site.hexes[ch.hex];
    const own = bodyCols.filter((c) => c.hex === ch.hex && dEdge.get(ck(c.a, c.b)) > 1.0001);
    if (!own.length) continue;
    own.sort((u, w) => roofTop.get(ck(w.a, w.b)) - roofTop.get(ck(u.a, u.b))
      || Math.hypot(u.a - h.c.x / v, u.b - h.c.y / v) - Math.hypot(w.a - h.c.x / v, w.b - h.c.y / v) || u.a - w.a || u.b - w.b);
    const c0 = own[0];
    const n = L(2.5, fpv, 2), off = [];
    for (let da = 0; da < n; da++) for (let db = 0; db < n; db++) off.push([da - Math.floor((n - 1) / 2), db - Math.floor((n - 1) / 2)]);
    const stack = off.map(([da, db]) => all.get(ck(c0.a + da, c0.b + db))).filter((c) => c && body.has(ck(c.a, c.b)));
    const top = Math.max(...stack.map((c) => roofTop.get(ck(c.a, c.b)))) + L(ch.heightFt, fpv, 2);
    for (const c of stack) { put(c, base, top, MAT[ch.material]); roofTop.set(ck(c.a, c.b), top); }
  }

  // outside stairs: steps in the ring along the stairs' wall, up to the first storey line
  if (spec.stairs?.kind === "outside") {
    const e = site.edges[spec.stairs.edge];
    const steps = ring.filter((c) => edgeOf(c) === e).sort((u, w) => tAlong(u, e) - tAlong(w, e) || u.a - w.a || u.b - w.b);
    const n = steps.length;
    steps.forEach((c, i) => { const g = groundCol(c); const t = base + Math.round((SL * (i + 1)) / n); if (t > g) put(c, g, t, MAT.timber); });
  }

  // sign: a small plate in the ring beside the door's middle, at about 8 ft
  if (spec.sign) {
    const e = site.edges[spec.sign.edge];
    const cand = ring.filter((c) => edgeOf(c) === e).sort((u, w) => Math.abs(Math.abs(tAlong(u, e)) - (doorW + 1)) - Math.abs(Math.abs(tAlong(w, e)) - (doorW + 1)) || u.a - w.a || u.b - w.b);
    const y = base + Math.min(SL - 1, L(8, fpv, 2));
    for (const c of cand.slice(0, 2)) if (y > groundCol(c) + 1) put(c, y, y + 2, spec.sign.material === "metal" ? MAT.metal : MAT.timber);
  }

  let top = 0;
  for (const x of vox.values()) for (let y = H - 1; y >= 0; y--) if (x[y]) { top = Math.max(top, y + 1); break; }
  const need = Math.max(...[...roofTop.values()]);
  if (need >= H) errors.push(`too tall: the building needs ${need} layers and a tile holds ${H - 1}, about ${Math.ceil((need - H + 1) * fpv)} ft too much; lower floors, storey height, tower or chimney`);
  const floors = spec.floors.map((f, s) => ({ name: f.name, height: Math.round(s * SL * fpv) }));
  return { voxels: vox, floors, top, errors };
}
