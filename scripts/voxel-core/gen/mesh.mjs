// Greedy mesher over a set of voxel columns: one mesh, only faces between a solid voxel and an empty one
// (the scene's other columns count as neighbours, so faces hidden by an adjacent tile are culled too), coplanar
// faces of the same colour merged into rectangles. Bottom faces are never drawn (nothing looks from below).
//
// Axes: lattice a → +x, height y → +y, lattice b → +z (3D Canvas maps canvas x → x, canvas y → z, elevation → y).
// Positions are written in 3D Canvas units (canvas px / 1000), relative to the region's bounding box: x and z
// centred, y from 0, so 3D Canvas's « stretch » fill scales the model by exactly 1 when the Tile is the box.

import { PALETTE, linearRGB } from "./palette.mjs";

const COLORS = [null, ...PALETTE.map((e) => linearRGB(e.rgb))];

/**
 * @param scene   buildScene() result (for the global column lookup and v)
 * @param cols    the columns of the region (array of {a, b, voxels})
 * @returns { positions, normals, colors, indices, bbox: {x, y, width, height, depth} (canvas px), triangles }
 */
export function meshRegion(scene, colsIn) {
  const { v, columns, colKey } = scene;
  const H = scene.opts.maxHeight;
  const cols = colsIn.filter((c) => c.voxels && c.voxels.some((x) => x)); // void columns do not widen the box
  if (!cols.length) return null;
  let minA = Infinity, minB = Infinity, maxA = -Infinity, maxB = -Infinity, maxY = 0;
  for (const c of cols) {
    minA = Math.min(minA, c.a); maxA = Math.max(maxA, c.a);
    minB = Math.min(minB, c.b); maxB = Math.max(maxB, c.b);
    for (let y = H - 1; y >= 0; y--) if (c.voxels[y]) { maxY = Math.max(maxY, y + 1); break; }
  }
  const NA = maxA - minA + 1, NB = maxB - minB + 1;
  const inRegion = new Uint8Array(NA * NB);
  const grid = new Uint8Array(NA * NB * H); // palette index; region voxels only
  for (const c of cols) {
    inRegion[(c.a - minA) * NB + (c.b - minB)] = 1;
    grid.set(c.voxels, ((c.a - minA) * NB + (c.b - minB)) * H);
  }
  // solid test in global lattice coordinates (neighbours outside the region come from the scene)
  const solid = (a, b, y) => {
    if (y < 0) return true;
    if (y >= H) return false;
    const la = a - minA, lb = b - minB;
    if (la >= 0 && la < NA && lb >= 0 && lb < NB && inRegion[la * NB + lb]) return grid[(la * NB + lb) * H + y] !== 0;
    const o = columns.get(colKey(a, b));
    return !!(o && o.voxels && o.voxels[y]);
  };
  const at = (la, lb, y) => (inRegion[la * NB + lb] ? grid[(la * NB + lb) * H + y] : 0);

  const positions = [], normals = [], colors = [], indices = [];
  const s = v / 1000; // one voxel in 3D Canvas units
  const ox = ((minA + maxA + 1) / 2) * s, oz = ((minB + maxB + 1) / 2) * s; // region centre (lattice units → 3D)
  // vertex in lattice units (la, y, lb are local corner coordinates)
  const P3 = (la, y, lb) => [(la + minA) * s - ox, y * s, (lb + minB) * s - oz];
  function quad(p0, p1, p2, p3, n, col) {
    const base = positions.length / 3;
    for (const p of [p0, p1, p2, p3]) { positions.push(...p); normals.push(...n); colors.push(...COLORS[col]); }
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  }

  // Generic greedy pass over a 2D mask (w × h) of colours; emit(u, v, du, dv, col)
  function greedy(mask, w, h, emit) {
    for (let j = 0; j < h; j++) {
      for (let i = 0; i < w; ) {
        const c = mask[j * w + i];
        if (!c) { i++; continue; }
        let du = 1;
        while (i + du < w && mask[j * w + i + du] === c) du++;
        let dv = 1;
        outer: while (j + dv < h) {
          for (let k = 0; k < du; k++) if (mask[(j + dv) * w + i + k] !== c) break outer;
          dv++;
        }
        emit(i, j, du, dv, c);
        for (let y = 0; y < dv; y++) for (let k = 0; k < du; k++) mask[(j + y) * w + i + k] = 0;
        i += du;
      }
    }
  }

  // +Y (top faces): slice per height, mask over (la, lb)
  for (let y = 0; y < H; y++) {
    const mask = new Uint8Array(NA * NB);
    let any = false;
    for (let la = 0; la < NA; la++) for (let lb = 0; lb < NB; lb++) {
      const c = at(la, lb, y);
      if (c && !solid(la + minA, lb + minB, y + 1)) { mask[lb * NA + la] = c; any = true; }
    }
    if (!any) continue;
    greedy(mask, NA, NB, (u, w, du, dv, c) => {
      // CCW seen from +y: (u, w) → (u, w+dv) → (u+du, w+dv) → (u+du, w)
      quad(P3(u, y + 1, w), P3(u, y + 1, w + dv), P3(u + du, y + 1, w + dv), P3(u + du, y + 1, w), [0, 1, 0], c);
    });
  }
  // ±X faces: slice per la, mask over (lb, y)
  for (const sx of [1, -1]) {
    for (let la = 0; la < NA; la++) {
      const mask = new Uint8Array(NB * H);
      let any = false;
      for (let lb = 0; lb < NB; lb++) for (let y = 0; y < H; y++) {
        const c = at(la, lb, y);
        if (c && !solid(la + minA + sx, lb + minB, y)) { mask[y * NB + lb] = c; any = true; }
      }
      if (!any) continue;
      const xp = sx > 0 ? la + 1 : la;
      greedy(mask, NB, H, (lb, y, dl, dy, c) => {
        if (sx > 0) quad(P3(xp, y, lb), P3(xp, y + dy, lb), P3(xp, y + dy, lb + dl), P3(xp, y, lb + dl), [1, 0, 0], c);
        else quad(P3(xp, y, lb), P3(xp, y, lb + dl), P3(xp, y + dy, lb + dl), P3(xp, y + dy, lb), [-1, 0, 0], c);
      });
    }
  }
  // ±Z faces: slice per lb, mask over (la, y)
  for (const sz of [1, -1]) {
    for (let lb = 0; lb < NB; lb++) {
      const mask = new Uint8Array(NA * H);
      let any = false;
      for (let la = 0; la < NA; la++) for (let y = 0; y < H; y++) {
        const c = at(la, lb, y);
        if (c && !solid(la + minA, lb + minB + sz, y)) { mask[y * NA + la] = c; any = true; }
      }
      if (!any) continue;
      const zp = sz > 0 ? lb + 1 : lb;
      greedy(mask, NA, H, (la, y, dl, dy, c) => {
        if (sz > 0) quad(P3(la, y, zp), P3(la + dl, y, zp), P3(la + dl, y + dy, zp), P3(la, y + dy, zp), [0, 0, 1], c);
        else quad(P3(la, y, zp), P3(la, y + dy, zp), P3(la + dl, y + dy, zp), P3(la + dl, y, zp), [0, 0, -1], c);
      });
    }
  }

  let minYv = Infinity;
  for (let i = 1; i < positions.length; i += 3) minYv = Math.min(minYv, positions[i]);
  const bottom = Math.round((minYv / s) * 1e6) / 1e6; // in voxels
  return {
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    colors: new Float32Array(colors),
    indices: positions.length / 3 > 65535 ? new Uint32Array(indices) : new Uint16Array(indices),
    triangles: indices.length / 3,
    // canvas px box of the mesh: x, y top-left and width, height on the canvas; bottom and depth (top − bottom) in px
    // of height. Placed as a 3D Canvas tile at elevation = bottom, autoGround and autoCenter off, scale exactly 1.
    bbox: { x: minA * v, y: minB * v, width: NA * v, height: NB * v, bottom: bottom * v, depth: (maxY - bottom) * v },
  };
}
