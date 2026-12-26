# FoundryRealm (Foundry VTT module)

**Alpha, very much in progress.** It works, but expect rough edges, and keep it out of a world you care about. Foundry VTT 14 (verified 14.371). English and French.

A realm map whose pins open the places on it, and hex scenes made of tiles that a GM places, links and changes. It uses
core Foundry only; the same scenes show as voxels when the free module 3D Canvas is installed. No campaign, map or scene
is shipped: you use your own images, the tile library, or a map written by an AI.

**[Try it step by step](https://cyrilfrancois.github.io/foundryrealm/quickstart.html)** (all three modules, with pictures) · **[Roadmap](ROADMAP.md)**

## Three modules, each usable alone
| Module | What it does | Manifest URL to paste in « Install Module » |
|---|---|---|
| **FoundryRealm** | realm map, hex scenes, voxels | `https://github.com/CyrilFrancois/foundryrealm/releases/latest/download/module.json` |
| **[Intermission](https://github.com/CyrilFrancois/foundryrealm-intermission)** (PF2e) | the days between two missions: activities, checks, costs | `https://github.com/CyrilFrancois/foundryrealm-intermission/releases/latest/download/module.json` |
| **[Craft a Scroll](https://github.com/CyrilFrancois/foundryrealm-scrolls)** (PF2e) | a button on the character sheet that crafts a scroll | `https://github.com/CyrilFrancois/foundryrealm-scrolls/releases/latest/download/module.json` |

Install one, two or all three. When two are active in the same world they link by themselves: a building's card shows who
offers services there, and the scroll dialog gains « Add to the intermission ».

## Install
In Foundry's **Setup** screen → **Add-on Modules** → **Install Module**, paste this in « Manifest URL », then **Install**:

```
https://github.com/CyrilFrancois/foundryrealm/releases/latest/download/module.json
```

Then in the world: **Game Settings → Manage Modules**, tick **FoundryRealm**, save. Foundry may suggest the two sister modules:
they are optional, untick them if you do not want them. Try it in a separate test world first.

## Installation (français)
Écran **Configuration** → **Modules complémentaires** → **Installer un module** : collez l'URL ci-dessus, puis
**Installer**. Dans le monde : **Paramètres du jeu → Gérer les modules**, cochez **FoundryRealm**. Les deux autres modules
proposés sont facultatifs. À essayer d'abord dans un monde à part.

## How the GM uses it
All tools are in the **Journal Notes** controls (the bookmark icon on the left), GM only:

1. **Set the realm map** (map icon): pick the map image. The module creates the scene « Realm map » at the image's
   size, with no grid and no distances (a hand-drawn map's scale is not used), seen by every player. Picking another image later changes that same scene's picture; it never
   makes a second scene, and every pin stays with its scene. Pins keep their position in pixels: on a smaller image,
   a pin beyond the new edge is put on that edge, for the GM to drag where the place now is. Activate it as usual when the table should see it.
2. **Add a pin** (map-location icon), then **click on the map** where the place is. A dialog asks:
   - **Name**: the place's name (for example « Riverford »);
   - **Map image**: pick one and the pin's scene uses it; leave it empty for a blank scene with a hex grid, ready to
     become a FoundryRealm village map;
   - **Visible to players**: off by default, so a place can be prepared before the players know it.
   The pin creates its own scene (named like the pin, not in the navigation bar) and a journal entry in the folder
   « FoundryRealm pins » that records the link.
3. **Open a place**: double-click its pin (players too, on the token layer's select tool). The pin's scene opens for
   whoever double-clicked; other users stay where they are. To take the whole table there, activate that scene.
4. **Manage the pins** (list icon): the pins of the scene in view, with **open**, **rename** (pin, journal entry and
   scene together), **show/hide from players** (the pin and its scene together) and **delete**. Deleting asks
   whether to keep the scene (the default) or delete it too.
   - **Move** a pin by dragging it on the Journal Notes layer.
   - Deleting a pin with the Delete key also keeps its scene.

Pins work on any scene, so a village scene can hold its own pins (a manor, a district) the same way.

## Village maps
A pin's scene becomes a **village**: the GM's map image under Foundry's core hex grid, where each hex has a terrain and
the buildings are **establishments**, each a footprint of several hexes. Nothing applies a rule: the data describes the
village for the GM, the players and later views (a 3D/voxel view reads the same record). All tools are in the
**FoundryRealm village** controls (the rook icon on the left), GM only:

| Tool | What it does |
|---|---|
| **Set village map** (image icon) | On a pin's scene: pick the village image and a hex size (default 200 px, for a map drawn with 200 px squares). The image becomes the background at its own size under a hex grid. Running it again (another image or size) keeps the scene and all its data; a new hex size moves every footprint and hex field to the new hexes covering its old place (by area) and says how many moved. Change the size here, not in the scene settings: there the module only warns. |
| **Paint** (brush) | Click hexes to add them to the establishment being painted, click again to remove. A hex belongs to one establishment at most: a hex of another one is refused. With none chosen, the first click asks for a name. |
| **Select hexes** (hand) | Click hexes to select them (white outline); shows each hex's terrain, elevation (↑n) and a ✎ when it has a description; hexes whose terrain is doubtful are outlined in magenta. |
| **Hex fields** (mountain) | Terrain (fixed list: grass, field, road, plaza, water, forest, rock, wall, building, void), elevation (integer) and a description (the GM's words) for the selected hexes. Empty clears. |
| **Establishments** (list) | New, paint this one, edit (name and description), rotate 60°, delete. |
| **Outlines** (eye) | Show or hide the establishments' outlines and names for the players. The GM always sees them while the village tools are open. |
| **Terrain from a mask** (layers) | Pick a *terrain mask*: an image with the map's proportions where each pixel is one terrain colour (below). Every hex gets the terrain that covers most of it, with that share as its confidence (under 60 % = doubtful); each building blob of the mask becomes an establishment named « Building n ». Run it again after changing the hex size: the layout is rebuilt. Establishments the GM made, or edited after the mask made them (renamed, described, rotated, repainted), are kept as they are, and so are elevations and descriptions. |
| **Export layout** (file) | Writes `worlds/<world>/foundryrealm/layout-<scene id>.json`: the grid, every map hex (`q, r`, terrain, confidence, elevation, establishmentId, description) and every establishment (footprint, rotation, level, description, assets). |

**Terrain mask colours** (RGB): void 0,0,0 · grass 110,190,70 · field 230,200,60 · road 150,110,70 · plaza 200,160,120 ·
water 40,120,230 · forest 20,90,30 · rock 150,150,150 · wall 90,40,20 · building 220,40,40. Paint it in any image
editor over the map (one layer per terrain), export it flat with no smoothing, as PNG.

**Players** see the village map and its hex grid, move their tokens on it as on any Foundry hex scene, and see the
outlines when the GM shows them; they get no village tool and cannot write the village data.

**The data** sits in the scene's flags (`flags.foundryrealm.village`), checked by `validateVillage` before every write:
hexes in axial `q, r` (Foundry's `HexagonalGrid#offsetToCube`), with `terrain`, `confidence`, `elevation`,
`description`; establishments with `id`, `name`, `description`, `level`, `footprint` (its hexes), `rotation` (0–5, 60°
steps) and per level `assets` {`image2d`, optional `model3d`, `floors: [{name, height}]`}. Tokens keep Foundry's own
position.

## What players see
- Pins marked visible, on any scene that holds pins, even with Foundry's « display notes » toggle off (on such a
  scene the toggle does not hide pins, for the GM either); hidden pins do not show.
- Deleting a scene that holds pins (from the Scenes list) also removes their journal records; the pins' own scenes
  stay.
- A double-click on a visible pin opens its scene. A hidden pin's scene stays closed to them.

## How it is built (core Foundry only)
A pin is a core **Note** on the scene, linked to a **JournalEntry** whose ownership decides whether players see it,
with the linked scene's id in the note's flags (`flags.foundryrealm.sceneId`). The double-click is taken over through
the core `activateNote` hook.

**Living with other modules.** The module changes core behaviour only through hooks (`activateNote`,
`drawNotesLayer`, `deactivateNotesLayer`, …), with one exception: no hook exists for a click on a canvas layer, so the
**Add pin** tool wraps `NotesLayer.prototype._onClickLeft`. When [libWrapper](https://github.com/ruipin/fvtt-lib-wrapper)
is active the wrap goes through it (type MIXED: other tools and modules get the original call); without it, a chained
wrap calls whatever function was there before, another module's wrap included. The browser console's
`foundryrealm | init` line says which (`wrap: libWrapper` or `wrap: chained wrap`).

**The first double-click after a page load.** Foundry unlocks sound on the page's first click or key press by
creating its audio contexts, which blocks the page for about 1–2 s on some PCs, and core then reads the two clicks of
that first double-click as two slow single clicks. The module times a double-click on a pin by the browser's own input
clock, so the first double-click opens the place like any other (0.1.1). Core's own map notes keep core's behaviour. Scripts can use `game.modules.get("foundryrealm").api`: `setRealmMap(src)`,
`getRealmScene()`, `createPin({name, x, y, img, visible})`, `getPins(scene)`, `renamePin(note, name)`,
`setPinVisible(note, visible)`, `isPinVisible(note)`, `deletePin(note, {deleteScene})`, `openPin(note)`.

## FoundryRealm scenes and the editor
A FoundryRealm scene is a normal Foundry scene made of hex tiles from the module's own library (205 neutral tiles:
houses, shops, roads, rivers, walls, trees, obstacles, lights, realm-scale land and settlements).
- **Create:** in the Scenes sidebar, « Create FoundryRealm scene » asks for a hexagon (sides A, B, C; 3, 4, 5 gives
  36 cells) or a grid over an image, the hex size in pixels and the scale (local 10 ft hexes, realm 6 mile hexes).
- **Edit (GM):** the FoundryRealm editor opens on the right. Library tab: pick a scale and a category, search, then drag
  a card onto a cell, or click a card and then click cells. Tile tab: the selected cell's card, its movement and
  elevation overrides, a note. Grid tab: the shape, the size, Export. Keys: R turns the selected cell, Delete clears
  it, Ctrl+Z undoes the last change.
- **Joins:** roads, rivers and walls join their neighbours by themselves. Every change is built in the GM's browser and
  checked: a change that would leave a mismatched edge is refused, and the scene keeps its state.
- **What players see:** the map is drawn as one Foundry Tile per block of 8 × 8 hexes, with a top picture (2D) and a
  voxel model (3D Canvas, when it is installed), updated live. Change hexes in the editor, never by moving those Tiles. « Blocked » tiles are ringed with walls; « difficult » tiles form one Region with Foundry's
  « Modify Movement Cost » behaviour.
- **Files:** the built hexes are uploaded to the world's data, `foundryrealm-realm/<scene id>/`. Import reads a file
  written by Export.

## Voxel village scenes
The village tools gain **Build voxel scene** (cubes icon) and **Remove voxel scene**, for the GM on a village scene.
« Build » reads the meshes generated for this scene on the GM's own computer, in `Data/foundryrealm-voxel/<scene id>/`
(`manifest.json` and `.glb` files), and places one Tile per mesh with 3D Canvas's model flags; the 2D map stays
underneath and the Tiles have no 2D image. The meshes are not made by the module: in this version they come from a
local generator kept outside this repository, so the tool works only where that generator has been run (no tiles →
the dialog says so; tiles from an older layout → it says so and asks before placing them). « Remove » deletes only
these Tiles and gives back the scene's 3D setting as it was.
Placing a voxel scene also opens it in 3D for players (3D Canvas's « enable for players ») and turns 3D Canvas's fog of
war off on it (the fog cut a round hole in the voxels around a player's token); « Remove » gives both back as they were.

**Frame rate.** On a computer with integrated graphics, the module sets 3D Canvas's render resolution (« Resolution
Multiplier ») to 0.5 once, on its first visit; a player can change it back in Configure Settings › 3D Canvas › « Configure Graphics » › Resolution Multiplier. On a PC with an
integrated AMD Radeon the whole play-test village (690 hexes, 61 buildings) ran at 55 fps at 0.5 and 21 fps at full
resolution. With a stronger graphics chip, keep full resolution.

**Voxels or the 2D map, per computer.** On a voxel village every user gets a button in the token tools, « Voxels / 2D
map (remembered on this computer) ». In 2D the 3D models are not loaded at all, so a weak machine can follow the same
scene on its flat map. The choice is a client setting (« Voxel villages: view »), kept after a reload.

**The building card.** A double-click on a building (on its voxels in 3D, inside its hexes on the 2D map) opens its card
for everyone: description, level, size, walls, roof, storeys, « Open its journal » when one is linked, and a button for
each map note standing on its hexes. The GM's card also links a journal and offers « Describe / rebuild » and
« Restore ». A token or a map note keeps its own double-click.

**Scale.** On a village scene whose grid is not 5 ft per hex (the play-test village: 10 ft per 400 px hex), a new token is sized
from its 5 ft squares (a Medium character is half a hex) and pf2e's « link to actor size » is turned off for it.
API: `toggleView()`, `currentView()`, `buildingCard(scene, establishment)`, `buildingAtPoint(scene, {x, y})`, `cardData(scene, establishment)`,
`tokenScale(scene, w, h)`, `isVoxelVillage(scene)`. API (GM): `readVoxelManifest(scene)`, `voxelFreshness(layout, manifest)`, `placeVoxelScene(scene, manifest, {mode, base})`,
`removeVoxelScene(scene)`, `voxelTiles(scene)`, `tileBox(bbox)`, `layoutHash(layout)`.

**Buildings from a description.** In the Establishments list each building gains
**Describe / rebuild** (wand icon) and **Restore** (when it has a previous level). The GM writes what the building should
be (« a stone forge with a tall chimney », « add a second storey and a chimney »); the module stores the request in the
scene's flags (`flags.foundryrealm.buildQueue`). A generator on the GM's own computer, kept outside this repository,
picks it up, builds the new level and swaps the building's 3D models in place; the GM sees « generating », « placing »,
then the result. The previous level stays: **Restore** goes back to it (refused while a request for that building is
running). Without that generator a request simply waits. No key and no generator are in this module.
API (GM): `requestBuild(scene, id, {kind, description})`, `buildQueue(scene)`, `setBuildingLevel(scene, id, {spec,
floors, description})`, `restoreBuildingLevel(scene, id)`, `revertBuildingLevel(scene, id, snapshot)`,
`swapVoxelChunks(scene, manifest, ids)`.

Village API, for later phases and scripts:
- read: `getEstablishments(scene)`, `getHex(scene, q, r)` → `{q, r, i, j, x, y, terrain, confidence, elevation,
  description, establishmentId}`, `establishmentAt(scene, q, r)`, `getVillage(scene)`, `hexAtPoint(scene, {x, y})`,
  `hexCenter(scene, {q, r})`, `mapHexes(scene)`, `buildLayout(scene)`;
- write (GM): `setVillageMap(scene, src, {gridSize})`, `createEstablishment(scene, {name})`,
  `updateEstablishment(scene, id, {name, description, rotation, level})`, `deleteEstablishment(scene, id)`,
  `toggleFootprintHex(scene, id, {q, r})`, `setHexFields(scene, hexes, {terrain, elevation, description})`,
  `setOutlinesShown(scene, shown)`, `applyTerrainMask(scene, src)`, `exportLayout(scene)`;
- checks: `validateVillage(record)`, `validateLayout(layout)` return the list of problems (empty = valid).

## Development
- The folder name must equal the `id` (`foundryrealm`) inside `Data/modules/`
  (https://foundryvtt.com/article/module-development/, read 2026-12-16).
- Release: bump `version` and `download` in `module.json`, write `tools/notes-<version>.md`, then `bash tools/release.sh` (builds `module.zip` from the
  shipped files only, tags `v<version>`, creates the GitHub release with `module.json` and `module.zip`).

## Licence
MIT, see `LICENSE`.
