// FoundryRealm: entry point.
// Phase 2 (0.2.0): village hex maps, in village.js.
// Phase 1 (0.1.0): a realm map scene set from the GM's image, and GM pins on it that each create and open a linked scene.
// Core Foundry only (no dependency): a pin is a Note (canvas marker) + a JournalEntry (its record; its ownership
// decides whether players see the pin) + flags holding the link to its scene.
// APIs used (Foundry v14 build 371, read in the shipped client source and https://foundryvtt.com/api/ on 2026-12-16):
//   Hooks "init", "ready", "canvasReady", "getSceneControlButtons", "activateNote", "updateNote", "deleteNote",
//   "drawNotesLayer", "deactivateNotesLayer" (CanvasLayer#draw and InteractionLayer#deactivate call them);
//   Scene.create then Level#update for the background (v14 keeps it on the scene's first Level),
//   JournalEntry.create, Note via Scene#createEmbeddedDocuments, Scene#view, DialogV2, FilePicker,
//   foundry.canvas.loadTexture, canvas.canvasCoordinatesFromClient.
// One core method is wrapped, because no hook exists for a click on a layer: NotesLayer#_onClickLeft (the « Add pin »
// tool). Through libWrapper when it is active (https://github.com/ruipin/fvtt-lib-wrapper), else a chained wrap that
// calls whatever was there before (another module's wrap included).
import { registerVillage, getVillage, validateVillage, setVillageMap, getEstablishments, getHex, establishmentAt,
  createEstablishment, updateEstablishment, deleteEstablishment, toggleFootprintHex, setHexFields, setOutlinesShown,
  hexAtPoint, hexCenter, painter, applyTerrainMask, buildLayout, validateLayout, exportLayout, mapHexes, TERRAINS,
  setBuildingLevel, restoreBuildingLevel, revertBuildingLevel } from "./village.js";
import { registerVoxel, readVoxelManifest, voxelFreshness, placeVoxelScene, removeVoxelScene, voxelTiles, tileBox, swapVoxelChunks } from "./voxel.js";
import { layoutHash } from "./voxel-hash.js";
import { registerBuilding, requestBuild, buildQueue } from "./building.js";
import { registerView, toggleView, currentView, isIntegratedGPU, applyResolutionDefault, tokenScale, isVoxelVillage } from "./view.js";
import { registerBackgroundCap, backgroundCap, capLog } from "./background-cap.js";
import { registerCard, buildingCard, buildingAtPoint, cardData, voxelPointAt } from "./card.js";
import { registerRealm, createRealmScene, syncRealm, editRealm, undoRealm, exportRealmScene, importRealmText, importLocation, openPanel, getPanel, getRealm, isRealmScene, loadLibrary, lastResult, undoDepth, realmCore,
  setRealmFields, resizeTokens, enterScene, backScene, getNest, breadcrumb, newTileFromFile, requestNewTile, removeGmTile, watcherOnline, lastTile, lastImport, importLayoutScene, loadVerifier, resetLibrary, tileOfHex,
  openCell, convertPins, convertiblePins, recordInUse, cellLabel } from "./realm.js";

const MODULE_ID = "foundryrealm";
const PIN_TOOL = "foundryrealm-pin";
const PIN_ICON = "icons/svg/village.svg";
const OWN = () => CONST.DOCUMENT_OWNERSHIP_LEVELS;
const t = (key, data) => (data ? game.i18n.format(`FOUNDRYREALM.${key}`, data) : game.i18n.localize(`FOUNDRYREALM.${key}`));
const flag = (doc, key) => doc?.getFlag?.(MODULE_ID, key);

/* ---------------------------------------- Realm map ---------------------------------------- */

/** The realm map scene: the one the setting names, else the one flagged as realm map. */
function getRealmScene() {
  const id = game.settings.get(MODULE_ID, "realmSceneId");
  return game.scenes.get(id) ?? game.scenes.find((s) => flag(s, "role") === "realm") ?? null;
}

