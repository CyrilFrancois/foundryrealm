// FoundryRealm phase 5: a double-click on a building opens its card, in the 2D map and in the voxel view alike.
//
// The card shows the building's attributes (name, level, description, storeys, size) and opens the journal linked to
// it, or the journal of a map note standing on its footprint. When the Intermission module is active too, the card also
// lists the NPCs linked to this building there; without it nothing of that shows.
//
// 2D: a double-click on the map, on a hex of an establishment, with no token or note under the pointer.
// Voxels: a double-click on a voxel building in 3D Canvas: a ray from the camera through the pointer hits our voxel
// meshes (3D Canvas's own THREE, its camera; no core method wrapped); the hit point is the canvas point (x, z × 1000).

import { getVillage, hexAtPoint, establishmentAt, updateEstablishment } from "./village.js";
import { describeBuildingDialog, pasteBuildingDialog, restoreBuildingDialog } from "./building.js";

const MODULE_ID = "foundryrealm";
const t = (k, data) => (data ? game.i18n.format(`FOUNDRYREALM.Card.${k}`, data) : game.i18n.localize(`FOUNDRYREALM.Card.${k}`));
const esc = (s) => foundry.utils.escapeHTML?.(String(s ?? "")) ?? String(s ?? "");

/** The establishment under a canvas point, or null. */
export function buildingAtPoint(scene, point) {
  if (!getVillage(scene)) return null;
  const hex = hexAtPoint(scene, point);
  return hex ? establishmentAt(scene, hex.q, hex.r) : null;
}

/** Map notes standing on an establishment's footprint (their journal is what a click on them opens). */
export function notesOn(scene, e) {
  const keys = new Set(e.footprint.map((f) => `${f.q},${f.r}`));
  return scene.notes.filter((n) => { const h = hexAtPoint(scene, { x: n.x, y: n.y }); return h && keys.has(`${h.q},${h.r}`) && (n.entry || n.page); });
}

/** What the card shows: attributes of the level the building stands at, its links. */
export function cardData(scene, e) {
  const a = e.assets?.[String(e.level)] ?? {};
  const g = scene.grid;
  const hexFt2 = (Math.sqrt(3) / 2) * g.distance ** 2; // a hex of side-to-side d has (√3/2)·d² of floor
  const spec = a.building ?? null;
  return {
    id: e.id, name: e.name, level: e.level, description: e.description || "",
    floors: (a.floors ?? []).map((f) => ({ name: f.name, height: f.height })),
    hexes: e.footprint.length, areaFt2: Math.round(e.footprint.length * hexFt2), units: g.units || "ft",
    walls: spec ? `${spec.walls.material}, ${spec.walls.floors} × ${spec.walls.storeyFt} ft` : null,
    roof: spec ? `${spec.roof.shape}, ${spec.roof.material}` : null,
    journal: e.journal ?? null,
    notes: notesOn(scene, e).map((n) => ({ id: n.id, label: n.label || n.entry?.name || "", entry: n.entry?.uuid ?? null, page: n.page?.uuid ?? null })),
    previous: e.level > 1,
  };
}

async function openDoc(uuid) {
  const doc = await fromUuid(uuid);
  if (!doc) return ui.notifications.warn(t("Missing"));
  if (!doc.testUserPermission(game.user, "LIMITED")) return ui.notifications.warn(t("NoAccess"));
  if (doc.documentName === "JournalEntryPage") return doc.parent.sheet.render(true, { pageId: doc.id });
  return doc.sheet.render(true);
}

/** The Intermission module's API when that module is active and ready, else null. */
const intermission = () => { const m = game.modules.get("foundryrealm-intermission"); return m?.active && m.api?.services ? m.api : null; };
/** The id this building has for the intermission: its scene and its own id. */
export const buildingKey = (scene, id) => `${scene.id}.${id}`;

