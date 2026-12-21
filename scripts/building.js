// FoundryRealm phase 4: buildings generated from the GM's description, and tiles that evolve.
//
// The GM writes a description on an establishment (« Describe / rebuild »). The module stores the description and a
// request in the scene's flags (flags.foundryrealm.buildQueue[<establishment id>]). A local watcher on the GM's
// computer (FoundryRealm/voxel/foundry/watch.mjs, started by scripts/test-server.sh) picks the request up, asks Claude
// for the building in a parts language, checks and compiles it into voxel tiles, stores it as the establishment's next
// level (setBuildingLevel), rebuilds the changed tiles and their neighbours, and swaps the 3D models in place
// (swapVoxelChunks). « Restore » goes back to level n − 1 and asks the watcher to rebuild from that level's parts
// (no Claude call). This module holds no generator and no key: without the watcher a request simply waits.

import { restoreBuildingLevel, updateEstablishment } from "./village.js";

const MODULE_ID = "foundryrealm";
const t = (k, data) => (data ? game.i18n.format(`FOUNDRYREALM.Building.${k}`, data) : game.i18n.localize(`FOUNDRYREALM.Building.${k}`));
const esc = (s) => foundry.utils.escapeHTML?.(String(s ?? "")) ?? String(s ?? "");

export const buildQueue = (scene) => scene?.getFlag(MODULE_ID, "buildQueue") ?? {};
/** A request the watcher has not finished: the establishment's levels must not move under it. */
export const buildBusy = (scene, id) => ["pending", "generating", "placing"].includes(buildQueue(scene)[id]?.status);

/** Queue a request for the local watcher: kind « describe » (Claude generates) or « restore » (rebuild from parts). */
export async function requestBuild(scene, id, { kind = "describe", description = "" } = {}) {
  if (!game.user.isGM) throw new Error("GM only");
  if (buildBusy(scene, id)) throw new Error(t("Busy"));
  const req = { kind, description: String(description).trim(), status: "pending", at: Date.now(), by: game.user.id };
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
    for (const [id, req] of Object.entries(q)) {
      if (!req || typeof req !== "object" || !req.status) continue;
      const k = `${scene.id}:${id}:${req.at}:${req.status}`;
      if (seen.has(k)) continue;
      seen.set(k, true);
      const name = scene.getFlag(MODULE_ID, "village")?.establishments?.find((x) => x.id === id)?.name ?? id;
      if (req.status === "generating") ui.notifications.info(t("Generating", { name }));
      else if (req.status === "placing") ui.notifications.info(t("Placing", { name }));
      else if (req.status === "done" && req.result?.unchanged) ui.notifications.info(t("Unchanged", { name, level: req.result.level }));
      else if (req.status === "done") ui.notifications.info(t("Done", { name, level: req.result?.level ?? "?", s: Math.round((req.result?.ms ?? 0) / 1000) }));
      else if (req.status === "failed") ui.notifications.error(t("Failed", { name, error: req.error ?? "?" }));
    }
  });
}
