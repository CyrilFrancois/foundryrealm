// Writers: binary glTF 2.0 (.glb, one mesh, vertex colours) and MagicaVoxel (.vox).
// glTF 2.0 spec: https://registry.khronos.org/glTF/specs/2.0/glTF-2.0.html (read 2026-12-16).
// .vox format: https://github.com/ephtracy/voxel-model/blob/master/MagicaVoxel-file-format-vox.txt (read 2026-12-16).

import { PALETTE } from "./palette.mjs";

const pad4 = (n) => (n + 3) & ~3;

// Plain bytes, no Node Buffer: the same file runs in Node and in the GM's browser (phase 5d, D-38).
const concat = (parts) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set(p, o); o += p.length; }
  return out;
};
const u32 = (...vals) => { const b = new Uint8Array(4 * vals.length), dv = new DataView(b.buffer); vals.forEach((v, i) => dv.setUint32(4 * i, v, true)); return b; };
const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const readU32 = (b, at) => new DataView(b.buffer, b.byteOffset, b.byteLength).getUint32(at, true);

/** Face shading baked into the colours for an unlit material: top full, sides darker by facing (a fixed sun). */
const SHADE = (nx, ny, nz) => (ny > 0.5 ? 1 : ny < -0.5 ? 0.45 : nx > 0.5 ? 0.82 : nx < -0.5 ? 0.62 : nz > 0.5 ? 0.72 : 0.56);

/** mesh = meshRegion() result → Uint8Array holding a .glb. material « lit » (PBR, roughness 1) or « unlit »
 *  (KHR_materials_unlit, shading baked per face: one texture-free colour per pixel, no light maths). */
export function toGLB(mesh, name = "tile", { material = "lit" } = {}) {
  const { positions, normals, indices } = mesh;
  let { colors } = mesh;
  if (material === "unlit") {
    colors = new Float32Array(colors);
    for (let i = 0; i < colors.length; i += 3) {
      const s = SHADE(normals[i], normals[i + 1], normals[i + 2]);
      colors[i] *= s; colors[i + 1] *= s; colors[i + 2] *= s;
    }
  }
  const views = [];
  const chunks = [];
  let offset = 0;
  function addView(typed, target) {
    const bytes = new Uint8Array(typed.buffer, typed.byteOffset, typed.byteLength);
    const len = pad4(bytes.length);
    const b = new Uint8Array(len);
    b.set(bytes);
    chunks.push(b);
    views.push({ buffer: 0, byteOffset: offset, byteLength: bytes.length, target });
    offset += len;
    return views.length - 1;
  }
  const min = [Infinity, Infinity, Infinity], max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) for (let k = 0; k < 3; k++) {
    min[k] = Math.min(min[k], positions[i + k]); max[k] = Math.max(max[k], positions[i + k]);
  }
  const vPos = addView(positions, 34962), vNor = addView(normals, 34962), vCol = addView(colors, 34962);
  const vIdx = addView(indices, 34963);
  const count = positions.length / 3;
  const gltf = {
    asset: { version: "2.0", generator: "foundryrealm-voxel 0.1" },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name }],
    meshes: [{ name, primitives: [{ attributes: { POSITION: 0, NORMAL: 1, COLOR_0: 2 }, indices: 3, material: 0 }] }],
    materials: [{ name: "voxel", pbrMetallicRoughness: { baseColorFactor: [1, 1, 1, 1], metallicFactor: 0, roughnessFactor: 1 },
      ...(material === "unlit" ? { extensions: { KHR_materials_unlit: {} } } : {}) }],
    ...(material === "unlit" ? { extensionsUsed: ["KHR_materials_unlit"] } : {}),
    accessors: [
      { bufferView: vPos, componentType: 5126, count, type: "VEC3", min, max },
      { bufferView: vNor, componentType: 5126, count, type: "VEC3" },
      { bufferView: vCol, componentType: 5126, count, type: "VEC3" },
      { bufferView: vIdx, componentType: indices instanceof Uint32Array ? 5125 : 5123, count: indices.length, type: "SCALAR" },
    ],
    bufferViews: views,
    buffers: [{ byteLength: offset }],
  };
  const raw = new TextEncoder().encode(JSON.stringify(gltf));
  const json = new Uint8Array(pad4(raw.length)).fill(0x20);
  json.set(raw);
  const bin = concat(chunks);
  const header = u32(0x46546c67, 2, 12 + 8 + json.length + 8 + bin.length); // "glTF", version 2, total length
  return concat([header, u32(json.length, 0x4e4f534a), json, u32(bin.length, 0x004e4942), bin]); // JSON, BIN
}

/** Read a .glb back (tests, the module's checks): { json, bin } from a Uint8Array or a Node Buffer */
export function readGLB(buf) {
  if (readU32(buf, 0) !== 0x46546c67) throw new Error("not glb");
  const jlen = readU32(buf, 12);
  const json = JSON.parse(new TextDecoder().decode(buf.subarray(20, 20 + jlen)));
  const blen = readU32(buf, 20 + jlen);
  return { json, bin: buf.subarray(28 + jlen, 28 + jlen + blen) };
}

/**
 * Tile columns (local i, j and voxels) → .vox. MagicaVoxel is z-up: x = i, y = j, z = height.
 * @param tile { dims: {nx, ny, nz}, columns: [[i, j, runs]] } (the tile JSON)
 */
export function toVOX(tile) {
  const { nx, ny, nz } = tile.dims;
  if (nx > 256 || ny > 256 || nz > 256) throw new Error("vox: model larger than 256");
  const xyzi = [];
  for (const [i, j, runs] of tile.columns) for (const [y0, y1, p] of runs) for (let y = y0; y < y1; y++) xyzi.push(i, ny - 1 - j, y, p);
  const chunk = (id, content, children = new Uint8Array(0)) => concat([ascii(id), u32(content.length, children.length), content, children]);
  const rgba = new Uint8Array(1024);
  // palette index p (1..255) is stored at rgba[(p-1)*4]
  PALETTE.forEach((e) => {
    const n = parseInt(e.rgb.slice(1), 16);
    rgba.set([(n >> 16) & 255, (n >> 8) & 255, n & 255, 255], (e.id - 1) * 4);
  });
  const main = chunk("MAIN", new Uint8Array(0), concat([chunk("SIZE", u32(nx, ny, nz)), chunk("XYZI", concat([u32(xyzi.length / 4), Uint8Array.from(xyzi)])), chunk("RGBA", rgba)]));
  return concat([ascii("VOX "), u32(150), main]);
}
