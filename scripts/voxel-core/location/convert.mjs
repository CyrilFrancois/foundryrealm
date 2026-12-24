// Phase 5e (D-43): a location file (`foundryrealm.location` v1, a sparse map any chat model can write) ↔ a realm (the
// scene flag foundryrealm.realm). Pure, no Node and no Foundry API: the CLI, the verifier, the tests and the GM's
// browser all run this file (the module holds a byte copy, ship/bundle-core.mjs).
//
// Cells are written [column, row], both from 1, row 1 at the north, column 1 at the west. Rows are hex rows; odd rows
// (1, 3, 5…) sit half a hex further east (Foundry HEXODDR), so a step along a row or down a column always touches.
//
// layOut() is the one place that decides what stands on each cell; it also returns every problem it met, as
// { stage: ids | cells | paths | links, path, what, fix }, which the verifier prints and locationToRealm() refuses on.

import { DIRS, key } from "../gen/hex.mjs";
import { groupsOf } from "../gen/styles.mjs";
import { REALM_VERSION, SCALES, libraryScale, hexagonCells, rectCells, gmTileId, SHAPE_OFFSETS, gmTileRecord } from "../gen/realm-grid.mjs";

export const LOCATION_FORMAT = "foundryrealm.location";
export const LOCATION_VERSION = 1;
export const DEFAULT_HEX = 200;

/* ------------------------------------------------ the grid ------------------------------------------------ */

const colOf = (q, r) => q + ((r - (r & 1)) >> 1);
/** A grid's cells both ways: at Map "c,r" → "q,r"; name Map "q,r" → "c,r"; rows [{ row, from, to }]. */
export function gridOf(grid) {
  const cells = grid.type === "hexagon" ? hexagonCells(...grid.sides) : rectCells(grid.columns, grid.rows);
  const min = Math.min(...cells.map((c) => colOf(c.q, c.r)));
  const at = new Map(), name = new Map(), rows = new Map();
  for (const { q, r } of cells) {
    const c = colOf(q, r) - min + 1;
    at.set(`${c},${r}`, key(q, r)); name.set(key(q, r), `${c},${r}`);
    const w = rows.get(r) ?? { row: r, from: c, to: c };
    w.from = Math.min(w.from, c); w.to = Math.max(w.to, c); rows.set(r, w);
  }
  return { at, name, rows: [...rows.values()] };
}
const show = (cr) => `[${cr}]`;
const step = (k, d) => { const [q, r] = k.split(",").map(Number); return key(q + d.q, r + d.r); };
const touch = (a, b) => DIRS.some((d) => step(a, d) === b);

/** The shortest way from a to b inside the grid, ends left out ([] when they touch), around `avoid` when it can. */
function between(g, a, b, avoid = new Set()) {
  const from = new Map([[a, null]]), todo = [a];
  for (const k of todo) {
    if (k === b) break;
    for (const d of DIRS) { const n = step(k, d); if (g.name.has(n) && !from.has(n) && (n === b || !avoid.has(n))) { from.set(n, k); todo.push(n); } }
  }
  if (!from.has(b)) return between(g, a, b);
  const out = [];
  for (let k = from.get(b); k && k !== a; k = from.get(k)) out.unshift(k);
  return out;
}
/** The free anchor nearest to k where every offset fits (inside the cells of `within`, when given), or null. */
function nearestFree(g, k, offsets, used, within = null) {
  const seen = new Set([k]), todo = [k];
  for (const x of todo) {
    if (offsets.every(([dq, dr]) => { const n = step(x, { q: dq, r: dr }); return g.name.has(n) && !used.has(n) && (!within || within.has(n)); })) return x;
    for (const d of DIRS) { const n = step(x, d); if (g.name.has(n) && !seen.has(n)) { seen.add(n); todo.push(n); } }
  }
  return null;
}
/** The sides of the walls and fences (D-45.1): a flood fill that never enters a cell of `walls` (Map "q,r" → the wall's name)
 *  cuts the grid into regions; one that does not reach the grid's border is closed, an enclosure.
 *  Returns home(cells of an entry) → { cells: Set, closed, name } or null: the enclosure it stands in, else the one whose
 *  ring it stands on (the inner one between two), else the open side it is on (null on a wall that closes nothing). */
