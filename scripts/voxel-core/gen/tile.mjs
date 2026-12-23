// Pure helpers of a built scene, shared by the Node builder (gen/build.mjs) and the GM's browser (the module's
// voxel-core copy, phase 5d, D-38): the tile JSON of one hex, a byte hash, the chunk groups. No Node import here.

import { PALETTE } from "./palette.mjs";

/** Scene → the tile JSON of one hex (the format validated by schema/tile.schema.json). */
export function tileJSON(scene, k) {
  const t = scene.tiles.get(k);
  const cols = t.columns;
  let a0 = Infinity, b0 = Infinity, a1 = -Infinity, b1 = -Infinity;
  for (const c of cols) { a0 = Math.min(a0, c.a); b0 = Math.min(b0, c.b); a1 = Math.max(a1, c.a); b1 = Math.max(b1, c.b); }
  const columns = cols.map((c) => {
    const runs = [];
    let y = 0;
    const vox = c.voxels;
    while (y < vox.length) {
      if (!vox[y]) { y++; continue; }
      const p = vox[y]; let y1 = y + 1;
      while (y1 < vox.length && vox[y1] === p) y1++;
      runs.push([y, y1, p]); y = y1;
    }
    return [c.a - a0, c.b - b0, runs];
  });
  return {
    format: "foundryrealm.voxel-tile",
    version: 1,
    hex: { q: t.hex.q, r: t.hex.r },
    terrain: t.hex.terrain,
    elevation: t.hex.elevation,
    establishmentId: t.hex.establishmentId ?? null,
    grid: { type: scene.grid.type, size: scene.grid.size },
    voxel: { size: scene.v, perHex: scene.opts.perHex, maxHeight: scene.opts.maxHeight, perElevation: scene.opts.perElevation, base: scene.baseV },
    origin: { a: a0, b: b0 },
    dims: { nx: a1 - a0 + 1, ny: b1 - b0 + 1, nz: scene.opts.maxHeight },
    palette: PALETTE,
    edges: t.edges,
    columns,
    // phase 4: a building compiled from parts carries its spec's hash (the edge check's typed R2 rule reads it)
    ...(t.building ? { building: t.building } : {}),
  };
}

/** FNV-1a of bytes, hex: a mesh's revision, so a client re-fetches a swapped model (cache busting). */
export function bytesHash(buf) {
  let h = 0x811c9dc5;
  for (let i = 0; i < buf.length; i++) { h ^= buf[i]; h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16).padStart(8, "0");
}

/** One chunk is CHUNK_HEXES × CHUNK_HEXES hexes: the one value for the Node builder (phase 3) and the GM's browser (D-42.1). */
export const CHUNK_HEXES = 8;

const AXIAL = [[1, 0], [1, -1], [0, -1], [-1, 0], [-1, 1], [0, 1]];
const around = (layout, keys) => {
  const out = new Set(keys);
  for (const k of keys) { const [q, r] = k.split(",").map(Number); for (const [dq, dr] of AXIAL) { const n = `${q + dq},${r + dr}`; if (layout.hexes.has(n)) out.add(n); } }
  return out;
};

/**
 * What an incremental rebuild must build after a change to some hexes (D-22, D-42.1), for a loadLayout() result:
 * - changed: the hexes given, plus the whole footprint of every establishment they touch;
 * - ring: changed plus its neighbours: the hexes whose voxels can change (a tile depends only on its own hex, its 6
 *   neighbours and its establishment, gen/scene.mjs);
 * - chunkIds: the chunks whose mesh can change: those holding a ring hex or a hex beside one (a mesh culls its faces
 *   against the columns next to it, so a hex whose own voxels did not change can still lose or gain a face);
 * - only: the hexes to generate: every hex of those chunks plus one ring round them (the columns their faces read).
 * all: the chunk groups of the whole layout (id → keys).
 */
export function rebuildSet(layout, changedIn, C = CHUNK_HEXES) {
  const changed = new Set(changedIn);
  for (const e of layout.establishments.values()) if (e.footprint.some((f) => changed.has(`${f.q},${f.r}`))) for (const f of e.footprint) changed.add(`${f.q},${f.r}`);
  const ring = around(layout, [...changed].filter((k) => layout.hexes.has(k)));
  const all = chunkGroups({ hexes: layout.hexes, grid: layout.grid }, [...layout.hexes.keys()], C);
  const chunkOf = new Map();
  for (const [id, ks] of all) for (const k of ks) chunkOf.set(k, id);
  const chunkIds = new Set([...around(layout, ring)].map((k) => chunkOf.get(k)));
  const only = around(layout, [...chunkIds].flatMap((id) => all.get(id)));
  return { changed, ring, chunkIds, only, all, chunkOf };
}

/** The chunk id of every hex: blocks of C×C hexes in offset coordinates. */
export function chunkGroups(scene, keys, C) {
  const groups = new Map();
  for (const k of keys) {
    const { q, r } = scene.hexes.get(k);
    const off = scene.grid.columns
      ? { i: r + ((q + (scene.grid.even ? 1 : -1) * (q & 1)) >> 1), j: q }
      : { i: r, j: q + ((r + (scene.grid.even ? 1 : -1) * (r & 1)) >> 1) };
    const id = `${Math.floor(off.j / C)}_${Math.floor(off.i / C)}`;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(k);
  }
  return groups;
}

