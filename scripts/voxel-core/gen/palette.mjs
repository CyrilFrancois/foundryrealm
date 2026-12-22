// The voxel palette: one family of colours per terrain keyword (D-22, phase 3 brief step 2).
// Each entry has a `class` the edge check reads (ground, road, plaza, river, lake, wall, building, decor).
// Index 0 is « empty » everywhere; entries are numbered from 1 in this order, so indices are stable.

export const TERRAINS = ["grass", "field", "road", "plaza", "water", "forest", "rock", "wall", "building", "void"];

export const PALETTE = [
  // name, terrain family, class, sRGB
  ["earth", "earth", "ground", "#6e5238"],
  ["grass.0", "grass", "ground", "#5f8f3e"],
  ["grass.1", "grass", "ground", "#6a9a45"],
  ["grass.2", "grass", "ground", "#557f37"],
  ["field.crop", "field", "ground", "#b8a24a"],
  ["field.furrow", "field", "ground", "#8a6d3e"],
  ["road.0", "road", "road", "#8b7355"],
  ["road.1", "road", "road", "#7d6749"],
  ["plaza.0", "plaza", "plaza", "#a39a8a"],
  ["plaza.1", "plaza", "plaza", "#958c7c"],
  ["water.channel", "water", "river", "#3d6fa8"],
  ["water.open", "water", "lake", "#345f94"],
  ["forest.floor", "forest", "ground", "#4a7a32"],
  ["forest.trunk", "forest", "decor", "#5b4026"],
  ["forest.leaf.0", "forest", "decor", "#2f5e25"],
  ["forest.leaf.1", "forest", "decor", "#3a6b2c"],
  ["rock.0", "rock", "ground", "#8a8a86"],
  ["rock.1", "rock", "ground", "#77776f"],
  ["wall.0", "wall", "wall", "#9a958c"],
  ["wall.1", "wall", "wall", "#858077"],
  ["building.wall", "building", "building", "#b07a4f"],
  ["building.roof", "building", "building", "#8c3b2e"],
  // phase 4 (W273): the parts language's materials, appended (ids 23-32 stable from here on)
  ["building.stone", "building", "building", "#8f8b83"],
  ["building.timber", "building", "building", "#7a5533"],
  ["building.plaster", "building", "building", "#d9cfb8"],
  ["building.thatch", "building", "building", "#b89b5a"],
  ["building.slate", "building", "building", "#4f5763"],
  ["building.brick", "building", "building", "#9c4a35"],
  ["building.glass", "building", "building", "#9fc4d6"],
  ["building.metal", "building", "building", "#5d6066"],
  ["building.stone.dark", "building", "building", "#6f6b63"],
  ["building.timber.dark", "building", "building", "#4e3520"],
  // phase 5c (D-37): the RealmTile library's terrain kinds and props, appended (ids 33-> stable from here on).
  // Matrix-legend materials for trees, obstacles, decoration, lights and props: building class (the edge check reads a
  // fixed model like a building), family building.
  ["building.leaf", "building", "building", "#3f7a2e"],
  ["building.leaf.dark", "building", "building", "#2c5a22"],
  ["building.bark", "building", "building", "#5a3d24"],
  ["building.rock", "building", "building", "#8a8a86"],
  ["building.fire", "building", "building", "#f07a1e"],
  ["building.light", "building", "building", "#ffe27a"],
  ["building.crystal", "building", "building", "#9a7ae0"],
  ["building.water", "building", "building", "#3d6fa8"],
  ["building.cloth", "building", "building", "#b03a32"],
  // ground surfaces of the new terrain words
  ["grass.light", "grass", "ground", "#7fae52"],
  ["grass.dry", "grass", "ground", "#9aa85a"],
  ["grass.dark", "grass", "ground", "#46702f"],
  ["sand.0", "sand", "ground", "#d8c48c"],
  ["sand.1", "sand", "ground", "#cdb67a"],
  ["snow.0", "snow", "ground", "#eef2f5"],
  ["snow.1", "snow", "ground", "#dde5ec"],
  ["mud.0", "mud", "ground", "#5a4632"],
  ["mud.1", "mud", "ground", "#4c3a28"],
  ["dirt.0", "mud", "ground", "#8a6a48"],
  ["field.plough.0", "field", "ground", "#6b4f30"],
  ["field.plough.1", "field", "ground", "#5c4228"],
  ["rock.dark", "rock", "ground", "#5d5a55"],
  ["rock.red.0", "rock", "ground", "#a0583a"],
  ["rock.red.1", "rock", "ground", "#8a4a30"],
  ["cave.floor.0", "cave", "ground", "#4a4642"],
  ["cave.floor.1", "cave", "ground", "#3f3b38"],
  // roads and decks (road class: the edge check reads them as a road)
  ["road.cobble.0", "road", "road", "#8e8a82"],
  ["road.cobble.1", "road", "road", "#7a766e"],
  ["road.plank", "road", "road", "#9a7448"],
  ["road.path", "road", "road", "#a08560"],
  ["road.cave", "road", "road", "#5e5953"],
  ["road.step", "road", "road", "#6f675c"],
  // water and lava
  ["water.stream", "water", "river", "#4f86bd"],
  ["water.deep", "water", "lake", "#24496f"],
  ["water.foam", "water", "river", "#cfe3f0"],
  ["water.marsh", "water", "lake", "#4b6a55"],
  ["lava.0", "lava", "river", "#e0561c"],
  ["lava.1", "lava", "river", "#f08a24"],
  ["lava.crust", "lava", "ground", "#3a2a24"],
  // walls and fences (wall class)
  ["wall.timber", "wall", "wall", "#7a5533"],
  ["wall.fence", "wall", "wall", "#9a7a50"],
  ["wall.hedge", "wall", "wall", "#3d6a2a"],
  ["wall.iron", "wall", "wall", "#3e4046"],
  ["wall.ruin", "wall", "wall", "#8f8a80"],
  ["wall.gate", "wall", "wall", "#5e4128"],
  // decor above the ground (class decor: the edge check ignores it, so it never changes how an edge reads)
  ["flora.red", "flora", "decor", "#c8443c"],
  ["flora.yellow", "flora", "decor", "#e8c840"],
  ["flora.white", "flora", "decor", "#f0eee6"],
  ["flora.purple", "flora", "decor", "#8a5ab8"],
  ["flora.vine", "flora", "decor", "#3f7a2a"],
  ["flora.crop", "flora", "decor", "#c9b25a"],
  ["flora.veg", "flora", "decor", "#4f9a3a"],
  ["flora.reed", "flora", "decor", "#8f9a4a"],
  ["flora.cap", "flora", "decor", "#b8503a"],
  ["flora.stem", "flora", "decor", "#d8d0c0"],
  ["struct.timber", "struct", "decor", "#6e4c2c"],
  ["struct.stone", "struct", "decor", "#9a968e"],
  ["struct.metal", "struct", "decor", "#5d6066"],
  ["struct.rope", "struct", "decor", "#b89a64"],
  ["struct.rock", "struct", "decor", "#7c7a74"],
  ["struct.rock.dark", "struct", "decor", "#55524d"],
  ["struct.snow", "struct", "decor", "#f4f7fa"],
  ["struct.void", "struct", "decor", "#1c1a19"],
  ["struct.water", "struct", "decor", "#3d6fa8"],
].map(([name, terrain, cls, rgb], i) => ({ id: i + 1, name, terrain, class: cls, rgb }));

