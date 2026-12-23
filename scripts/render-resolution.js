// FoundryRealm: the render resolution of each view (D-29, D-39), and the repair that keeps Foundry's 2D map whole when
// that resolution changes while the canvas is open.
//
// THE MECHANISM (W310, 2026-12-22). Foundry draws the map's background and tiles into render textures that its
// CachedContainers own. When the renderer's resolution changes live, Foundry 14.371's
// `CachedContainer.resizeRenderTexture` (client/canvas/containers/advanced/cached-container.mjs, lines 327-328) only
// ASSIGNS the new resolution to each texture and resizes it only when the screen's width or height changed. A pure
// resolution change (3D Canvas's applyResolution: pixi.resolution = 0.5 then pixi.resize at the SAME size) therefore
// leaves every framebuffer at its old pixel size (1600 x 814) while the texture now says 800 x 407. PIXI 7.4.3 binds a
// render texture with a viewport of width x resolution (RenderTextureSystem.bind), so the map is drawn into the
// top-left quarter of a framebuffer that is then shown whole: the map at half size in the top-left, while the grid,
// drawn straight to the screen, fills the window. A canvas started with 0.5 already set creates its textures at 0.5
// and is right; only a change in an open session breaks it. A resize event at the same size, or canvas.draw(), does
// not reallocate the textures (W299's two failed attempts).
//
// THE REPAIR. After every renderer resize whose resolution differs from the one the textures were made at, each
// CachedContainer render texture (and the canvas snapshot's) whose framebuffer disagrees with its size x resolution is
// resized, which reallocates it at the new resolution. Only public PIXI calls; no core method is wrapped (D-17).
// Filter-pool textures are never touched (they are not CachedContainer textures, and their framebuffer is pooled by
// pixel size on purpose).
//
// D-39 (DIRECTOR, 2026-12-22). On an integrated chip the 0.5 applies to the voxel view only: entering the voxel view
// sets 3D Canvas's own « resolutionMultiplier » to the voxel value, entering the 2D map puts back the user's own value.
// A value the user sets themselves is kept for the view they set it in.

/** The multiplier a view wants. `rec` is the module's « resolutionDefault » record; null = not ours to manage. */
export function wantedMultiplier(rec, active3D) {
  if (!rec || !(rec.applied > 0)) return null; // not an integrated chip, or D-29 never ran: the user's setting rules both views
  return active3D ? (rec.voxel > 0 ? rec.voxel : rec.applied) : (rec.before > 0 ? rec.before : 1);
}

/**
 * The D-29 record for this client, made or brought up to D-39. `prev` is the stored record ({} when none), `current`
 * 3D Canvas's multiplier now, `active3D` whether the voxel view is open, `integrated` the chip test (null: unknown).
 * A record from before D-39 has no « before »: its multiplier is 0.5 (D-29's) unless the user set their own since, and
 * that value is then theirs in both views (the D-29 promise: a user who sets it back keeps their choice). A forced
 * re-run keeps the values already recorded, and reads the current value as the 2D one only while the 2D map is shown.
 */
export function makeRecord(prev, current, active3D, integrated, renderer = "", at = Date.now()) {
  if (!integrated) return { at, renderer, integrated, applied: null, before: null };
  const own = current > 0 && current !== 0.5 ? current : null;
  if (prev?.applied > 0 && !(prev.before > 0)) return { ...prev, before: own ?? 1, ...(own ? { voxel: own } : {}) }; // pre-D-39
  const before = prev?.before > 0 ? prev.before : (!active3D && own) || 1;
  return { at, renderer, integrated, applied: 0.5, before, ...(prev?.voxel > 0 ? { voxel: prev.voxel } : {}) };
}

/** The record after the user set the multiplier themselves while in the given view. */
export function recordUserChoice(rec, active3D, value) {
  if (!rec || !(rec.applied > 0) || !(value > 0)) return rec;
  return active3D ? { ...rec, voxel: value } : { ...rec, before: value };
}

/** Does this render texture's framebuffer hold the pixels its size and resolution say? */
export function isStale(rt) {
  const bt = rt?.baseTexture, fb = bt?.framebuffer;
  if (!bt || !fb || rt.destroyed || bt.destroyed) return false;
  return Math.abs(fb.width - Math.round(bt.width * bt.resolution)) > 1 || Math.abs(fb.height - Math.round(bt.height * bt.resolution)) > 1;
}

/** Bring each render texture to the renderer's resolution and reallocate a stale framebuffer. Returns how many. */
export function repairRenderTextures(resolution, rts) {
  let n = 0;
  for (const rt of rts) {
    const bt = rt?.baseTexture;
    if (!bt?.framebuffer || rt.destroyed || bt.destroyed) continue;
    if (bt.resolution !== resolution) bt.resolution = resolution;
    if (!isStale(rt)) continue;
    bt.resize(bt.width, bt.height); // BaseRenderTexture.resize: framebuffer.resize(width x resolution), real size from it
    rt.updateUvs?.();
    n++;
  }
  return n;
}

/** Every CachedContainer render texture under these roots (display-object trees), plus extra textures. */
export function collectRenderTextures(roots, isCached, extra = []) {
  const out = new Set(extra.filter(Boolean)), seen = new Set(), stack = [...roots.filter(Boolean)];
  while (stack.length) {
    const o = stack.pop();
    if (!o || seen.has(o)) continue;
    seen.add(o);
    if (isCached(o) && o._renderPaths instanceof Map) for (const rt of o._renderPaths.keys()) if (rt) out.add(rt);
    if (Array.isArray(o.children)) for (const c of o.children) stack.push(c);
  }
  return [...out];
}

/** On a live resolution change, repair the canvas's render textures. Installs once per renderer. */
export function installRenderTextureRepair(app, { roots, isCached, extra, log = () => {} }) {
  const r = app?.renderer;
  if (!r || r.__foundryrealmRepair) return false;
  let madeAt = r.resolution;
  r.on("resize", () => {
    if (r.resolution === madeAt) return;
    madeAt = r.resolution;
    const n = repairRenderTextures(r.resolution, collectRenderTextures(roots(), isCached, extra()));
    log(n, r.resolution);
  });
  r.__foundryrealmRepair = true;
  return true;
}