async function imageSize(src) {
  const tex = await foundry.canvas.loadTexture(src);
  if (!tex?.width) throw new Error(t("Error.ImageLoad", { src }));
  return { width: Math.round(tex.width), height: Math.round(tex.height) };
}

/**
 * Create the realm map scene from an image, or point the existing one at the new image (never a second scene).
 * @param {string} src  image path, as the FilePicker returns it
 * @returns {Promise<Scene>}
 */
async function setRealmMap(src) {
  if (!game.user.isGM) throw new Error(t("Error.GMOnly"));
  const { width, height } = await imageSize(src);
  let scene = getRealmScene();
  if (scene) {
    await scene.update({ width, height });
    await scene.firstLevel.update({ "background.src": src });
  } else {
    scene = await Scene.implementation.create({
      name: t("RealmMapName"),
      width, height, padding: 0,
      grid: { type: CONST.GRID_TYPES.GRIDLESS },
      tokenVision: false,
      navigation: true,
      ownership: { default: OWN().OBSERVER },
      flags: { [MODULE_ID]: { role: "realm" } },
    });
    await setBackground(scene, { src });
  }
  await game.settings.set(MODULE_ID, "realmSceneId", scene.id);
  return scene;
}

/* ---------------------------------------- Pins ---------------------------------------- */

async function pinFolder() {
  const name = t("PinFolder");
  return game.folders.find((f) => f.type === "JournalEntry" && flag(f, "role") === "pins")
    ?? Folder.implementation.create({ name, type: "JournalEntry", flags: { [MODULE_ID]: { role: "pins" } } });
}

/** Scene data for a pin's linked scene: the GM's image, or a blank hex grid ready for a FoundryRealm map. */
async function linkedSceneData({ name, img, parentId, visible }) {
  const base = {
    name, navigation: false, padding: 0, tokenVision: false,
    ownership: { default: visible ? OWN().OBSERVER : OWN().NONE },
    flags: { [MODULE_ID]: { role: "pin-scene", parentSceneId: parentId } },
  };
  if (img) {
    const { width, height } = await imageSize(img);
    return { ...base, width, height, grid: { type: CONST.GRID_TYPES.GRIDLESS } };
  }
  return { ...base, width: 3000, height: 2000, grid: { type: CONST.GRID_TYPES.HEXODDR, size: 100 } };
}

/**
 * Set a scene's background on its first Level. In v14 the background lives on the Level; a top-level
 * `background` in Scene.create data is dropped by the schema before Scene#_preCreate sees it (tested in 14.371).
 */
async function setBackground(scene, { src, color }) {
  const delta = {};
  if (src) delta["background.src"] = src;
  if (color) delta["background.color"] = color;
  await scene.firstLevel.update(delta);
}

/**
 * Add a pin on a scene: creates the linked scene, the pin's journal record and the Note, and links them.
 * @param {object} data
 * @param {string} data.name
 * @param {number} data.x            canvas position on the parent scene
 * @param {number} data.y
 * @param {string} [data.img]        image for the linked scene; empty = blank hex scene
 * @param {boolean} [data.visible]   seen by players (default false: the GM reveals it when ready)
 * @param {Scene} [data.parent]      the scene the pin sits on (default: the viewed scene)
 * @returns {Promise<NoteDocument>}
 */
