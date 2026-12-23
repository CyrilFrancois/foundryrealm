// FoundryRealm phase 5: how each user sees a voxel village, and one scale for its tokens.
//
// 1. Voxels or 2D, per client. On a scene whose voxel tiles are placed (flags.foundryrealm.voxelScene), each user
//    picks the 3D voxel view (3D Canvas) or the 2D layout map underneath (D-28 (5): every voxel scene keeps its 2D
//    layout layer as a fallback). The choice is a client setting, so it is remembered on that computer, for that
//    browser, and never changes anyone else's view. The village tools' « Voxels / 2D » button switches it; 3D Canvas's
//    own cube button does too (its toggle fires « 3DCanvasToggleMode », which records the choice). With « 2D » chosen,
//    3D Canvas does not open by itself on that scene: its loader never runs, so a weak machine pays no 3D memory.
//    The one wrap: game.Levels3DPreview.open, chained (no core method is touched, D-17), refuses only an automatic
//    open of a voxel village while this client chose 2D.
// 2. Render resolution 0.5 for the voxel view on integrated graphics (D-29, D-39). The first time a client runs with
//    3D Canvas, the module reads the graphics chip's name (WebGL's unmasked renderer); on an integrated chip it records
//    0.5 as this computer's voxel resolution, once, with the user's own value beside it. From then on the view owns the
//    renderer's resolution in both directions: entering the voxel view sets 3D Canvas's « resolutionMultiplier » to the
//    voxel value, entering the 2D map puts back the user's own value (the 2D map ran 45-56 fps at full resolution, so
//    it never needed 0.5). A value the user sets themselves is kept for the view they set it in. Foundry does not
//    reallocate its map textures on a live resolution change, so render-resolution.js repairs them (the mechanism is
//    written there, W310).
// 3. Tokens at the map's scale (D-31). On a village scene whose grid is not 5 ft per square (the play-test village: 10 ft per
//    400 px hex), a new token is sized by the 5 ft square convention the systems use: a Medium creature (1 square)
//    is 5 ft, half a 10 ft hex. pf2e would resize it back from the creature's size, so its « link to actor size » is
//    turned off for that token only.

import { tokenSize as realmTokenSize } from "./realm-core.js";
import { getVillage } from "./village.js";
import { wantedMultiplier, recordUserChoice, makeRecord, installRenderTextureRepair } from "./render-resolution.js";

const MODULE_ID = "foundryrealm";
const L3D = "levels-3d-preview";
const t = (k, data) => (data ? game.i18n.format(`FOUNDRYREALM.View.${k}`, data) : game.i18n.localize(`FOUNDRYREALM.View.${k}`));

export const VIEWS = ["voxels", "2d"];

/** Is this scene a village whose voxel tiles are placed? */
// phase 5d: a FoundryRealm scene (flag « realm ») is a voxel scene too: same per-computer Voxels / 2D choice
export const isVoxelVillage = (scene) => !!(scene && ((getVillage(scene) && scene.getFlag(MODULE_ID, "voxelScene")) || scene.getFlag(MODULE_ID, "realm")));

// The choice, held in memory too: 3D Canvas calls open() synchronously right after its toggle hook, before a
// settings write could finish.
let view = "voxels";
export const currentView = () => view;

async function setView(v, { persist = true } = {}) {
  if (!VIEWS.includes(v) || v === view) return;
  view = v;
  if (persist) await game.settings.set(MODULE_ID, "view", v);
}

/**
 * Is this graphics chip integrated (shares the PC's memory)? From WebGL's unmasked renderer text, e.g.
 * « ANGLE (AMD, AMD Radeon(TM) Graphics (0x00001506) Direct3D11 vs_5_0 ps_5_0, D3D11) ». A discrete card names its
 * series (GeForce, RTX, Radeon RX, Radeon Pro, Arc); software renderers count as integrated (slower still).
 * @returns {boolean|null} null when the text says nothing (no WebGL, renderer hidden)
 */
export function isIntegratedGPU(renderer) {
  const r = String(renderer ?? "");
  if (!r) return null;
  if (/GeForce|NVIDIA|Quadro|RTX|GTX|Radeon\s*(RX|Pro|R9|R7|HD\s*[5-9]\d{3})|\bArc\b|FirePro/i.test(r)) return false;
  if (/Intel|Radeon\(TM\)\s*Graphics|Radeon\s*Graphics|Radeon\s*Vega|Vega\s*\d+\s*Graphics|Apple|Mali|Adreno|PowerVR|SwiftShader|llvmpipe|Microsoft Basic Render/i.test(r)) return true;
  return null;
}