function sidesOf(g, walls) {
  const region = new Map();
  for (const k of g.name.keys()) {
    if (walls.has(k) || region.has(k)) continue;
    const r = { cells: new Set([k]), closed: true, name: null };
    for (const x of r.cells) {
      region.set(x, r);
      for (const d of DIRS) { const n = step(x, d); if (!g.name.has(n)) r.closed = false; else if (walls.has(n)) r.name ??= walls.get(n); else r.cells.add(n); }
    }
  }
  // how many walls lie between a region and the border: an inner yard is deeper than the bailey around it
  for (let depth = 0, now = [...new Set(region.values())].filter((r) => !r.closed), seen = new Set(); now.length; depth++) {
    for (const r of now) r.depth = depth;
    const todo = now.flatMap((r) => [...r.cells]), next = new Set();
    for (const x of todo) for (const d of DIRS) {
      const n = step(x, d), r = region.get(n);
      if (walls.has(n) && g.name.has(n)) { if (!seen.has(n)) { seen.add(n); todo.push(n); } } else if (r && r.depth === undefined) next.add(r);
    }
    now = [...next];
  }
  return (fp) => {
    const inside = fp.map((k) => region.get(k)).find((r) => r?.closed);
    if (inside) return inside;
    const ring = fp.filter((k) => walls.has(k)), around = (ks) => ks.flatMap((k) => DIRS.map((d) => step(k, d)));
    const beside = (ks) => [...new Set(around(ks).map((k) => region.get(k)))].filter((r) => r?.closed);
    let on = beside(ring);
    if (!on.length) on = beside(around(ring).filter((k) => walls.has(k))); // a ring's corner touches the inside through the next cell
    on = on.filter((r) => !on.some((o) => o.depth > r.depth));
    return on.length ? { cells: new Set(on.flatMap((r) => [...r.cells])), closed: true, name: on[0].name } : region.get(fp[0]) ?? null;
  };
}
/** The cell of the grid nearest to a [column, row] outside it. */
function clampCell(g, [c, r]) {
  const w = g.rows.reduce((a, b) => (Math.abs(b.row - r) < Math.abs(a.row - r) ? b : a));
  return `${Math.max(w.from, Math.min(w.to, c))},${w.row}`;
}
function outside(g, [c, r]) {
  const w = g.rows.find((x) => x.row === r);
  return w ? `row ${r} has columns ${w.from} to ${w.to}` : `the grid has rows ${g.rows[0].row} to ${g.rows.at(-1).row}`;
}

/* ------------------------------------------------ tile ids ------------------------------------------------ */

function distance(a, b) {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    row = next;
  }
  return row[b.length];
}
/** Up to n ids close to a wrong one: those sharing a word first, then the nearest spellings. */
export function closeIds(id, ids, n = 4) {
  const words = new Set(String(id).toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2));
  return ids.map((x) => ({ x, d: distance(String(id).toLowerCase(), x) - 10 * x.split("-").filter((w) => words.has(w)).length }))
    .sort((a, b) => a.d - b.d || (a.x < b.x ? -1 : 1)).slice(0, n).map((e) => e.x);
}

/** The library's tiles of one family (category) nearest to an id it does not know: a wrong tree is answered with trees.
 *  { ids, category, sure }: sure when the id shares a word with one of them, is a slip of the pen, or when a tile's name or
 *  description uses its word (« blacksmith », the smithy); otherwise nothing is guessed: ids is empty. */