export const P = Object.fromEntries(PALETTE.map((e) => [e.name, e.id]));
export const byId = (id) => PALETTE[id - 1];

/** Which palette families a tile of a given terrain may use (validator). */
export const ALLOWED_FAMILIES = {
  grass: ["earth", "grass"],
  field: ["earth", "field"],
  road: ["earth", "grass", "road"],
  plaza: ["earth", "plaza"],
  water: ["earth", "grass", "water"],
  forest: ["earth", "forest"],
  rock: ["earth", "rock"],
  wall: ["earth", "grass", "wall"],
  building: ["earth", "plaza", "building", "grass"], // grass: a 5c prop (tree, lantern…) stands on grass
  void: [],
};

/** Free GM keywords (W268 lets the GM type any terrain word) mapped onto the 10 keywords; unknown → grass. */
const ALIASES = {
  "": "grass", meadow: "grass", lawn: "grass", garden: "grass", herbe: "grass", prairie: "grass",
  farm: "field", farmland: "field", crop: "field", crops: "field", champ: "field", champs: "field",
  street: "road", path: "road", track: "road", dirt: "road", chemin: "road", route: "road", rue: "road",
  square: "plaza", place: "plaza", cobble: "plaza", cobbles: "plaza", paved: "plaza", market: "plaza",
  river: "water", stream: "water", lake: "water", pond: "water", eau: "water", riviere: "water", rivière: "water",
  woods: "forest", wood: "forest", tree: "forest", trees: "forest", forêt: "forest", foret: "forest", bois: "forest",
  stone: "rock", rocks: "rock", cliff: "rock", hill: "rock", rocher: "rock", roche: "rock",
  palisade: "wall", fence: "wall", rampart: "wall", mur: "wall", muraille: "wall",
  house: "building", maison: "building", batiment: "building", bâtiment: "building",
  none: "void", empty: "void", vide: "void", outside: "void",
};

export function normaliseTerrain(word) {
  const w = String(word ?? "").trim().toLowerCase();
  if (TERRAINS.includes(w)) return w;
  return ALIASES[w] ?? "grass";
}

/** sRGB hex → linear floats (glTF COLOR_0 is linear). */
export function linearRGB(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255].map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
}