async function createPin({ name, x, y, img = "", visible = false, parent = canvas.scene }) {
  if (!game.user.isGM) throw new Error(t("Error.GMOnly"));
  name = String(name ?? "").trim();
  if (!name) throw new Error(t("Error.NoName"));
  if (!parent) throw new Error(t("Error.NoScene"));
  const sceneData = await linkedSceneData({ name, img, parentId: parent.id, visible }); // fails before anything exists
  let scene, entry, note;
  try {
    scene = await Scene.implementation.create(sceneData);
    await setBackground(scene, img ? { src: img } : { color: "#3b4a2f" });
    const folder = await pinFolder();
    entry = await JournalEntry.implementation.create({
      name, folder: folder.id,
      ownership: { default: visible ? OWN().OBSERVER : OWN().NONE },
      pages: [{ name, type: "text", text: { content: `<p>@UUID[${scene.uuid}]{${name}}</p>` } }],
      flags: { [MODULE_ID]: { role: "pin", sceneId: scene.id } },
    });
    [note] = await parent.createEmbeddedDocuments("Note", [{
      entryId: entry.id, x: Math.round(x), y: Math.round(y), text: name, global: true,
      texture: { src: PIN_ICON }, iconSize: 48, fontSize: 28,
      flags: { [MODULE_ID]: { pin: true, sceneId: scene.id } },
    }]);
    await scene.setFlag(MODULE_ID, "pinNoteId", note.id);
    return note;
  } catch (err) {
    // No half-made pin: remove what this call created, then report the failure.
    for (const doc of [note, entry, scene]) if (doc) await doc.delete().catch(() => null); // already gone: ignored
    throw err;
  }
}

/** Every pin on a scene (default: the realm map). */
function getPins(scene = getRealmScene()) {
  return scene ? scene.notes.filter((n) => flag(n, "pin")) : [];
}

function pinParts(note) {
  return { note, entry: note.entry, scene: game.scenes.get(flag(note, "sceneId")) ?? null };
}

async function renamePin(note, name) {
  name = String(name ?? "").trim();
  if (!name) throw new Error(t("Error.NoName"));
  // Renamed here, awaited, so the promise resolves once note, record and scene carry the name (the updateNote hook
  // skips this update; it still syncs a rename made through core's Note configuration).
  await note.update({ text: name }, { [MODULE_ID]: { synced: true } });
  await syncPinName(note);
}

async function syncPinName(note) {
  const { entry, scene } = pinParts(note);
  const name = note.text;
  if (entry && entry.name !== name) {
    await entry.update({ name });
    const page = entry.pages.contents[0];
    if (page && scene) await page.update({ name, "text.content": `<p>@UUID[${scene.uuid}]{${name}}</p>` });
  }
  if (scene && scene.name !== name) await scene.update({ name });
}

function isPinVisible(note) {
  return (note.entry?.ownership?.default ?? OWN().NONE) >= OWN().OBSERVER;
}

/** Show or hide a pin from players: its record and its scene follow the same ownership. */
async function setPinVisible(note, visible) {
  const level = visible ? OWN().OBSERVER : OWN().NONE;
  const { entry, scene } = pinParts(note);
  if (entry) await entry.update({ "ownership.default": level });
  if (scene) await scene.update({ "ownership.default": level });
}

/** Delete a pin. Its scene is kept unless deleteScene is true. */
async function deletePin(note, { deleteScene = false } = {}) {
  const { scene } = pinParts(note);
  await note.delete(); // the deleteNote hook removes the pin's journal record
  if (deleteScene && scene) await scene.delete();
}

/** Open a pin's scene for the current user. */
async function openPin(note) {
  const { scene } = pinParts(note);
  if (!scene) return ui.notifications.warn(t("Warn.SceneMissing", { name: note.text }));
  if (!game.user.isGM && !scene.testUserPermission(game.user, "LIMITED")) {
    return ui.notifications.warn(t("Warn.NoAccess", { name: note.text }));
  }
  return scene.view();
}

/* ---------------------------------------- GM dialogs ---------------------------------------- */

const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

async function pickImage(current = "") {
  return new Promise((resolve) => {
    const FP = foundry.applications.apps.FilePicker.implementation;
    new FP({ type: "image", current, callback: (path) => resolve(path) }).render(true);
  });
}

async function setRealmMapDialog() {
  const src = await pickImage(getRealmScene()?.firstLevel?.background?.src ?? "");
  if (!src) return;
  const scene = await setRealmMap(src);
  ui.notifications.info(t("Info.RealmSet", { name: scene.name }));
  await scene.view();
}