export function familyOf(id, entries, n = 4) {
  const by = new Map(entries.map((e) => [e.id, e])), words = String(id).toLowerCase().split(/[^a-z]+/).filter((w) => w.length > 2);
  const same = (x, w) => x.split("-").some((y) => y === w || y === w?.replace(/s$/, "")); // « rocks » is a rock
  const last = words.at(-1), all = [...by.keys()];
  const said = (e) => `${e.name} ${e.description ?? ""}`.toLowerCase().split(/[^a-z]+/);
  // the last word says what it is (a stone cottage is a cottage, an apple tree a tree)
  const tries = [() => all.filter((x) => same(x, last)), () => all.filter((x) => distance(String(id).toLowerCase(), x) <= Math.max(1, Math.floor(x.length / 4))),
    () => all.filter((x) => words.some((w) => same(x, w))), () => (last?.length > 3 ? all.filter((x) => said(by.get(x)).some((w) => w === last || (last.length > 5 && w.length > 4 && last.endsWith(w)) || (w.length > 5 && last.endsWith(w.replace(/y$/, ""))))) : [])];
  let head = [];
  for (const t of tries) if ((head = t()).length) break;
  if (!head.length) return { ids: [], category: null, sure: false };
  const top = closeIds(id, head, head.length), votes = new Map();
  for (const x of top) votes.set(by.get(x).category, (votes.get(by.get(x).category) ?? 0) + 1);
  const category = [...votes].sort((a, b) => b[1] - a[1])[0][0];
  const first = top.filter((x) => by.get(x).category === category);
  return { ids: [...first, ...closeIds(id, all.filter((x) => by.get(x).category === category && !first.includes(x)), n)].slice(0, n), category, sure: true };
}
/** Things that can cover an area cell by cell (a forest, a field of rubble); a house or a cart cannot. */
export const isScatter = (entry) => entry?.kind === "fixed" && ["trees", "obstacles", "underground"].includes(entry.category) && entry.offsets.length === 1;
/** Things that make an area (ground, water, trees, obstacles): what counts is the area, not each cell. */
export const isSoft = (entry) => entry.kind === "terrain" || ["trees", "obstacles", "relief"].includes(entry.category);
/** The ground under a thing written as « fill ». */
const groundFor = (e) => (e.scale === "realm" ? "realm-plains" : e.category === "underground" ? "cave-floor" : { "deep-mud": "mud", "ice-sheet": "snow", quicksand: "sand" }[e.id] ?? "grass");
/** What a file's « fill » means: { ground: a terrain entry } or { thing: an entry that cannot be a fill } or {} (unknown). */
export function fillOf(id, lib, scale) {
  const e = lib.get(id);
  if (e?.scale === scale) return e.kind === "terrain" ? { ground: e } : { thing: e };
  const all = [...lib.values()].filter((t) => t.scale === scale), near = lib.get(closeIds(id, all.map((t) => t.id), 1)[0]);
  // « forest » is no tile, but it plainly means one of the forests
  return near?.kind === "fixed" && near.id.split("-").some((w) => String(id).toLowerCase().split(/[^a-z]+/).includes(w)) ? { thing: near } : {};
}

/** The linear groups (road, water, wall, lava) a tile draws as a band toward its neighbours; [] = not a path tile. */
export const pathGroups = (entry) => (entry?.kind === "terrain" ? Object.entries(groupsOf(entry.terrain)).filter(([, m]) => m === "linear").map(([g]) => g) : []);
/** May this tile run along a path? One linear group (a bridge, a gate has two: it is what a crossing becomes). */
export const isPathTile = (entry) => pathGroups(entry).length === 1 && Object.keys(groupsOf(entry.terrain)).length === 1;

/** The tile of a cell two paths share: a bridge (road over water), a gate (road through a wall), or null. */
function crossing(a, b, lib) {
  const ga = pathGroups(a)[0], gb = pathGroups(b)[0];
  if (ga === gb) return a.id;
  const road = ga === "road" ? a : gb === "road" ? b : null, other = road === a ? gb : ga;
  if (!road) return null;
  const want = other === "water" ? (road.scale === "realm" ? "realm-bridge" : road.terrain === "cobble" ? "stone-bridge" : "wooden-bridge") : other === "wall" ? "wall-gate" : null;
  return want && lib.has(want) ? want : null;
}

/* ------------------------------------------------ what stands where ------------------------------------------------ */

/**
 * A location file (already valid against its schema) laid on its grid.
 * Returns { grid, cells: Map "q,r" → { tile | part, rot, attrs }, tiles: GM tile records, files, issues }.
 *   opts.taken: ids the world's library already uses; opts.paths(id): where its files will be ({ building, top });
 *   opts.keep: Map "q,r" → tile id of the lost paths a correction has to put back (meaning.mjs): nothing may stand there;
 *   opts.scenes: Map scene name → scene id, for « enter » links (a name with no scene yet is kept as attrs.enterName).
 */
