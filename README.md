# FoundryRealm (Foundry VTT module)

A Foundry VTT v14 module for a Pathfinder 2e campaign: a realm map with pins that open the places on it (regions,
villages), and, in later versions, villages as hex maps whose establishments the players upgrade with the GM's
approval.

**State: 0.1.1, phase 1 (realm map and pins).** Foundry 14 (verified 14.371). Core Foundry only: no other module and
no system API needed (made for pf2e, works with any system); uses libWrapper when it is installed, never requires it. English and French. No map, scene or picture is shipped:
the GM builds the scenes from his own images.

## Install
In Foundry's **Setup** screen → **Add-on Modules** → **Install Module**, paste this manifest URL in « Manifest URL »
and click **Install**:

```
https://github.com/CyrilFrancois/foundryrealm/releases/latest/download/module.json
```

Then, in the world, **Game Settings → Manage Modules** (GM), tick **FoundryRealm**, save. Later versions appear as an
update on the same Setup screen.

## Installation (français, pour le MJ)
1. Écran **Configuration** de Foundry → **Modules complémentaires** → **Installer un module**.
2. Coller l'URL du manifeste ci-dessus dans « URL du manifeste », puis **Installer**.
3. Dans le monde : **Paramètres du jeu → Gérer les modules**, cocher **FoundryRealm**, enregistrer.
4. Conseil : l'essayer d'abord dans un monde de test. Le module n'écrit rien tant que le MJ ne pose pas la carte du
   royaume ou une épingle.
5. Utilisation : outils dans les contrôles **Notes de journal** (icône marque-page, à gauche) : poser la carte du
   royaume (icône carte), ajouter une épingle (icône repère) puis cliquer sur la carte. Double-clic sur une épingle
   pour ouvrir son lieu.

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

## Development
- The folder name must equal the `id` (`foundryrealm`) inside `Data/modules/`
  (https://foundryvtt.com/article/module-development/, read 2026-12-16).
- Release: bump `version` and `download` in `module.json`, write `tools/notes-<version>.md`, then `bash tools/release.sh` (builds `module.zip` from the
  shipped files only, tags `v<version>`, creates the GitHub release with `module.json` and `module.zip`).

## Licence
MIT, see `LICENSE`.