function rendererText() {
  try {
    const gl = document.createElement("canvas").getContext("webgl2") ?? document.createElement("canvas").getContext("webgl");
    if (!gl) return "";
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const text = ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
    return String(text ?? "");
  } catch { return ""; }
}

/** D-29, once per client: on an integrated chip, 0.5 becomes this computer's voxel resolution. Returns what it found. */
export async function applyResolutionDefault({ force = false } = {}) {
  if (!game.modules.get(L3D)?.active) return { skipped: "no 3D Canvas" };
  const done = game.settings.get(MODULE_ID, "resolutionDefault");
  const current = Number(game.settings.get(L3D, "resolutionMultiplier"));
  const active3D = !!game.Levels3DPreview?._active;
  if (done?.at && !force) {
    // a record from before D-39 gets the user's own value (W310 review): never lost to the new switch
    if (done.applied > 0 && !(done.before > 0)) await game.settings.set(MODULE_ID, "resolutionDefault", makeRecord(done, current, active3D, true));
    await syncResolution();
    return { skipped: "already set once", ...game.settings.get(MODULE_ID, "resolutionDefault") };
  }
  const renderer = rendererText();
  const rec = makeRecord(force ? done : {}, current, active3D, isIntegratedGPU(renderer), renderer);
  await game.settings.set(MODULE_ID, "resolutionDefault", rec);
  if (rec.applied) console.log(`${MODULE_ID} | 3D render resolution 0.5 for the voxel view on this computer (integrated graphics: ${renderer})`);
  await syncResolution();
  return rec;
}

// The value we are writing, so the settings hook tells our write from the user's.
let writing = null;

/** D-39: put 3D Canvas's resolution to what the current (or given) view wants. Returns the value set, or null. */
export async function syncResolution(active3D = !!game.Levels3DPreview?._active) {
  if (!game.modules.get(L3D)?.active) return null;
  const want = wantedMultiplier(game.settings.get(MODULE_ID, "resolutionDefault"), active3D);
  if (want == null || Number(game.settings.get(L3D, "resolutionMultiplier")) === want) return want;
  writing = want;
  try { await game.settings.set(L3D, "resolutionMultiplier", want); } finally { writing = null; }
  return want;
}

/** The chained wrap of 3D Canvas's open(): an automatic open of a voxel village waits while this client chose 2D. */
function guard3DOpen() {
  const L = game.Levels3DPreview;
  if (!L || L.__foundryrealmGuard) return !!L;
  const previous = L.open;
  L.open = function (...args) {
    if (view === "2d" && isVoxelVillage(canvas?.scene)) { console.log(`${MODULE_ID} | 2D map chosen on this computer: the voxel view stays closed`); return undefined; }
    const r = previous.apply(this, args);
    if (this._active) syncResolution(true).catch((e) => console.warn(`${MODULE_ID} | resolution`, e));
    return r;
  };
  const previousClose = L.close;
  L.close = function (...args) {
    const r = previousClose.apply(this, args);
    syncResolution(false).catch((e) => console.warn(`${MODULE_ID} | resolution`, e));
    return r;
  };
  L.__foundryrealmGuard = true;
  return true;
}

/** Switch this client between the voxel view and the 2D map (the button). */
export async function toggleView() {
  const L = game.Levels3DPreview;
  if (!game.modules.get(L3D)?.active || !L) {
    await setView(view === "2d" ? "voxels" : "2d");
    return ui.notifications.info(t("No3D"));
  }
  // 3D Canvas's toggle fires 3DCanvasToggleMode first (which records the choice), then opens or closes
  L.toggle(view === "2d");
  ui.notifications.info(t(view === "2d" ? "Now2D" : "NowVoxels"));
}