export function layOut(doc, lib, { taken = lib, paths = (id) => ({ building: `gm-tiles/${id}/building.json`, top: null }), scenes = new Map(), keep = new Map() } = {}) {
  const g = gridOf(doc.grid);
  const issues = [];
  const bad = (stage, path, what, fix) => issues.push({ stage, path, what, fix });
  const scale = libraryScale(doc.scale);
  const ids = [...lib.values()].filter((t) => t.scale === scale);
  const idsOf = (f) => ids.filter(f).map((t) => t.id);
  const entryOf = (id, path, f = () => true) => {
    const e = lib.get(id);
    if (e && e.scale === scale) return e;
    const close = familyOf(id, ids.filter(f)).ids.join(", ");
    bad("ids", path, e ? `« ${id} » is a ${e.scale} tile, this map's scale is ${doc.scale}` : `« ${id} » is not a tile of the library`, `use the id of the kit's list that is the same thing or the nearest to it in meaning${close ? `, for example ${close}` : ", and say what it really is in « description »"}`);
    return null;
  };

  const { thing } = fillOf(doc.fill, lib, scale); // a forest as the ground: answered last, once the free cells are known
  if (!thing) entryOf(doc.fill, "/fill", (t) => t.kind === "terrain");

  // a path turns through a corner cell whose two neighbours in the path already touch: drawn, the three make a triangle
  // of road or a pond in a river. Such a cell is left out, unless another path or an entry of « cells » uses it.
  const uses = new Map();
  const use = (cr, who) => { const s = uses.get(cr) ?? new Set(); s.add(who); uses.set(cr, s); };
  (doc.paths ?? []).forEach((p, i) => p.cells.forEach((cr) => use(cr.join(","), i)));
  (doc.cells ?? []).forEach((c) => use(c.at.join(","), "cells"));
  const corner = (cells, j, last) => {
    const [a, b] = [last, g.at.get(cells[j + 1]?.join(","))];
    return !!a && !!b && a !== b && uses.get(cells[j].join(",")).size === 1 && cells.filter((x) => x.join() === cells[j].join()).length === 1 && touch(a, b);
  };

  // paths first: each cell keeps the tile its paths make of it, and which groups run through it
  const road = new Map(); // "q,r" → { entry, groups: Set, from: path }
  const added = new Set(); // cells the path fixes below ask for: no other fix may offer them
  const stands = new Set(); // the cells the entries of « cells » stand on, as written
  for (const c of doc.cells ?? []) { const k = g.at.get(c.at.join(",")); if (k) for (const [dq, dr] of lib.get(c.tile)?.offsets ?? [[0, 0]]) stands.add(step(k, { q: dq, r: dr })); }
  const planned = new Map([...keep].map(([k, id]) => [k, { id, why: "of the first answer runs" }])); // where a path will run once the fixes are followed
  // the walls as they will stand once the path fixes are followed (D-45.1); a wrong id that means a wall is one already
  const walls = new Map(), wallOf = (id) => { const e = lib.get(id) ?? lib.get(familyOf(id, ids).ids[0]); return pathGroups(e).includes("wall") ? e : null; };
  const kept = new Map(); // path index → how many of its cells it can keep where another path bars its way
  (doc.paths ?? []).forEach((p, i) => {
    const barred = []; // the cells it cannot share: { j, by }
    const at = `/paths/${i}`;
    const e = entryOf(p.tile, `${at}/tile`, isPathTile);
    const line = e && isPathTile(e);
    if (e && !line) bad("paths", `${at}/tile`, `« ${e.id} » does not run along a path`, `take it out of « paths » and list it in « cells »: one entry {"at": [column, row], "tile": "${e.id}"} for each of its cells where nothing else stands: ${p.cells.filter((c) => g.at.has(c.join(",")) && !stands.has(g.at.get(c.join(",")))).map(show).join(", ") || "none is left"}`);
    let prev = null, drawn = null; // the cell before, and the last one drawn
    p.cells.forEach((cr, j) => {
      const k = g.at.get(cr.join(","));
      if (!k) { bad("cells", `${at}/cells/${j}`, `${show(cr)} is outside the grid: ${outside(g, cr)}`, `end the path inside the grid, for example at ${show(clampCell(g, cr))}`); added.add(g.at.get(clampCell(g, cr))); prev = drawn = null; return; }
      if (prev === k) bad("paths", `${at}/cells/${j}`, `${show(cr)} is written twice in a row`, "write it once");
      else if (prev && !touch(prev, k)) {
        let gap = between(g, prev, k, stands);
        // a wall that went far around a building would leave the building on the other side: then the building moves
        if (wallOf(p.tile)) { const straight = between(g, prev, k); if (gap.length > straight.length + 2) gap = straight; gap.forEach((x) => walls.set(x, wallOf(p.tile).name)); }
        const way = gap.map((x) => show(g.name.get(x)));
        gap.forEach((x) => { added.add(x); if (line) planned.set(x, { id: e.id, why: `of ${at} has to run` }); });
        bad("paths", `${at}/cells/${j}`, `${show(g.name.get(prev))} and ${show(cr)} do not touch`, `add ${way.join(", ")} between them`);
      }
      const drop = corner(p.cells, j, drawn);
      prev = k;
      if (!line || drop) return;
      drawn = k;
      const had = road.get(k);
      if (!had) { road.set(k, { entry: e, base: e, groups: new Set(pathGroups(e)), from: at }); return; }
      if (had.groups.has(pathGroups(e)[0])) return; // two roads meet, a wall closes on itself: they join
      const id = had.groups.size === 1 ? crossing(had.base, e, lib) : null;
      if (!id) { barred.push({ j, by: had }); return; }
      had.entry = lib.get(id); had.groups.add(pathGroups(e)[0]);
    });
    if (!barred.length) return;
    // it opens there and goes on behind (a wall where a river passes): the pieces are written out, nothing else is lost
    const stops = new Set(barred.map((b) => b.j)), pieces = [[]];
    p.cells.forEach((c, j) => { if (stops.has(j)) pieces.push([]); else pieces.at(-1).push(c); });
    const parts = pieces.filter((x) => x.length);
    kept.set(i, p.cells.length - barred.length);
    const { j, by } = barred[0], where = [...stops].map((x) => show(p.cells[x])).join(", ");
    bad("paths", `${at}/cells/${j}`, `a ${by.base.name} (${by.from}) and a ${e.name} cross on ${where}, and no tile joins them`,
      parts.length ? `leave ${where} out of ${at}: write it as ${parts.length === 1 ? "this path" : `these ${parts.length} paths`} instead: ${parts.map((cells) => JSON.stringify({ tile: p.tile, cells })).join(", ")}` : `draw ${at} beside ${by.from}, on cells of its own`);
  });

  // what the walls enclose stays inside (D-45.1)
  const ends = [];
  for (const [k, id] of keep) if (wallOf(id)) walls.set(k, wallOf(id).name);
  for (const p of doc.paths ?? []) {
    const e = wallOf(p.tile);
    if (!e) continue;
    const ks = p.cells.map((c) => g.at.get(c.join(",")) ?? g.at.get(clampCell(g, c)));
    ks.forEach((k) => walls.set(k, e.name));
    if (ks[0] === ks.at(-1) || touch(ks[0], ks.at(-1))) continue;
    ends.push(ks[0], ks.at(-1));
    const gate = ks.length > 2 ? between(g, ks[0], ks.at(-1)) : []; // its own gate, up to two cells wide
    if (gate.length === 2) gate.forEach((x) => walls.has(x) || walls.set(x, e.name));
  }
  for (const c of doc.cells ?? []) { const k = g.at.get(c.at.join(",")); if (k && c.tile && wallOf(c.tile)) walls.set(k, walls.get(k) ?? wallOf(c.tile).name); }
  // an opening of one cell between two ends of walls is a gate too, not a way out
  for (const a of ends) for (const b of ends) if (a !== b && !touch(a, b)) for (const d of DIRS) { const n = step(a, d); if (g.name.has(n) && !walls.has(n) && touch(n, b)) walls.set(n, walls.get(a)); }
  const home = sidesOf(g, walls);

  // then the cells that differ
  const used = new Map(); // "q,r" → the path (in the file) of what covers it
  // no suggestion lands on any cell a path lists (a left-out corner comes back when something stands on it)
  const busy = new Set((doc.paths ?? []).flatMap((p) => p.cells.map((cr) => g.at.get(cr.join(",")))).filter(Boolean).concat(...added, ...keep.keys()));
  const out = new Map(), tiles = [], files = [];
  const names = new Map(); // a cell's name → [anchor keys]
  const seenIds = new Set(taken.keys());
  const wish = [], held = new Set(); // held: the cells of entries that cannot be judged yet
  const hold = (cr) => { const k = g.at.get(cr.join(",")); if (k) held.add(k); };
  // an id that is no tile still stands on its cell: the fixes of the others must not use it, and its own place is judged
  const standIn = (id) => { const f = familyOf(id, ids); return { id, name: id, kind: "fixed", offsets: [[0, 0]], category: f.sure ? f.category : null, unknown: true }; };
  (doc.cells ?? []).forEach((c, i) => {
    const at = `/cells/${i}`;
    let e;
    if (c.building) {
      const { hexes, shape = 0 } = c.building.footprint ?? {};
      const offsets = Number.isInteger(hexes) && Number.isInteger(shape) ? SHAPE_OFFSETS[hexes]?.[shape] : null;
      if (!offsets) { hold(c.at); return; } // the building verifier says why
      const id = gmTileId(c.building.name, seenIds); seenIds.add(id);
      e = gmTileRecord(c.building, { id, paths: paths(id) });
      if (scale !== "local") bad("ids", `${at}/building`, "a building file is a village building, this map is a realm map", "use the realm tile nearest to it instead, with the same « name » and « description »");
      tiles.push(e); files.push({ tileId: id, doc: c.building, path: e.building });
    } else e = entryOf(c.tile, `${at}/tile`) ?? standIn(c.tile);
    if (e && e.kind === "terrain" && c.rotation) bad("cells", `${at}/rotation`, `« ${e.id} » takes its direction from its neighbours`, "remove « rotation »");
    const k = g.at.get(c.at.join(","));
    if (c.name) names.set(norm(c.name), [...(names.get(norm(c.name)) ?? []), { k, at }]);
    const inside = k ?? g.at.get(clampCell(g, c.at));
    wish.push({ c, e, k: inside, at, i, out: !k });
  });
  const cover = (w) => w.e.offsets.map(([dq, dr]) => step(w.k, { q: dq, r: dr }));
  const offered = new Set(); // the cells earlier fixes of this list already suggest: every fix can be followed at once
  const others = (w) => new Set([...used.keys(), ...held, ...busy, ...offered, ...wish.filter((x) => x !== w).flatMap(cover)]);
  // on a full map an area (trees, fields) may give up to half of its cells: which ones is computed, never left to the model
  const cellsOf = new Map(), given = new Map();
  for (const x of wish) if (isSoft(x.e)) cellsOf.set(x.e.id, (cellsOf.get(x.e.id) ?? new Set()).add(x.k));
  const canGive = (x, more = 1) => isSoft(x.e) && x.e.offsets.length === 1 && !x.c.name && (given.get(x.e.id) ?? 0) + more <= Math.floor(cellsOf.get(x.e.id).size / 2);
  const give = (x) => given.set(x.e.id, (given.get(x.e.id) ?? 0) + 1);
  let noRoom = 0; // entries of a full map: as many others may be left out
  const noPlace = new Set(); // indexes of the entries that fit nowhere on this grid and its paths
  /** Where an entry can go, nearest first: a free place, else one on cells that areas can give. Reserved once given.
   *  What stands in an enclosure or on its ring only gets a place in that enclosure (null when it has none; `loose`: then
   *  anywhere, for a cell of a wood or a field); the rest stays on its side of a wall when that side has a free place. */
  const place = (k, e, w = null, { loose = false, side = w?.out ? null : home(e.offsets.map(([dq, dr]) => step(k, { q: dq, r: dr }))) } = {}) => {
    const at = (x) => e.offsets.map(([dq, dr]) => step(x, { q: dq, r: dr }));
    const only = side?.closed && !loose ? side.cells : null, taken = others(w);
    const n = (side && nearestFree(g, k, e.offsets, taken, side.cells)) ?? (only ? null : nearestFree(g, k, e.offsets, taken));
    if (n) { at(n).forEach((x) => offered.add(x)); return { at: n, instead: [] }; }
    const on = new Map(); // cell → the entries on it
    for (const x of wish) if (x !== w) for (const y of cover(x)) on.set(y, [...(on.get(y) ?? []), x]);
    const giver = (x) => { const s = on.get(x) ?? []; return s.length === 1 && !s[0].out && s[0].e.id !== e.id && canGive(s[0]) ? s[0] : null; };
    const stuck = new Set([...g.name.keys()].filter((x) => used.has(x) && !giver(x) || held.has(x) || busy.has(x) || offered.has(x) || (on.has(x) && !giver(x))));
    for (let near; (near = nearestFree(g, k, e.offsets, stuck, only)); stuck.add(near)) {
      const out = at(near).map((x) => [x, giver(x)]).filter(([, x]) => x);
      if (!out.every(([, x]) => canGive(x, out.filter(([, y]) => y.e.id === x.e.id).length))) continue;
      out.forEach(([, x]) => give(x)); at(near).forEach((x) => offered.add(x));
      return { at: near, instead: out.map(([x, y]) => `« ${y.e.id} » at ${show(g.name.get(x))}`) };
    }
    return null;
  };
  for (const w of wish) {
    const { c, e, k, at } = w;
    const fp = cover(w);
    const size = fp.length > 1 ? ` (it covers ${fp.length} cells, from [column, row] to the east)` : "";
    const move = () => {
      const p = place(k, e, w);
      if (!p && !nearestFree(g, k, e.offsets, busy)) { noPlace.add(w.i); return `leave it out: this grid has no ${e.offsets.length} cells side by side without a path for it`; }
      if (!p && canGive(w)) { give(w); return `leave this one out: the map is full, and the other « ${e.id} » cells stay`; }
      const side = w.out ? null : home(fp);
      if (!p && side?.closed) { noRoom++; return noRoomInside(e, side); }
      if (!p) { noRoom++; return "keep it: the map is full, so leave out one entry that has no name and that the description does not ask for, and put this one there"; }
      const to = show(g.name.get(p.at));
      return p.instead.length ? `move it to ${to}, and remove only what it now covers: ${p.instead.join(", ")}` : `move it to ${to}, which is free`;
    };
    if (w.out) { bad("cells", `${at}/at`, `${show(c.at)} is outside the grid: ${outside(g, c.at)}`, move()); continue; }
    const out1 = fp.find((x) => !g.name.has(x));
    if (out1) { bad("cells", `${at}/at`, `« ${e.id} » at ${show(c.at)} does not fit in the grid${size}`, move()); continue; }
    const taken1 = fp.find((x) => used.has(x));
    if (taken1) { bad("cells", `${at}/at`, `« ${e.id} » at ${show(c.at)}${size} needs ${show(g.name.get(taken1))}, already covered by ${used.get(taken1)}`, move()); continue; }
    const lost = fp.find((x) => planned.has(x) && !road.has(x) && !mayStandOnPath(e, { groups: new Set(pathGroups(lib.get(planned.get(x).id))) }));
    if (lost) { bad("cells", `${at}/at`, `« ${e.id} » at ${show(c.at)}${size} stands on ${show(g.name.get(lost))}, where the ${lib.get(planned.get(lost).id).name} ${planned.get(lost).why}`, move()); continue; }
    const cut = fp.find((x) => road.has(x) && !mayStandOnPath(e, road.get(x)));
    if (cut) { const p = road.get(cut); bad("cells", `${at}/at`, `« ${e.id} » at ${show(c.at)}${size} stands on ${show(g.name.get(cut))}, where the ${p.base.name} of ${p.from} runs`,
      p.groups.size > 1 ? `${move()} (the program puts a ${p.entry.name} on ${show(g.name.get(cut))} by itself)` : move()); continue; }
    fp.forEach((x) => used.set(x, at));
    if (e.unknown) continue;
    const attrs = { ...(c.attributes ?? {}) };
    if (c.name) attrs.name = c.name;
    if (c.description) attrs.description = c.description;
    out.set(k, { tile: e.id, rot: c.rotation ?? 0, attrs });
    for (const x of fp.slice(1)) out.set(x, { part: k });
  }

  // a thing written as the ground: bare ground under it, and the same thing on every cell it covered
  let spread = 0; // how many cells the thing written as the ground can keep
  let settle = () => {}; // call it again after more places were given: the thing gets the cells that are still free
  if (thing) {
    const issue = { stage: "ids", path: "/fill", what: `« ${doc.fill} » ${lib.has(doc.fill) ? "stands on the ground, it is not a ground" : "is not a ground tile of the library"}`, fix: "" };
    issues.unshift(issue);
    settle = () => {
    const ground = groundFor(thing), free = [...g.name].filter(([k]) => !busy.has(k) && !offered.has(k) && !held.has(k) && !wish.some((w) => cover(w).includes(k)));
    spread = free.length;
    issue.fix = isScatter(thing) && !free.length ? `write "fill": "${ground}"; the ${thing.name} keeps the cells it has in « cells »` : isScatter(thing) ? `write "fill": "${ground}", and keep the ${thing.name}: add one entry {"at": [column, row], "tile": "${thing.id}"} to « cells » for each of these ${free.length} cells: ${free.map(([, cr]) => show(cr)).join(", ")}`
      : `write "fill": "${ground}", and list « ${thing.id} » in « cells », one entry for each one the description asks for`;
    };
    settle();
  }

  // links, by the name of a cell of this file
  (doc.links ?? []).forEach((l, i) => {
    const at = `/links/${i}/cell`;
    const hit = names.get(norm(l.cell)) ?? [];
    if (hit.length !== 1) {
      const all = [...names.values()].flat().map((h) => doc.cells[Number(h.at.split("/")[2])].name);
      return bad("links", at, hit.length ? `« ${l.cell} » names ${hit.length} cells` : `« ${l.cell} » is not the name of a cell of this file`,
        hit.length ? `give each of ${hit.map((h) => h.at).join(", ")} its own name` : all.length ? `use one of the names in « cells »: ${all.slice(0, 8).map((n) => `« ${n} »`).join(", ")}` : "give the cell a « name » and use it here");
    }
    const cell = out.get(hit[0].k);
    if (!cell?.attrs) return; // the cell itself was refused above
    const slot = l.type === "shop" ? "shop" : "enter";
    if (cell.attrs[slot] || cell.attrs.enterName && slot === "enter") return bad("links", at, `« ${l.cell} » already has a « ${l.type} » link`, "keep one link of each type per cell");
    if (l.type === "shop") cell.attrs.shop = { name: l.to, ...(l.description ? { description: l.description } : {}) };
    else if (scenes.has(l.to)) cell.attrs.enter = { scene: scenes.get(l.to) };
    else cell.attrs.enterName = l.to;
  });

  const cells = new Map();
  for (const k of g.name.keys()) cells.set(k, out.get(k) ?? { tile: road.get(k)?.entry.id ?? doc.fill, rot: 0, attrs: {} });
  return { grid: g, cells, tiles, files, issues, noRoom, noPlace, kept, spread, settle, place, home, coverOf: (c) => { const k = g.at.get(c.at.join(",")); return k ? (lib.get(c.tile)?.offsets ?? SHAPE_OFFSETS[c.building?.footprint?.hexes]?.[c.building.footprint.shape ?? 0] ?? [[0, 0]]).map(([dq, dr]) => step(k, { q: dq, r: dr })) : null; }, isRoom: () => { const o = others(null); return [...g.name.keys()].some((k) => !o.has(k)); }, isFree: (k) => !others(null).has(k) };
}
const norm = (s) => String(s).trim().toLowerCase();
/** The fix of an entry whose enclosure is full (D-45.1): said plainly, never a cell outside. */
export function noRoomInside(e, side) {
  const n = e.offsets.length;
  return `no ${n > 1 ? `${n} free cells side by side` : "free cell"} inside the ${side.name}: enlarge the ${side.name} so that it closes around ${n > 1 ? `${n} more cells` : "one more cell"} for it, or remove from inside it something that has no name and that the description does not ask for; keep it inside`;
}
/** What may replace a path's own tile: a ground tile of the same groups (a bridge, a plaza), or a defence in a wall (never
 *  where a road goes through it: a blocked cell there would close the place). */
