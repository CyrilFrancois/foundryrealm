Fixes for a first install on a world with many modules.

- **The first double-click on a pin after loading the page now opens it.** Foundry unlocks sound on the page's first click by creating its audio contexts, which froze the page for 1–2 s on some PCs, so that first double-click read as two single clicks and needed a second try. The module now times a double-click on a pin with the browser's own input clock.
- **Fewer changes to core code, so fewer clashes with other modules.** Pins now stay shown through core hooks (`drawNotesLayer`, `deactivateNotesLayer`) instead of replacing two core functions. The one wrap left (the « Add pin » click on the Journal Notes layer) goes through libWrapper when it is installed, and otherwise keeps any other module's wrap in the chain.
- `api.renamePin` now resolves once the pin, its journal record and its scene all carry the new name.

Foundry VTT 14 (verified 14.371). No dependency; libWrapper optional. English and French.

Manifest URL: `https://github.com/CyrilFrancois/foundryrealm/releases/latest/download/module.json`