async function pinDialog({ x, y }) {
  const content = `
    <div class="form-group"><label>${t("Dialog.Name")}</label>
      <input type="text" name="name" required autofocus></div>
    <div class="form-group"><label>${t("Dialog.Image")}</label>
      <div class="form-fields"><input type="text" name="img" placeholder="${t("Dialog.ImageHint")}">
      <button type="button" data-fr-pick><i class="fa-solid fa-file-image"></i></button></div></div>
    <p class="hint">${t("Dialog.ImageNote")}</p>
    <div class="form-group"><label>${t("Dialog.Visible")}</label><input type="checkbox" name="visible"></div>`;
  const data = await foundry.applications.api.DialogV2.input({
    window: { title: t("Dialog.AddPin") }, content,
    render: (_event, dialog) => {
      dialog.element.querySelector("[data-fr-pick]")?.addEventListener("click", async () => {
        const input = dialog.element.querySelector("input[name=img]");
        const path = await pickImage(input.value);
        if (path) input.value = path;
      });
    },
  });
  if (!data?.name?.trim()) return null;
  const note = await createPin({ name: data.name, img: data.img, visible: !!data.visible, x, y });
  ui.notifications.info(t("Info.PinAdded", { name: note.text }));
  return note;
}

async function managePinsDialog() {
  const scene = canvas.scene;
  const pins = scene ? getPins(scene) : [];
  const rows = pins.map((n) => `<tr data-note="${n.id}"><td>${esc(n.text)}</td>
      <td>${flag(n, "converted") ? t("Manage.Converted") : isPinVisible(n) ? t("Manage.Shown") : t("Manage.Hidden")}</td>
      <td class="fr-actions">
        <button type="button" data-act="open" title="${t("Manage.Open")}"><i class="fa-solid fa-door-open"></i></button>
        <button type="button" data-act="rename" title="${t("Manage.Rename")}"><i class="fa-solid fa-pen"></i></button>
        <button type="button" data-act="toggle" title="${t("Manage.Toggle")}"><i class="fa-solid fa-eye"></i></button>
        ${flag(n, "converted") ? `<button type="button" data-act="restore" title="${t("Manage.Restore")}"><i class="fa-solid fa-rotate-left"></i></button>` : ""}
        <button type="button" data-act="delete" title="${t("Manage.Delete")}"><i class="fa-solid fa-trash"></i></button>
      </td></tr>`).join("");
  const content = pins.length
    ? `<table class="foundryrealm-pins"><thead><tr><th>${t("Dialog.Name")}</th><th>${t("Manage.Players")}</th><th></th></tr></thead><tbody>${rows}</tbody></table>`
    : `<p>${t("Manage.None")}</p>`;
  const { DialogV2 } = foundry.applications.api;
  const dlg = new DialogV2({
    window: { title: t("Manage.Title", { scene: scene?.name ?? "" }) }, // the frame sets it as text (innerText)
    content, buttons: [{ action: "close", label: t("Manage.Close"), default: true }],
  });
  await dlg.render({ force: true });
  dlg.element.querySelectorAll("tr[data-note] button").forEach((b) => b.addEventListener("click", async () => {
    const note = scene.notes.get(b.closest("tr").dataset.note);
    if (!note) return;
    const act = b.dataset.act;
    if (act === "open") { await dlg.close(); return openPin(note); }
    if (act === "rename") {
      const r = await DialogV2.input({ window: { title: t("Manage.Rename") },
        content: `<input type="text" name="name" value="${esc(note.text)}" autofocus>` });
      if (r?.name) await renamePin(note, r.name);
    } else if (act === "toggle") {
      await setPinVisible(note, !isPinVisible(note));
    } else if (act === "restore") {
      await note.unsetFlag(MODULE_ID, "converted"); // the pin shows again; the tile stays
    } else if (act === "delete") {
      const choice = await DialogV2.wait({ window: { title: t("Manage.Delete") },
        content: `<p>${t("Manage.DeleteAsk", { name: esc(note.text) })}</p>`,
        buttons: [{ action: "keep", label: t("Manage.DeleteKeep"), default: true },
          { action: "both", label: t("Manage.DeleteBoth") }, { action: "cancel", label: t("Manage.Cancel") }] });
      if (choice === "keep" || choice === "both") await deletePin(note, { deleteScene: choice === "both" });
    }
    await dlg.close();
    return managePinsDialog();
  }));
}

