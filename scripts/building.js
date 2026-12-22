// FoundryRealm phase 4: buildings generated from the GM's description, and tiles that evolve.
//
// The GM writes a description on an establishment (« Describe / rebuild »). The module stores the description and a
// request in the scene's flags (flags.foundryrealm.buildQueue[<establishment id>]). A local watcher on the GM's
// computer (FoundryRealm/voxel/foundry/watch.mjs, started by scripts/test-server.sh) picks the request up, asks Claude
// for the building in a parts language, checks and compiles it into voxel tiles, stores it as the establishment's next
// level (setBuildingLevel), rebuilds the changed tiles and their neighbours, and swaps the 3D models in place
// (swapVoxelChunks). « Restore » goes back to level n − 1 and asks the watcher to rebuild from that level's parts
// (no Claude call). « Paste a building file » (phase 5b) takes a building any chat model wrote from the prompt kit;
// the watcher gates it the same way. This module holds no generator and no key: without the watcher a request waits.

import { restoreBuildingLevel, updateEstablishment } from "./village.js";

const MODULE_ID = "foundryrealm";
const t = (k, data) => (data ? game.i18n.format(`FOUNDRYREALM.Building.${k}`, data) : game.i18n.localize(`FOUNDRYREALM.Building.${k}`));
const esc = (s) => foundry.utils.escapeHTML?.(String(s ?? "")) ?? String(s ?? "");

export const buildQueue = (scene) => scene?.getFlag(MODULE_ID, "buildQueue") ?? {};
/** A request the watcher has not finished: the establishment's levels must not move under it. */
export const buildBusy = (scene, id) => ["pending", "generating", "placing"].includes(buildQueue(scene)[id]?.status);

/** Queue a request for the local watcher: kind « describe » (Claude generates) or « restore » (rebuild from parts). */
export async function requestBuild(scene, id, { kind = "describe", description = "", file, form } = {}) {
  if (!game.user.isGM) throw new Error("GM only");
  if (buildBusy(scene, id)) throw new Error(t("Busy"));
  const req = { kind, description: String(description).trim(), status: "pending", at: Date.now(), by: game.user.id,
    ...(file !== undefined ? { file: String(file) } : {}), ...(form ? { form } : {}) };
  // a new request replaces the last one whole: Foundry merges flag objects, so the old keys (error, verdict, file) go first
  await scene.update({ [`flags.${MODULE_ID}.buildQueue.-=${id}`]: null });
  await scene.update({ [`flags.${MODULE_ID}.buildQueue.${id}`]: req });
  return req;
}

/** « Describe / rebuild »: the GM's words become the building. */
export async function describeBuildingDialog(scene, e) {
  const r = await foundry.applications.api.DialogV2.input({
    window: { title: t("DescribeTitle", { name: e.name }) },
    content: `<p class="hint">${t("DescribeHint")}</p>
      <div class="form-group stacked"><textarea name="description" rows="4" autofocus>${esc(e.description)}</textarea></div>`,
  });
  const d = r?.description?.trim();
  if (!d) return null;
  await updateEstablishment(scene, e.id, { description: d });
  await requestBuild(scene, e.id, { kind: "describe", description: d });
  ui.notifications.info(t("Queued", { name: e.name }));
  return d;
}

/**
 * Phase 5b (D-36): « Paste a building file ». Any chat model can write the building, free ones included: the GM asks
 * the watcher for the prompt (the kit plus this establishment's site), pastes it into the model, and pastes the
 * model's answer back here. The watcher runs the same gates as a generated building, with no model call, and stores
 * it as the next level (Restore keeps working); a refusal comes back as numbered errors to paste to the model.
 */
