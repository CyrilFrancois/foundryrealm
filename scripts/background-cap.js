// FoundryRealm (D-41.2.1): the background picture of a FoundryRealm or village scene, capped per computer.
//
// A player's browser keeps the scene's background decoded twice (once in the page, once on the graphics chip); on a
// 12000 × 8000 village that is the biggest single picture it holds. Each computer chooses the largest side it loads
// (« Background picture size », a client setting): the picture is decoded once, scaled down in the browser, and only
// the small copy is kept. Foundry draws the background stretched over the scene's rectangle whatever its pixel size
// (PrimaryCanvasGroup #drawLevelTexture → mesh.resize to sceneRect, 14.371), so the map stays in place, only softer.
// « Automatic » means 4096 px (background-size.js) on an integrated graphics chip (it shares the PC's memory; the D-29 detection) and the
// full picture on a graphics card.
// Mechanism: a PIXI Assets load parser (the same extension point Foundry's own KTX2 loader uses, client/canvas/
// ktx2-parser.mjs), registered at init, ahead of PIXI's image loader, matching only those scenes' background paths.
// No core method is wrapped (D-17). Other pictures load as before; PIXI caches by path, so a picture that another
// scene shares with a FoundryRealm or village scene loads capped there too (W315 review).

import { isIntegratedGPU } from "./view.js";

import { CAP_CHOICES, capFor, cappedSize } from "./background-size.js";

const MODULE_ID = "foundryrealm";
let integrated = null; // read once

function detectIntegrated() {
  if (integrated !== null) return integrated;
  try {
    const gl = document.createElement("canvas").getContext("webgl2") ?? document.createElement("canvas").getContext("webgl");
    const ext = gl?.getExtension("WEBGL_debug_renderer_info");
    const text = gl ? (ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER)) : "";
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    integrated = isIntegratedGPU(String(text ?? "")) === true;
  } catch { integrated = false; }
  return integrated;
}

/** The largest side this computer loads for a capped background, in px (0: no cap). */
export function backgroundCap(value = game.settings.get(MODULE_ID, "backgroundMaxSide")) {
  return capFor(value, String(value ?? "auto") === "auto" ? detectIntegrated() : false);
}

const norm = (u) => { try { return decodeURIComponent(new URL(u, window.location.href).pathname).replace(/^\/+/, ""); } catch { return String(u ?? "").replace(/^\/+/, ""); } };

/** The background paths of every FoundryRealm or village scene of this world (normalised, no leading slash). */
function cappedPaths() {
  const out = new Set();
  for (const s of game.scenes ?? []) {
    const f = s.flags?.[MODULE_ID];
    if (!f?.realm && !f?.village) continue;
    for (const l of s.levels ?? []) if (l.background?.src) out.add(norm(l.background.src));
    if (s.background?.src) out.add(norm(s.background.src));
  }
  return out;
}

/** What the last capped loads did (tests and the report read it). */
export const capLog = [];

const parser = {
  // above High: PIXI's own image loader (loadTextures) is High too and listed first, so at High it took every picture
  // (W315 probe: the parser was registered and matched, and never ran)
  extension: { type: PIXI.ExtensionType.LoadParser, priority: PIXI.LoaderParserPriority.High + 1 },
  name: "foundryrealmBackgroundCap",
  test: (url) => {
    try { return !!game.settings && backgroundCap() > 0 && cappedPaths().has(norm(url)); } catch { return false; }
  },
  load: async (url, asset, loader) => {
    const cap = backgroundCap();
    const res = await fetch(url);
    if (!res.ok) throw new Error(`${MODULE_ID} | background ${url}: HTTP ${res.status}`);
    const full = await createImageBitmap(await res.blob());
    const size = cappedSize(full.width, full.height, cap);
    const from = [full.width, full.height];
    let bmp = full;
    if (size.scaled) {
      try { bmp = await createImageBitmap(full, { resizeWidth: size.width, resizeHeight: size.height, resizeQuality: "high" }); }
      finally { full.close(); }
    }
    capLog.push({ src: norm(url), cap, from, to: [bmp.width, bmp.height], scaled: size.scaled, at: Date.now() });
    const base = new PIXI.BaseTexture(new PIXI.ImageBitmapResource(bmp, { ownsImageBitmap: true }), { resolution: 1, ...(asset?.data ?? {}) });
    return PIXI.createTexture(base, loader, url);
  },
  unload: (texture) => texture.destroy(true),
};

export function registerBackgroundCap() {
  Hooks.once("init", () => {
    game.settings.register(MODULE_ID, "backgroundMaxSide", {
      name: "FOUNDRYREALM.Background.Setting.Name", hint: "FOUNDRYREALM.Background.Setting.Hint",
      scope: "client", config: true, type: String, default: "auto", requiresReload: true,
      choices: Object.fromEntries(CAP_CHOICES.map((c) => [c, `FOUNDRYREALM.Background.Setting.${c}`])),
    });
    PIXI.extensions.add(parser);
  });
}
