// The small shared facts of a FoundryRealm scene (scale levels, grid shapes, GM tile records), as pure data and maths.
// Moved out of the module's realm-core.js in phase 5e (D-43) so the location converter (location/convert.mjs) reads the
// same ones; realm-core.js re-exports them all.
import { key } from "./hex.mjs";

export const REALM_VERSION = 1;
export const DEFAULT_TILE = "grass";
export const SCALES = {
  local: { distance: 10, units: "ft" }, // a village, a neighbourhood (D-31: 10 ft hex, 5 ft character)
  building: { distance: 10, units: "ft" }, // inside a building (D-40: life-size like a village; local library tiles)
  realm: { distance: 6, units: "mi" }, // a realm hex is a day's walk split in four (hypothesis: the GM may change it)
};
/** The library a scale level draws from (a building's inside uses the village tiles). */
export const libraryScale = (scale) => (scale === "realm" ? "realm" : "local");
export const MAX_SIDE = 12;
export const MIN_HEX = 50; // Foundry's minimum grid size (https://foundryvtt.com/article/scenes/, read 2026-12-16)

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
/** The cells of a grid of cols × rows hexes (phase 5e): column 1..cols, row 1..rows on hex rows (HEXODDR), one hex of margin. */
export const MAX_RECT = 24;
export function rectCells(cols, rows) {
  for (const n of [cols, rows]) if (!Number.isInteger(n) || n < 1 || n > MAX_RECT) throw new Error(`columns and rows are whole numbers from 1 to ${MAX_RECT}: ${n}`);
  const out = [];
  for (let r = 1; r <= rows; r++) for (let c = 1; c <= cols; c++) out.push({ q: c - ((r - (r & 1)) >> 1), r });
  return out;
}

/** A GM tile's id: « gm- » and a slug of its name, made unique against the ids already taken. */
export function gmTileId(name, taken) {
  const slug = String(name ?? "tile").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "tile";
  let id = `gm-${slug}`, n = 2;
  while (taken.has(id)) id = `gm-${slug}-${n++}`;
  return id;
}
/** Library offsets for a footprint header { hexes, shape } (the verifier's SHAPES, same order: tested equal). */
export const SHAPE_OFFSETS = {
  1: [[[0, 0]]],
  2: [[[0, 0], [1, 0]], [[0, 0], [1, -1]], [[0, 0], [0, 1]]],
  3: [[[0, 0], [1, 0], [0, 1]], [[0, 0], [1, 0], [1, -1]], [[0, 0], [1, 0], [2, 0]], [[0, 0], [1, 0], [1, 1]]],
};
/**
 * The library record of a GM tile made from an accepted building file: the fields the panel, the build and the movement
 * read. paths: { building, top } where Foundry serves them (the world's data, never the module).
 */
export function gmTileRecord(doc, { id, paths, movement = "blocked", category = "gm", description = null }) {
  const offsets = SHAPE_OFFSETS[doc.footprint?.hexes]?.[doc.footprint?.shape ?? 0];
  if (!offsets) throw new Error(`no library footprint ${doc.footprint?.hexes} hex(es), shape ${doc.footprint?.shape}`);
  return { id, scale: "local", category, name: String(doc.name ?? id), description: String(description ?? doc.description ?? ""),
    movement, behaviour: { type: "none" }, attributes: {}, madeBy: "gm", kind: "fixed", form: doc.form, footprint: { hexes: offsets.length, shape: doc.footprint.shape ?? 0 },
    terrain: null, elevation: 0, offsets, top: paths.top, building: paths.building };
}