/** D-31: the size of a new token on a village scene whose grid is not 5 ft per square. */
export function tokenScale(scene, width, height) {
  // a FoundryRealm scene: its level's character size (D-40.3: realm a third of a hex, village and building life-size)
  const realm = scene?.getFlag?.(MODULE_ID, "realm");
  if (realm) {
    const k = realmTokenSize(realm);
    const r = (x) => Math.max(0.1, Math.round((x ?? 1) * k * 1000) / 1000);
    return { width: r(width), height: r(height) };
  }
  const g = scene?.grid;
  if (!g || !(getVillage(scene) || scene.getFlag?.(MODULE_ID, "realm")) || !(g.distance > 0) || g.distance === 5) return null;
  if (!/^(ft|feet|pi|pieds?|')?\.?$/i.test(String(g.units ?? "ft").trim())) return null; // feet only (5 ft squares)
  const k = 5 / g.distance;
  return { width: Math.max(0.25, Math.round((width ?? 1) * k * 100) / 100), height: Math.max(0.25, Math.round((height ?? 1) * k * 100) / 100) };
}

export function registerView() {
  Hooks.once("init", () => {
    game.settings.register(MODULE_ID, "view", {
      name: "FOUNDRYREALM.View.Setting.Name", hint: "FOUNDRYREALM.View.Setting.Hint",
      scope: "client", config: true, type: String, default: "voxels",
      choices: { voxels: "FOUNDRYREALM.View.Setting.Voxels", "2d": "FOUNDRYREALM.View.Setting.2D" },
      onChange: (v) => {
        const before = view;
        view = v;
        if (before === v || !canvas?.ready || !isVoxelVillage(canvas.scene)) return;
        const L = game.Levels3DPreview;
        if (L && !!L._active !== (v === "voxels")) L.toggle(v === "voxels");
      },
    });
    game.settings.register(MODULE_ID, "resolutionDefault", { scope: "client", config: false, type: Object, default: {} });
  });

  Hooks.once("setup", () => { view = game.settings.get(MODULE_ID, "view"); });

  Hooks.once("ready", () => {
    guard3DOpen();
    applyResolutionDefault().catch((e) => console.warn(`${MODULE_ID} | resolution default`, e));
  });

  // D-39: a value the user sets themselves is theirs, for the view they set it in
  Hooks.on("clientSettingChanged", (key, value) => {
    if (key !== `${L3D}.resolutionMultiplier` || Number(value) === writing) return;
    const rec = game.settings.get(MODULE_ID, "resolutionDefault");
    const next = recordUserChoice(rec, !!game.Levels3DPreview?._active, Number(value));
    if (next !== rec) game.settings.set(MODULE_ID, "resolutionDefault", next).catch((e) => console.warn(`${MODULE_ID} | resolution`, e));
  });

  // Foundry's map textures after a live resolution change (render-resolution.js): repaired on the renderer's resize
  Hooks.on("canvasInit", () => installRenderTextureRepair(canvas.app, {
    roots: () => [canvas.stage, ...Object.keys(CONFIG.Canvas.groups ?? {}).map((k) => canvas[k])],
    isCached: (o) => o instanceof foundry.canvas.containers.CachedContainer,
    extra: () => [canvas.snapshot?.framebufferTexture],
    log: (n, res) => console.log(`${MODULE_ID} | render resolution ${res}: ${n} map texture(s) reallocated`),
  }));

  // 3D Canvas's own cube button (and ours, through toggle) passes through here: remember what this user chose
  Hooks.on("3DCanvasToggleMode", (on) => {
    if (!isVoxelVillage(canvas?.scene)) return;
    setView(on ? "voxels" : "2d").catch((e) => console.warn(`${MODULE_ID} | view`, e));
  });

  // The first scene is drawn before « ready », and 3D Canvas creates game.Levels3DPreview on its own schedule: the guard
  // goes in as soon as the object exists (3D Canvas's own canvasReady handler waits for its init before it opens).
  // Without 3D Canvas in this world (realm-test, a 2D-only table) there is nothing to guard: no timer at all.
  const install = () => { if (!game.modules.get("levels-3d-preview")?.active || guard3DOpen()) return; let n = 0; const id = setInterval(() => { if (guard3DOpen() || ++n > 600) clearInterval(id); }, 50); };
  Hooks.on("canvasInit", install);
  Hooks.on("canvasReady", install);

  // the button, for every user, on a voxel village (in the token tools, beside 3D Canvas's cube)
  Hooks.on("getSceneControlButtons", (controls) => {
    if (!isVoxelVillage(canvas?.scene) || !controls.tokens?.tools) return;
    const n = Object.keys(controls.tokens.tools).length;
    controls.tokens.tools.foundryrealmView = { name: "foundryrealmView", order: n + 1, title: "FOUNDRYREALM.View.Tool",
      icon: "fa-solid fa-layer-group", button: true, onChange: () => toggleView().catch((e) => ui.notifications.error(e.message)) };
  });

  Hooks.on("preCreateToken", (doc, data) => {
    const size = tokenScale(doc.parent, doc.width, doc.height);
    if (!size || data?.flags?.[MODULE_ID]?.keepSize) return;
    const patch = { ...size };
    if (game.system.id === "pf2e") patch["flags.pf2e.linkToActorSize"] = false;
    doc.updateSource(patch);
  });
}
