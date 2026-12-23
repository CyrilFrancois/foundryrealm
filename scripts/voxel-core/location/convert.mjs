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

/** The shortest way from a to b inside the grid, ends left out ([] when they touch). */
function between(g, a, b) {
  const from = new Map([[a, null]]), todo = [a];
  for (const k of todo) {
    if (k === b) break;
    for (const d of DIRS) { const n = step(k, d); if (g.name.has(n) && !from.has(n)) { from.set(n, k); todo.push(n); } }
  }
  const out = [];
  for (let k = from.get(b); k && k !== a; k = from.get(k)) out.unshift(k);
  return out;
}
/** The free anchor nearest to k where every offset fits, or null. */
function nearestFree(g, k, offsets, used) {
  const seen = new Set([k]), todo = [k];
  for (const x of todo) {
    if (offsets.every(([dq, dr]) => { const n = step(x, { q: dq, r: dr }); return g.name.has(n) && !used.has(n); })) return x;
    for (const d of DIRS) { const n = step(x, d); if (g.name.has(n) && !seen.has(n)) { seen.add(n); todo.push(n); } }
  }
  return null;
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
 *   opts.scenes: Map scene name → scene id, for « enter » links (a name with no scene yet is kept as attrs.enterName).
 */
export function layOut(doc, lib, { taken = lib, paths = (id) => ({ building: `gm-tiles/${id}/building.json`, top: null }), scenes = new Map() } = {}) {
  const g = gridOf(doc.grid);
  const issues = [];
  const bad = (stage, path, what, fix) => issues.push({ stage, path, what, fix });
  const scale = libraryScale(doc.scale);
  const ids = [...lib.values()].filter((t) => t.scale === scale);
  const idsOf = (f) => ids.filter(f).map((t) => t.id);
  const entryOf = (id, path, f = () => true) => {
    const e = lib.get(id);
    if (e && e.scale === scale) return e;
    const close = closeIds(id, idsOf(f)).join(", ");
    bad("ids", path, e ? `« ${id} » is a ${e.scale} tile, this map's scale is ${doc.scale}` : `« ${id} » is not a tile of the library`, `use an id from the kit's list, for example ${close}`);
    return null;
  };

  const fill = entryOf(doc.fill, "/fill", (t) => t.kind === "terrain");
  if (fill && fill.kind !== "terrain") bad("ids", "/fill", `« ${fill.id} » is a building or an object, it cannot cover the ground`, `use a ground tile, for example ${closeIds(scale === "realm" ? "realm-plains" : "grass", idsOf((t) => t.kind === "terrain" && !pathGroups(t).length)).join(", ")}`);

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
  (doc.paths ?? []).forEach((p, i) => {
    const at = `/paths/${i}`;
    const e = entryOf(p.tile, `${at}/tile`, isPathTile);
    const line = e && isPathTile(e);
    if (e && !line) bad("paths", `${at}/tile`, `« ${e.id} » does not run along a path`, `use a road, water or wall tile (${idsOf(isPathTile).slice(0, 8).join(", ")}…), or place it in « cells »`);
    let prev = null, kept = null; // the cell before, and the last one drawn
    p.cells.forEach((cr, j) => {
      const k = g.at.get(cr.join(","));
      if (!k) { bad("cells", `${at}/cells/${j}`, `${show(cr)} is outside the grid: ${outside(g, cr)}`, `end the path inside the grid, for example at ${show(clampCell(g, cr))}`); prev = kept = null; return; }
      if (prev === k) bad("paths", `${at}/cells/${j}`, `${show(cr)} is written twice in a row`, "write it once");
      else if (prev && !touch(prev, k)) {
        const way = between(g, prev, k).map((x) => show(g.name.get(x)));
        bad("paths", `${at}/cells/${j}`, `${show(g.name.get(prev))} and ${show(cr)} do not touch`, `add ${way.join(", ")} between them`);
      }
      const drop = corner(p.cells, j, kept);
      prev = k;
      if (!line || drop) return;
      kept = k;
      const had = road.get(k);
      if (!had) { road.set(k, { entry: e, base: e, groups: new Set(pathGroups(e)), from: at }); return; }
      if (had.groups.has(pathGroups(e)[0])) return; // two roads meet, a wall closes on itself: they join
      const id = had.groups.size === 1 ? crossing(had.base, e, lib) : null;
      if (!id) { bad("paths", `${at}/cells/${j}`, `a ${had.base.name} and a ${e.name} cross on ${show(cr)}, and no tile joins them`, "stop one of the two paths on the cell before"); return; }
      had.entry = lib.get(id); had.groups.add(pathGroups(e)[0]);
    });
  });

  // then the cells that differ
  const used = new Map(); // "q,r" → the path (in the file) of what covers it
  // no suggestion lands on any cell a path lists (a left-out corner comes back when something stands on it)
  const busy = new Set((doc.paths ?? []).flatMap((p) => p.cells.map((cr) => g.at.get(cr.join(",")))).filter(Boolean));
  const out = new Map(), tiles = [], files = [];
  const names = new Map(); // a cell's name → [anchor keys]
  const seenIds = new Set(taken.keys());
  const wish = [];
  (doc.cells ?? []).forEach((c, i) => {
    const at = `/cells/${i}`;
    let e;
    if (c.building) {
      const { hexes, shape = 0 } = c.building.footprint ?? {};
      const offsets = Number.isInteger(hexes) && Number.isInteger(shape) ? SHAPE_OFFSETS[hexes]?.[shape] : null;
      if (!offsets) return; // the building verifier says why
      const id = gmTileId(c.building.name, seenIds); seenIds.add(id);
      e = gmTileRecord(c.building, { id, paths: paths(id) });
      if (scale !== "local") bad("ids", `${at}/building`, "a building file is a village building, this map is a realm map", "remove it and use a realm tile");
      tiles.push(e); files.push({ tileId: id, doc: c.building, path: e.building });
    } else e = entryOf(c.tile, `${at}/tile`);
    if (e && e.kind === "terrain" && c.rotation) bad("cells", `${at}/rotation`, `« ${e.id} » takes its direction from its neighbours`, "remove « rotation »");
    const k = g.at.get(c.at.join(","));
    if (!k) { bad("cells", `${at}/at`, `${show(c.at)} is outside the grid: ${outside(g, c.at)}`, `move it inside, for example to ${show(clampCell(g, c.at))}`); return; }
    if (c.name) names.set(norm(c.name), [...(names.get(norm(c.name)) ?? []), { k, at }]);
    if (e) wish.push({ c, e, k, at });
  });
  const cover = (w) => w.e.offsets.map(([dq, dr]) => step(w.k, { q: dq, r: dr }));
  const offered = new Set(); // the cells earlier fixes of this list already suggest: every fix can be followed at once
  for (const w of wish) {
    const { c, e, k, at } = w;
    const fp = cover(w);
    const size = fp.length > 1 ? ` (it covers ${fp.length} cells, from [column, row] to the east)` : "";
    const move = () => { const n = nearestFree(g, k, e.offsets, new Set([...used.keys(), ...busy, ...offered, ...wish.filter((x) => x !== w).flatMap(cover)])); if (n) for (const [dq, dr] of e.offsets) offered.add(step(n, { q: dq, r: dr })); return n ? `move it to ${show(g.name.get(n))}, which is free` : "remove it: the map has no free place for it"; };
    const out1 = fp.find((x) => !g.name.has(x));
    if (out1) { bad("cells", `${at}/at`, `« ${e.id} » at ${show(c.at)} does not fit in the grid${size}`, move()); continue; }
    const taken1 = fp.find((x) => used.has(x));
    if (taken1) { bad("cells", `${at}/at`, `« ${e.id} » at ${show(c.at)}${size} needs ${show(g.name.get(taken1))}, already covered by ${used.get(taken1)}`, move()); continue; }
    const cut = fp.find((x) => road.has(x) && !mayStandOnPath(e, road.get(x)));
    if (cut) { const p = road.get(cut); bad("cells", `${at}/at`, `« ${e.id} » at ${show(c.at)}${size} stands on ${show(g.name.get(cut))}, where the ${p.base.name} of ${p.from} runs`,
      p.groups.size > 1 ? `remove it (the ${p.entry.name} stands there), or ${move()}` : move()); continue; }
    fp.forEach((x) => used.set(x, at));
    const attrs = { ...(c.attributes ?? {}) };
    if (c.name) attrs.name = c.name;
    if (c.description) attrs.description = c.description;
    out.set(k, { tile: e.id, rot: c.rotation ?? 0, attrs });
    for (const x of fp.slice(1)) out.set(x, { part: k });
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
  return { grid: g, cells, tiles, files, issues };
}
const norm = (s) => String(s).trim().toLowerCase();
/** What may replace a path's own tile: a ground tile of the same groups (a bridge, a plaza), or a defence in a wall (never
 *  where a road goes through it: a blocked cell there would close the place). */
function mayStandOnPath(e, p) {
  if (e.kind === "terrain") return [...p.groups].every((x) => groupsOf(e.terrain)[x]);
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