export async function pasteBuildingDialog(scene, e) {
  const { DialogV2 } = foundry.applications.api;
  const r = await DialogV2.wait({
    window: { title: t("PasteTitle", { name: e.name }) },
    content: `<p class="hint">${t("PasteHint")}</p>
      <div class="form-group"><label>${t("PasteForm")}</label><select name="form">
        <option value="parts">${t("FormParts")}</option><option value="matrix">${t("FormMatrix")}</option></select></div>
      <div class="form-group stacked"><label>${t("PasteDescription")}</label><textarea name="description" rows="2">${esc(e.description)}</textarea></div>
      <div class="form-group stacked"><label>${t("PasteFile")}</label><textarea name="file" rows="8" placeholder="{ &quot;format&quot;: &quot;foundryrealm.building&quot;, … }"></textarea></div>`,
    buttons: [
      { action: "prompt", label: t("GetPrompt"), icon: "fa-solid fa-copy", callback: (ev, btn) => ({ act: "prompt", ...Object.fromEntries(new FormData(btn.form)) }) },
      { action: "paste", label: t("PasteBuild"), icon: "fa-solid fa-cubes", default: true, callback: (ev, btn) => ({ act: "paste", ...Object.fromEntries(new FormData(btn.form)) }) },
    ],
    rejectClose: false,
  });
  if (!r || typeof r !== "object") return null;
  const d = String(r.description ?? "").trim();
  if (r.act === "prompt") {
    if (!d) { ui.notifications.warn(t("NeedDescription")); return null; }
    await requestBuild(scene, e.id, { kind: "prompt", description: d, form: r.form });
    ui.notifications.info(t("PromptQueued", { name: e.name }));
    return "prompt";
  }
  if (!String(r.file ?? "").trim()) { ui.notifications.warn(t("NeedFile")); return null; }
  if (d) await updateEstablishment(scene, e.id, { description: d });
  await requestBuild(scene, e.id, { kind: "paste", description: d, file: r.file });
  ui.notifications.info(t("Queued", { name: e.name }));
  return "paste";
}

/** The prompt the watcher wrote (or a refused file's verdict), shown for the GM to copy into any chat model. */
async function showPrompt(name, text, kind = "Prompt") {
  const { DialogV2 } = foundry.applications.api;
  const dlg = new DialogV2({ window: { title: t(`${kind}Title`, { name }) },
    content: `<p class="hint">${t(`${kind}Hint`)}</p><textarea name="prompt" rows="16" readonly style="font-family:monospace;font-size:11px">${esc(text)}</textarea>`,
    buttons: [{ action: "copy", label: t("Copy"), icon: "fa-solid fa-copy", default: true,
      callback: async () => { await game.clipboard.copyPlainText(text); ui.notifications.info(t("Copied")); } }] });
  await dlg.render({ force: true });
  return dlg;
}

/** « Restore »: back to the previous level, rebuilt from its own parts. */
export async function restoreBuildingDialog(scene, e) {
  const ok = await foundry.applications.api.DialogV2.confirm({ window: { title: t("RestoreTitle", { name: e.name }) },
    content: `<p>${t("RestoreAsk", { name: esc(e.name), from: e.level, to: e.level - 1 })}</p>` });
  if (!ok) return null;
  // checked before the level moves: a restore under a running build would let that build overwrite level n
  if (buildBusy(scene, e.id)) { ui.notifications.warn(t("Busy")); return null; }
  const lvl = await restoreBuildingLevel(scene, e.id);
  await requestBuild(scene, e.id, { kind: "restore" });
  ui.notifications.info(t("Queued", { name: e.name }));
  return lvl;
}

/** The GM sees each request's progress and result where they work. */
export function registerBuilding() {
  const seen = new Map();
  Hooks.on("updateScene", (scene, change) => {
    if (!game.user.isGM) return;
    const q = change?.flags?.[MODULE_ID]?.buildQueue;
    if (!q) return;
    for (const [id, diff] of Object.entries(q)) {
      if (!diff || typeof diff !== "object" || !diff.status) continue;
      // the hook gets only the changed keys: read the whole request (its kind, verdict, prompt) from the scene
      const req = { ...diff, ...(buildQueue(scene)[id] ?? {}) };
      const k = `${scene.id}:${id}:${req.at}:${req.status}`;
      if (seen.has(k)) continue;
      seen.set(k, true);
      const name = scene.getFlag(MODULE_ID, "village")?.establishments?.find((x) => x.id === id)?.name ?? id;
      if (req.status === "generating") ui.notifications.info(t("Generating", { name }));
      else if (req.status === "placing") ui.notifications.info(t("Placing", { name }));
      else if (req.status === "done" && req.kind === "prompt" && req.result?.prompt) showPrompt(name, req.result.prompt);
      else if (req.status === "done" && req.result?.unchanged) ui.notifications.info(t("Unchanged", { name, level: req.result.level }));
      else if (req.status === "done") ui.notifications.info(t("Done", { name, level: req.result?.level ?? "?", s: Math.round((req.result?.ms ?? 0) / 1000) }));
      else if (req.status === "failed") {
        ui.notifications.error(t("Failed", { name, error: req.error ?? "?" }));
        if (req.kind === "paste" && req.verdict) showPrompt(name, req.verdict, "Verdict");
      }
    }
  });
}
