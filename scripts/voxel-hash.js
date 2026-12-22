// The layout's fingerprint: what the voxels are generated from (grid, scale, and per hex terrain, elevation, establishment).
// Computed the same way by the generator (stored in manifest.json) and by the module in Foundry (to tell the GM
// that the voxel tiles are older than the layout). Pure JS, no dependency: FNV-1a 32 over a canonical text.
export function layoutHash(layout) {
  const g = layout.grid ?? {};
  const owner = new Map();
  for (const e of layout.establishments ?? []) for (const f of e.footprint ?? []) owner.set(`${f.q},${f.r}`, e.id);
  const rows = (layout.hexes ?? []).map((h) => {
    const est = h.establishmentId ?? owner.get(`${h.q},${h.r}`) ?? "";
    return `${h.q},${h.r},${h.terrain ?? ""},${h.elevation ?? ""},${est}`;
  }).sort();
  // the scale (D-31) changes every height, so it is part of the fingerprint when the layout carries one
  const scale = layout.scale?.ftPerPx ? `@${Number(layout.scale.ftPerPx)}` : "";
  const text = `${g.type}:${g.size}${scale}|${rows.join(";")}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, "0");
}