/** The card: attributes for everyone; the GM links a journal, describes / rebuilds, restores. */
export async function buildingCard(scene, e) {
  const d = cardData(scene, e);
  const gm = game.user.isGM;
  const journals = gm ? game.journal.contents.map((j) => `<option value="${j.uuid}"${j.uuid === d.journal ? " selected" : ""}>${esc(j.name)}</option>`).join("") : "";
  const rows = [
    [t("Level"), d.level],
    [t("Size"), t("SizeValue", { hexes: d.hexes, area: d.areaFt2.toLocaleString(), units: esc(d.units) })],
    d.walls ? [t("Walls"), esc(d.walls)] : null,
    d.roof ? [t("Roof"), esc(d.roof)] : null,
    d.floors.length ? [t("Floors"), d.floors.map((f) => `${esc(f.name)} (${f.height} ${esc(d.units)})`).join(", ")] : null,
  ].filter(Boolean).map(([k, v]) => `<tr><th>${k}</th><td>${v}</td></tr>`).join("");
  const links = [
    d.journal ? `<button type="button" data-open="${d.journal}"><i class="fa-solid fa-book-open"></i> ${t("OpenJournal")}</button>` : "",
    ...d.notes.map((n) => `<button type="button" data-open="${n.page ?? n.entry}"><i class="fa-solid fa-bookmark"></i> ${esc(n.label)}</button>`),
  ].join(" ");
  const inter = intermission(), key = buildingKey(scene, d.id);
  const staff = inter ? inter.services({ building: key }) : [];
  const others = inter && gm ? inter.services().filter((n) => n.buildingId !== key) : [];
  const services = !inter || (!staff.length && !gm) ? "" : `<hr><h4><i class="fa-solid fa-campground"></i> ${t("Services")}</h4>
    ${staff.length ? `<ul>${staff.map((n) => `<li><strong>${esc(n.name)}</strong>${n.activities.length ? `: ${n.activities.map((a) => esc(a.name)).join(", ")}` : ""}</li>`).join("")}</ul>
      <p><button type="button" data-act="services"><i class="fa-solid fa-campground"></i> ${t("OpenServices")}</button></p>` : `<p class="hint">${t("NoServices")}</p>`}
    ${others.length ? `<div class="form-group"><label>${t("LinkNpc")}</label><select name="npc"><option value="">${t("None")}</option>${others.map((n) => `<option value="${esc(n.id)}">${esc(n.name)}</option>`).join("")}</select></div>` : ""}`;
  const content = `<section class="foundryrealm-card" data-id="${d.id}">
    ${d.description ? `<p><em>${esc(d.description)}</em></p>` : `<p class="hint">${t("NoDescription")}</p>`}
    <table>${rows}</table>
    ${links ? `<p>${links}</p>` : `<p class="hint">${t("NoJournal")}</p>`}
    ${gm ? `<hr><div class="form-group"><label>${t("LinkJournal")}</label><select name="journal"><option value="">${t("None")}</option>${journals}</select></div>
      <p><button type="button" data-act="describe"><i class="fa-solid fa-wand-magic-sparkles"></i> ${game.i18n.localize("FOUNDRYREALM.Building.Describe")}</button>
      <button type="button" data-act="paste"><i class="fa-solid fa-paste"></i> ${game.i18n.localize("FOUNDRYREALM.Building.Paste")}</button>
      ${d.previous ? `<button type="button" data-act="restore"><i class="fa-solid fa-clock-rotate-left"></i> ${game.i18n.format("FOUNDRYREALM.Building.Restore", { level: d.level - 1 })}</button>` : ""}</p>` : ""}
    ${services}
  </section>`;
  const { DialogV2 } = foundry.applications.api;
  const dlg = new DialogV2({ window: { title: d.name, icon: "fa-solid fa-house" }, content,
    buttons: [{ action: "close", label: game.i18n.localize("FOUNDRYREALM.Manage.Close"), default: true }] });
  await dlg.render({ force: true });
  const root = dlg.element;
  root.querySelectorAll("button[data-open]").forEach((b) => b.addEventListener("click", () => openDoc(b.dataset.open)));
  root.querySelector("select[name=journal]")?.addEventListener("change", async (ev) => {
    try { await updateEstablishment(scene, d.id, { journal: ev.target.value || "" }); ui.notifications.info(t("Linked")); }
    catch (err) { ui.notifications.warn(err.message); }
  });
  root.querySelector("button[data-act=services]")?.addEventListener("click", () => inter.open({ building: key }));
  root.querySelector("select[name=npc]")?.addEventListener("change", async (ev) => {
    if (!ev.target.value) return;
    try { await inter.link(ev.target.value, key); await dlg.close(); await buildingCard(scene, e); }
    catch (err) { ui.notifications.warn(err.message); }
  });
  root.querySelector("button[data-act=describe]")?.addEventListener("click", async () => { await dlg.close(); await describeBuildingDialog(scene, e); });
  root.querySelector("button[data-act=paste]")?.addEventListener("click", async () => { await dlg.close(); await pasteBuildingDialog(scene, e); });
  root.querySelector("button[data-act=restore]")?.addEventListener("click", async () => { await dlg.close(); await restoreBuildingDialog(scene, e); });
  return dlg;
}

/** Voxels: the canvas point under the pointer on our voxel meshes, or null (a token nearer wins). */
export function voxelPointAt(clientX, clientY) {
  const L = game.Levels3DPreview, T = L?.THREE ?? globalThis.THREE;
  if (!L?._active || !T || !L.camera) return null;
  const el = L.renderer?.domElement;
  const r = el.getBoundingClientRect();
  const ndc = new T.Vector2(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1);
  const ray = new T.Raycaster();
  ray.setFromCamera(ndc, L.camera);
  const ours = canvas.scene.tiles.filter((x) => x.getFlag(MODULE_ID, "voxel") || x.getFlag(MODULE_ID, "realmChunk")).map((x) => L.tiles?.[x.id]?.mesh).filter(Boolean);
  const hit = ray.intersectObjects(ours, true)[0];
  if (!hit) return null;
  const tokens = Object.values(L.tokens ?? {}).map((x) => x.mesh).filter(Boolean);
  const tok = tokens.length ? ray.intersectObjects(tokens, true)[0] : null;
  if (tok && tok.distance < hit.distance) return null;
  // a little past the surface, so a wall's face counts for the building behind it
  const p = hit.point.clone().addScaledVector(ray.ray.direction, 0.005);
  return { x: p.x * 1000, y: p.z * 1000 };
}

function onDoubleClick(ev) {
  if (!canvas?.ready || !getVillage(canvas.scene)) return;
  const L = game.Levels3DPreview;
  let point = null;
  // the interface (windows, sidebar, controls) keeps its own double-clicks
  if (ev.target?.closest?.(".application, #interface .ui-control, #sidebar, #controls, #navigation, #players, #hotbar, nav, aside, form")) return;
  if (L?._active) point = voxelPointAt(ev.clientX, ev.clientY);
  else if (ev.target === canvas.app?.view) {
    if (canvas.tokens?.hover || canvas.notes?.hover) return; // a token's or a note's own double-click comes first
    point = canvas.canvasCoordinatesFromClient({ x: ev.clientX, y: ev.clientY });
  } else return;
  const e = point && buildingAtPoint(canvas.scene, point);
  if (!e) return;
  ev.stopPropagation();
  buildingCard(canvas.scene, e).catch((err) => ui.notifications.error(err.message));
}

export function registerCard() {
  // on the window, in the capture phase: before 3D Canvas's own handlers can stop the event
  Hooks.once("ready", () => window.addEventListener("dblclick", onDoubleClick, true));
}

