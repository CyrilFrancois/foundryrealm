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
// 2. Render resolution 0.5 on integrated graphics (D-29). The first time a client runs with 3D Canvas, the module reads
//    the graphics chip's name (WebGL's unmasked renderer); on an integrated chip it sets 3D Canvas's own client setting
//    « resolutionMultiplier » to 0.5, once, and remembers that it did (a user who sets it back keeps their choice).
// 3. Tokens at the map's scale (D-31). On a village scene whose grid is not 5 ft per square (the play-test village: 10 ft per
//    400 px hex), a new token is sized by the 5 ft square convention the systems use: a Medium creature (1 square)
//    is 5 ft, half a 10 ft hex. pf2e would resize it back from the creature's size, so its « link to actor size » is
//    turned off for that token only.

import { getVillage } from "./village.js";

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

/** D-29, once per client: render resolution 0.5 on an integrated chip. Returns what it found and did. */
export async function applyResolutionDefault({ force = false } = {}) {
  if (!game.modules.get(L3D)?.active) return { skipped: "no 3D Canvas" };
  const done = game.settings.get(MODULE_ID, "resolutionDefault");
  if (done?.at && !force) return { skipped: "already set once", ...done };
  const renderer = rendererText();
  const integrated = isIntegratedGPU(renderer);
  let applied = null;
  if (integrated) {
    applied = 0.5;
    await game.settings.set(L3D, "resolutionMultiplier", 0.5);
    // 3D Canvas applies this multiplier to Foundry's 2D renderer too (its canvasConfig hook at every start, and its
    // applyResolution on a change: pixi.resolution = 0.5 then pixi.resize; levels-3d-preview 10.6.10, read 2026-12-22).
    // Changed while a scene is drawn, that left the 2D map drawn at half size in the top-left of the screen until the
    // next start (W299 recorded run; at a start, canvasConfig sets it before the board exists). Once the 2D renderer has taken the new resolution (3D Canvas debounces it by
    // 50 ms), Foundry's own resize handler puts the board back in step.
    const target = (game.settings.get("core", "pixelRatioResolutionScaling") ? window.devicePixelRatio : 1) * 0.5;
    const t0 = performance.now();
    const settle = () => {
      if (canvas?.app?.renderer?.resolution === target) return window.dispatchEvent(new Event("resize"));
      if (performance.now() - t0 < 2000) requestAnimationFrame(settle);
    };
    requestAnimationFrame(settle);
  }
  const rec = { at: Date.now(), renderer, integrated, applied };
  await game.settings.set(MODULE_ID, "resolutionDefault", rec);
  if (applied) console.log(`${MODULE_ID} | 3D render resolution set to 0.5 for this computer (integrated graphics: ${renderer})`);
  return rec;
}

/** The chained wrap of 3D Canvas's open(): an automatic open of a voxel village waits while this client chose 2D. */
function guard3DOpen() {
  const L = game.Levels3DPreview;
  if (!L || L.__foundryrealmGuard) return !!L;
  const previous = L.open;
  L.open = function (...args) {
    if (view === "2d" && isVoxelVillage(canvas?.scene)) { console.log(`${MODULE_ID} | 2D map chosen on this computer: the voxel view stays closed`); return undefined; }
    return previous.apply(this, args);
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