function mayStandOnPath(e, p) {
  if (e.kind === "terrain") return [...p.groups].every((x) => groupsOf(e.terrain)[x]);
  if (e.unknown && ["roads", "water", "walls"].includes(e.category)) return true; // judged once its id is right
  return e.category === "defence" && p.groups.size === 1 && p.groups.has("wall");
}

/* ------------------------------------------------ both ways ------------------------------------------------ */

/** A location file → { name, realm, tiles, files }; throws the problems when it has any. */
export function locationToRealm(doc, lib, opts = {}) {
  if (doc?.format !== LOCATION_FORMAT) throw new Error(`not a location file (format « ${doc?.format} »)`);
  const l = layOut(doc, lib, opts);
  if (l.issues.length) throw new Error(l.issues.map((e) => `${e.path}: ${e.what}`).join("; "));
  return { name: doc.name, realm: realmOf(doc, l), tiles: l.tiles, files: l.files };
}
/** The scene flag of a laid-out file. */
export function realmOf(doc, l) {
  const { hexSize = DEFAULT_HEX, ...rest } = doc.editor ?? {};
  return { version: REALM_VERSION, shape: doc.grid.type === "hexagon" ? { type: "hexagon", sides: [...doc.grid.sides] } : { type: "rect", cols: doc.grid.columns, rows: doc.grid.rows },
    scale: doc.scale, hexSize, ...SCALES[doc.scale], ...rest, ...(doc.description ? { description: doc.description } : {}), cells: Object.fromEntries(l.cells) };
}