/** Keep the Notes layer's objects shown and interactive on a scene that has pins. */
function showPins(layer = canvas.notes) {
  if (!layer?.objects || !canvas.scene || !getPins(canvas.scene).length) return;
  layer.objects.visible = true;
  layer.interactiveChildren = true;
}

/**
 * Wrap a core method: through libWrapper when it is active, else a chained wrap (the previous function, whoever set
 * it, is kept and called). fn receives (wrapped, ...args) in both cases, as libWrapper's MIXED type does.
 * @param {string} target  libWrapper target path, e.g. "foundry.canvas.layers.NotesLayer.prototype._onClickLeft"
 */
function wrapCore(target, fn) {
  if (globalThis.libWrapper) return globalThis.libWrapper.register(MODULE_ID, target, fn, "MIXED");
  const parts = target.split(".");
  const name = parts.pop();
  const owner = parts.reduce((o, k) => o?.[k], globalThis);
  if (typeof owner?.[name] !== "function") throw new Error(`${MODULE_ID} | cannot wrap ${target}`);
  const previous = owner[name];
  owner[name] = function (...args) { return fn.call(this, previous.bind(this), ...args); };
}

/* ------------------------- The first double-click on a pin after a page load ------------------------- */
// Foundry unlocks audio on the page's first gesture (AudioHelper#onFirstGesture builds three AudioContexts in the
// pointerdown listener: 1.4–2.1 s on the test PC, W265). PIXI stamps each pointer event with the time it is handled
// (performance.now()), and core compares those stamps to the 250 ms double-click window, so the first double-click of
// a page load reads as two slow clicks and core never activates the pin. The browser's own event.timeStamp is the
// time of the input itself: two presses on a pin within the window by that clock activate it, once, when core
// activated no note for that press.
let lastPress = null;
let lastCoreActivation = 0;

/** The visible pin whose icon is under the pointer, by core's own hit area (the ControlIcon's square). */
function pinAt(clientX, clientY) {
  if (!canvas.ready) return null;
  const view = canvas.app.view.getBoundingClientRect();
  const global = new PIXI.Point(clientX - view.left, clientY - view.top);
  return canvas.notes?.placeables.find((n) => {
    const icon = n.controlIcon;
    if (!n.visible || !icon?.worldVisible || !icon.hitArea || !flag(n.document, "pin")) return false;
    const local = icon.toLocal(global);
    return icon.hitArea.contains(local.x, local.y);
  }) ?? null;
}

function onCanvasPointerDown(event) {
  if (event.button !== 0) return;
  const MIM = foundry.canvas.interaction.MouseInteractionManager;
  const press = { at: event.timeStamp, x: event.clientX, y: event.clientY, handled: performance.now() };
  const prev = lastPress;
  lastPress = press;
  if (!prev || (press.at - prev.at) > MIM.DOUBLE_CLICK_TIME_MS
    || Math.hypot(press.x - prev.x, press.y - prev.y) > MIM.DOUBLE_CLICK_DISTANCE_PX) return;
  lastPress = null; // a third press starts a new pair
  const note = pinAt(press.x, press.y);
  if (!note) return;
  // Core handles this same press right after this listener. When it activated no note at all, activate the pin the
  // way core does (Note#_onClickLeft2): through the activateNote hook, so other modules' hooks (a veto too) still run.
  setTimeout(() => {
    if (lastCoreActivation >= press.handled || !note.document?.parent) return;
    Hooks.call("activateNote", note, {});
  }, 50);
}

/* ---------------------------------------- Hooks ---------------------------------------- */

