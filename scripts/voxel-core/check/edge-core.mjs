// The edge gate's rules (D-22), as a pure function over tile JSON objects: shared by check/edges.mjs (Node, reads the
// files) and the GM's browser (the module's voxel-core copy, phase 5d, D-38). The rules are described in edges.mjs.

import { DIRS, key, opposite } from "../gen/hex.mjs";

const LINEAR = { road: new Set(["road", "plaza"]), river: new Set(["river", "lake"]), wall: new Set(["wall"]) };
const GROUNDISH = new Set(["ground", "road", "plaza"]);
const WATER = new Set(["river", "lake"]);

/** tiles: array of tile JSON objects → { mismatches, edges, violations: [...] } */
export function checkEdges(tiles) {
  const byHex = new Map(tiles.map((t) => [key(t.hex.q, t.hex.r), t]));
  const classOf = new Map(); // palette id → class (per tile palettes are identical; read from the tile anyway)
  const cols = new Map(); // "a:b" → { hex, cls, h, top, est, elev, perElev, size }
  for (const t of tiles) {
    const pal = new Map(t.palette.map((e) => [e.id, e.class]));
    for (const [i, j, runs] of t.columns) {
      if (!runs.length) continue;
      let top = 0, cls = null, h = 0;
      for (const [, y1, p] of runs) {
        top = Math.max(top, y1);
        const c = pal.get(p);
        if (c !== "decor" && y1 >= h) { h = y1; cls = c; }
      }
      // a wall or building column's « ground » is under the feature: R3 compares only ground and water columns
      cols.set(`${t.origin.a + i}:${t.origin.b + j}`, { hex: key(t.hex.q, t.hex.r), cls, h, top, est: t.establishmentId, bh: t.building?.hash ?? null });
    }
    classOf.set(key(t.hex.q, t.hex.r), pal);
  }

  const violations = [];
  const edgeBad = new Map(); // "k1|k2" → count
  const edgeEvidence = new Map(); // "k1|k2" → Set of evidence strings
  const edgeId = (k1, k2) => (k1 < k2 ? `${k1}|${k2}` : `${k2}|${k1}`);
  const flag = (k1, k2, rule, detail) => {
    const id = edgeId(k1, k2);
    edgeBad.set(id, (edgeBad.get(id) ?? 0) + 1);
    if (violations.length < 2000) violations.push({ edge: id, rule, detail });
  };
  const note = (k1, k2, ev) => {
    const id = edgeId(k1, k2);
    if (!edgeEvidence.has(id)) edgeEvidence.set(id, new Set());
    edgeEvidence.get(id).add(ev);
  };

  // allowed height step between two adjacent columns across an edge, from the elevations around it
  const stepAllowed = (A, B) => {
    const tA = byHex.get(A), tB = byHex.get(B);
    const k = tA.voxel.perElevation, n = tA.voxel.perHex;
    let dE = Math.abs(tA.elevation - tB.elevation);
    for (let d = 0; d < 6; d++) {
      const nA = byHex.get(key(tA.hex.q + DIRS[d].q, tA.hex.r + DIRS[d].r));
      if (nA) dE = Math.max(dE, Math.abs(nA.elevation - tA.elevation), Math.abs(nA.elevation - tB.elevation));
    }
    return Math.max(1, Math.ceil((1.2 * k * dE) / n) + (dE ? 1 : 0));
  };
  const stepCache = new Map();

  for (const [ck, c] of cols) {
    const [a, b] = ck.split(":").map(Number);
    for (let da = -1; da <= 1; da++) for (let db = -1; db <= 1; db++) {
      if (!da && !db) continue;
      const o = cols.get(`${a + da}:${b + db}`);
      if (!o || o.hex === c.hex) continue;
      const orth = !da || !db;
      // evidence for R4 (orthogonal pairs only, each pair seen from both sides)
      if (orth) {
        if (LINEAR.road.has(c.cls) && LINEAR.road.has(o.cls) && (c.cls === "road" || o.cls === "road" || (c.cls === "plaza" && o.cls === "plaza"))) note(c.hex, o.hex, "road");
        if (WATER.has(c.cls) && WATER.has(o.cls)) note(c.hex, o.hex, "water");
        if (c.cls === "wall" && o.cls === "wall") note(c.hex, o.hex, "wall");
        if (c.cls === "road" || c.cls === "river" || c.cls === "wall") note(c.hex, o.hex, `linear:${c.cls}`);
        if (c.cls === "building" && o.cls === "building") note(c.hex, o.hex, "building");
      }
      // R2
      if (orth && c.est && c.est === o.est) {
        // same establishment: no seam. A non-building column inside a building is allowed only as its outer inset,
        // i.e. within one column of a column outside the establishment (read from the voxels, both sides alike).
        const nearOutside = (x, y, est) => { for (let u = -1; u <= 1; u++) for (let w = -1; w <= 1; w++) { const n = cols.get(`${x + u}:${y + w}`); if (!n || n.est !== est) return true; } return false; };
        const okSide = (col, x, y) => col.cls === "building" || nearOutside(x, y, col.est);
        if (c.bh !== o.bh) flag(c.hex, o.hex, "R2", `${ck} building versions ${c.bh ?? "plain"}/${o.bh ?? "plain"} inside establishment ${c.est}`);
        else if (!okSide(c, a, b) || !okSide(o, a + da, b + db)) flag(c.hex, o.hex, "R2", `${ck} ${c.cls}/${o.cls} inside establishment ${c.est}, not at its outer wall`);
        else if (!c.bh && c.cls === "building" && o.cls === "building" && c.top !== o.top) flag(c.hex, o.hex, "R2", `${ck} tops ${c.top}/${o.top} inside establishment ${c.est}`);
      }
      // R3
      if (orth && ((GROUNDISH.has(c.cls) && GROUNDISH.has(o.cls)) || (WATER.has(c.cls) && WATER.has(o.cls)))) {
        const sk = edgeId(c.hex, o.hex);
        if (!stepCache.has(sk)) stepCache.set(sk, stepAllowed(c.hex, o.hex));
        const allowed = stepCache.get(sk);
        if (Math.abs(c.h - o.h) > allowed) flag(c.hex, o.hex, "R3", `${ck} heights ${c.h}/${o.h} > ${allowed}`);
      }
    }
    // R1: a linear column touching another hex must touch a compatible column of that hex
    const comp = LINEAR[c.cls];
    if (comp) {
      const touched = new Map(); // other hex → found compatible?
      for (let da = -1; da <= 1; da++) for (let db = -1; db <= 1; db++) {
        const o = cols.get(`${a + da}:${b + db}`);
        if (!o || o.hex === c.hex) continue;
        touched.set(o.hex, (touched.get(o.hex) ?? false) || comp.has(o.cls));
      }
      for (const [oh, ok] of touched) if (!ok) {
        // touching only diagonally at a 3-hex corner is not an edge crossing: require an orthogonal contact
        const orthTouch = [[1, 0], [-1, 0], [0, 1], [0, -1]].some(([da, db]) => cols.get(`${a + da}:${b + db}`)?.hex === oh);
        if (orthTouch) flag(c.hex, oh, "R1", `${ck} ${c.cls} dead-ends against ${cols.get(`${a}:${b}`) && oh}`);
      }
    }
  }

  // R4: declared edges
  let edges = 0;
  for (const [k, t] of byHex) {
    for (let d = 0; d < 6; d++) {
      const nk = key(t.hex.q + DIRS[d].q, t.hex.r + DIRS[d].r);
      const n = byHex.get(nk);
      if (!n || k > nk) continue;
      edges++;
      const ea = t.edges[d], eb = n.edges[opposite(d)];
      if (ea.type !== eb.type || ea.height !== eb.height) { flag(k, nk, "R4", `declared ${ea.type}/${eb.type} heights ${ea.height}/${eb.height}`); continue; }
      const ev = edgeEvidence.get(edgeId(k, nk)) ?? new Set();
      const linear = ev.has("linear:road") || ev.has("linear:river") || ev.has("linear:wall");
      const need = { road: "road", water: "water", wall: "wall" }[ea.type];
      if (need && !ev.has(need)) flag(k, nk, "R4", `${ea.type} edge without a ${need} pair`);
      if (ea.type === "ground" && linear) flag(k, nk, "R4", `ground edge crossed by ${[...ev].filter((e) => e.startsWith("linear")).join(",")}`);
      if (ea.type === "building" && !ev.has("building")) flag(k, nk, "R4", "building edge without a building pair");
    }
  }
  // badEdges: every mismatched edge id ("k1|k2"), uncapped (violations stops at 2000), for the tile viewer's overlay
  return { mismatches: edgeBad.size, edges, violations, badEdges: [...edgeBad.keys()] };
}