/** A realm (an exported scene) → a location file: the commonest plain ground is the fill, every other cell is listed. */
export function realmToLocation(name, realm, lib) {
  const { shape } = realm;
  if (!["hexagon", "rect"].includes(shape?.type)) throw new Error("a scene over a map image has no location form: export it as a FoundryRealm scene");
  const grid = shape.type === "hexagon" ? { type: "hexagon", sides: [...shape.sides] } : { type: "rect", columns: shape.cols, rows: shape.rows };
  const g = gridOf(grid);
  const plain = (c) => c.tile && lib.get(c.tile)?.kind === "terrain" && !c.rot && !Object.keys(c.attrs ?? {}).length;
  const count = new Map();
  for (const c of Object.values(realm.cells)) if (plain(c)) count.set(c.tile, (count.get(c.tile) ?? 0) + 1);
  const fill = [...count].sort((a, b) => b[1] - a[1])[0]?.[0] ?? (realm.scale === "realm" ? "realm-plains" : "grass");
  const cells = [];
  for (const [k, cr] of g.name) {
    const c = realm.cells[k];
    if (!c) throw new Error(`the scene has no cell ${k}`);
    if (c.part || (plain(c) && c.tile === fill)) continue;
    const { name: n, description, ...attributes } = c.attrs ?? {};
    cells.push({ at: cr.split(",").map(Number), tile: c.tile, ...(c.rot ? { rotation: c.rot } : {}), ...(n ? { name: n } : {}), ...(description ? { description } : {}), ...(Object.keys(attributes).length ? { attributes } : {}) });
  }
  const { version: _v, shape: _s, scale, cells: _c, description, ...editor } = realm;
  return { format: LOCATION_FORMAT, version: LOCATION_VERSION, name, description: description ?? "", scale, grid, fill, paths: [], cells, links: [], editor };
}