registerVillage(); // phase 2: the village layer, its scene controls and hooks (village.js)
registerVoxel(); // phase 3: « Build voxel scene » in the village tools, after them (voxel.js)
registerBuilding(); // phase 4: the GM sees each « Describe / rebuild » request's progress (building.js)
registerView(); // phase 5: voxels or 2D per client, render resolution 0.5 on integrated graphics, tokens at the map's scale (view.js)
registerRealm(); // phase 5d: FoundryRealm scenes, the GM's editor panel, building in the browser (realm.js)
registerBackgroundCap(); // D-41: each computer caps the background picture it loads for FoundryRealm and village scenes (background-cap.js)
registerCard(); // phase 5: a double-click on a building opens its card, in 2D and in voxels (card.js)

Hooks.once("init", () => {
  game.settings.register(MODULE_ID, "realmSceneId", { scope: "world", config: false, type: String, default: "" });
  // The « Add pin » tool: a left click on the Notes layer opens the pin dialog at that point.
  wrapCore("foundry.canvas.layers.NotesLayer.prototype._onClickLeft", async function (wrapped, event) {
    if (game.activeTool !== PIN_TOOL || !game.user.isGM) return wrapped(event);
    const p = event.getLocalPosition(canvas.stage);
    try { await pinDialog({ x: p.x, y: p.y }); } catch (err) { ui.notifications.error(err.message); console.error(err); }
  });
  const version = game.modules.get(MODULE_ID)?.version ?? "?";
  const via = globalThis.libWrapper ? "libWrapper" : "chained wrap";
  console.log(`${MODULE_ID} | init | module ${version} | Foundry ${game.version} | system ${game.system.id} ${game.system.version} | wrap: ${via}`);
});

// Core shows notes outside the Notes layer only when each user's « display notes » toggle is on (off by default):
// on a scene that holds FoundryRealm pins, the pins stay shown and clickable for everyone. Core sets the layer's
// visibility in NotesLayer#_draw and #_deactivate, then calls these hooks (layers/notes.mjs, base/canvas-layer.mjs,
// base/interaction-layer.mjs, 14.371).
Hooks.on("drawNotesLayer", (layer) => showPins(layer));
Hooks.on("deactivateNotesLayer", (layer) => showPins(layer));

// The real-time double-click on pins (above): one listener on the canvas element, which lives for the whole session.
Hooks.once("canvasReady", () => {
  canvas.app.view.addEventListener("pointerdown", onCanvasPointerDown, { capture: true });
});

Hooks.on("getSceneControlButtons", (controls) => {
  const notes = controls.notes;
  if (!notes || !game.user.isGM) return;
  const n = Object.keys(notes.tools).length;
  notes.tools.foundryrealmRealm = { name: "foundryrealmRealm", order: n + 1, title: "FOUNDRYREALM.Tool.SetRealm",
    icon: "fa-solid fa-map", button: true, visible: true,
    onChange: () => setRealmMapDialog().catch((e) => ui.notifications.error(e.message)) };
  notes.tools[PIN_TOOL] = { name: PIN_TOOL, order: n + 2, title: "FOUNDRYREALM.Tool.AddPin",
    icon: "fa-solid fa-map-location-dot", interaction: true, visible: true };
  notes.tools.foundryrealmManage = { name: "foundryrealmManage", order: n + 3, title: "FOUNDRYREALM.Tool.Manage",
    icon: "fa-solid fa-list-check", button: true, visible: true,
    onChange: () => managePinsDialog().catch((e) => ui.notifications.error(e.message)) };
});

// A double-click on a pin opens its scene instead of its journal record.
Hooks.on("activateNote", (note) => {
  lastCoreActivation = performance.now();
  if (!flag(note.document, "pin")) return true;
  openPin(note.document);
  return false;
});

// The first pin added to the viewed scene shows the layer at once (for every connected user).
Hooks.on("createNote", (note) => { if (flag(note, "pin") && note.parent === canvas.scene) showPins(); });

// Core's « display notes » toggle hides notes outside their layer; on a scene with pins they stay shown
// (core's onChange runs before this hook: helpers/client-settings.mjs, 14.371).
Hooks.on("clientSettingChanged", (key) => { if (key === "core.notesDisplayToggle" && canvas.ready) showPins(); });

// A scene deleted with its pins (from the Scenes list) takes their journal records with it; their scenes are kept.
Hooks.on("deleteScene", (scene, _options, userId) => {
  if (userId !== game.user.id) return;
  for (const note of scene.notes) {
    if (!flag(note, "pin")) continue;
    const entry = game.journal.get(note.entryId);
    if (entry && flag(entry, "role") === "pin" && !recordInUse(entry)) entry.delete().catch((e) => console.error(`${MODULE_ID} |`, e));
  }
  if (game.settings.get(MODULE_ID, "realmSceneId") === scene.id) game.settings.set(MODULE_ID, "realmSceneId", "");
});

// A pin renamed through the core Note configuration renames its record and its scene too.
Hooks.on("updateNote", (note, changes, options, userId) => {
  if (userId !== game.user.id || !flag(note, "pin") || !("text" in changes) || options?.[MODULE_ID]?.synced) return;
  syncPinName(note).catch((e) => console.error(`${MODULE_ID} |`, e));
});

// A pin deleted by any means (Delete key, our dialog) loses its journal record; its scene is kept. A record that a place
// of a realm map opens stays (« Convert pins » gave it to the tile, D-46.2).
Hooks.on("deleteNote", (note, _options, userId) => {
  if (userId !== game.user.id || !flag(note, "pin")) return;
  const entry = game.journal.get(note.entryId);
  if (entry && flag(entry, "role") === "pin" && !recordInUse(entry)) entry.delete().catch((e) => console.error(`${MODULE_ID} |`, e));
});

Hooks.once("ready", () => {
  game.modules.get(MODULE_ID).api = { setRealmMap, getRealmScene, createPin, getPins, renamePin, setPinVisible,
    isPinVisible, deletePin, openPin,
    // D-41: the background picture cap of this computer (background-cap.js)
    backgroundCap, capLog,
    // Phase 2 (0.2.0): village hex maps (village.js).
    setVillageMap, getVillage, validateVillage, getEstablishments, getHex, establishmentAt, createEstablishment,
    updateEstablishment, deleteEstablishment, toggleFootprintHex, setHexFields, setOutlinesShown, hexAtPoint, hexCenter,
    painter, applyTerrainMask, buildLayout, validateLayout, exportLayout, mapHexes, TERRAINS,
    // Phase 5d part 1: FoundryRealm scenes and the GM's editor (realm.js, realm-core.js; the generator in voxel-core/).
    realm: { createRealmScene, syncRealm, editRealm, undoRealm, exportRealmScene, importRealmText, importLocation, openPanel, getPanel, getRealm, isRealmScene, loadLibrary, lastResult, undoDepth, core: realmCore,
      // Phase 5d part 2 (D-40): level, character size and voxel toggle; enter / back; New tile; import a layout scene.
      setRealmFields, resizeTokens, enterScene, backScene, getNest, breadcrumb, newTileFromFile, requestNewTile, removeGmTile, watcherOnline, lastTile, lastImport, importLayoutScene, loadVerifier, resetLibrary, tileOfHex,
      // Phase 5f (D-46): a place opens its scene; phase 1 pins become places.
      openCell, convertPins, convertiblePins, cellLabel },
    // Phase 3 (0.3.0): voxel scenes through 3D Canvas (voxel.js).
    readVoxelManifest, voxelFreshness, placeVoxelScene, removeVoxelScene, voxelTiles, tileBox, layoutHash,
    // Phase 4: buildings from the GM's description (building.js; the generator is the local watcher, voxel/foundry/watch.mjs).
    requestBuild, buildQueue, setBuildingLevel, restoreBuildingLevel, revertBuildingLevel, swapVoxelChunks,
    // Phase 5: how each client sees a voxel village (view.js).
    toggleView, currentView, isIntegratedGPU, applyResolutionDefault, tokenScale, isVoxelVillage,
    buildingCard, buildingAtPoint, cardData, voxelPointAt };
  console.log(`${MODULE_ID} | ready | user ${game.user.name} | GM ${game.user.isGM}`);
});
