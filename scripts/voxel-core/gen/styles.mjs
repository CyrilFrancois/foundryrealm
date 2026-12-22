// Phase 5c (D-37): the terrain words of the RealmTile library, as data the generator reads.
//
// The 10 phase 3 keywords keep their own code in scene.mjs (byte for byte). Every other terrain word is a STYLE here:
//   groups   which linear families it belongs to: road, water, wall, lava. « linear » draws a band toward every
//            neighbour of the same group (a road bends, a river joins, a wall turns a corner); « member » joins
//            without drawing a band (a plaza is a road member). Two hexes that share a group get that group's edge
//            type (lava → water: a liquid channel), so edges stay among D-22's seven types.
//   surface  the top ground voxel of a column, from deterministic noise (ground class unless the palette says else).
//   lake     a lake-class fill over the whole hex (a lake, the sea), sunk like phase 3's lakes.
//   bands    per group: half width in voxels, palette, depth (water) or height in feet (wall).
//   inner    the part drawn only away from the hex border (bd ≥ 3 columns): bumps, terraces, puddles, a basin, a
//            mouth in the rock. Away from the border, so the edge gate (which reads border columns only) and the
//            neighbours never see it.
//   decor    voxels above the ground in the decor class (flowers, vines, trees, rails): the edge check ignores decor,
//            so decor never changes how an edge reads.
// Everything is deterministic: the same layout gives byte-identical tiles.

import { P } from "./palette.mjs";

// ---- deterministic noise (same function as scene.mjs) ------------------------------------------------------------
export function hash3(seed, a, b) {
  let h = (seed * 374761393 + a * 668265263 + b * 2147483647) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}
const pick = (x, ...ids) => ids[Math.min(ids.length - 1, Math.floor(x * ids.length))];

// ---- decor helpers -------------------------------------------------------------------------------------------------
/** Trees on a jittered grid of cells: trunk at the anchor, a round canopy around it. Returns runs above ground. */
function trees(c, { cell = 6, density = 0.7, trunkFt = [6, 10], crownFt = 6, radius = 2, leaf = [P["forest.leaf.0"], P["forest.leaf.1"]], trunk = P["forest.trunk"], seed = 21, minBd = 3 } = {}) {
  const ca = Math.floor(c.a / cell), cb = Math.floor(c.b / cell);
  for (let u = -1; u <= 1; u++) for (let w = -1; w <= 1; w++) {
    const ka = ca + u, kb = cb + w;
    if (hash3(c.seed + seed, ka, kb) > density) continue;
    const ax = ka * cell + Math.floor(hash3(c.seed + seed + 1, ka, kb) * cell), ay = kb * cell + Math.floor(hash3(c.seed + seed + 2, ka, kb) * cell);
    if (!c.sameHex(ax, ay) || c.bdAt(ax, ay, minBd) < minBd) continue;
    const t = c.L(trunkFt[0] + hash3(c.seed + seed + 3, ka, kb) * (trunkFt[1] - trunkFt[0]));
    const cr = Math.max(2, c.L(crownFt));
    const da = c.a - ax, db = c.b - ay, d = Math.hypot(da, db);
    if (d > radius + 0.3) continue;
    const out = [];
    if (!da && !db) out.push([0, t, trunk]);
    const shrink = d > radius - 0.7 ? Math.ceil(cr / 3) : 0;
    out.push([t + shrink - (d < 1 ? 1 : 0), t + cr - shrink, leaf[(Math.abs(da + db)) % leaf.length]]);
    return out;
  }
  return null;
}
/** Small things scattered one column each (flowers, stones, reeds). */
const dots = (c, rate, pidOf, h = 1, seed = 31) => (hash3(c.seed + seed, c.a, c.b) < rate && c.bd(2) > 1 ? [[0, h, pidOf(hash3(c.seed + seed + 1, c.a, c.b))]] : null);
/** Rows along the lattice (crops, vines), every `period` columns. */
const rows = (c, period, pid, h, axis = "b") => (((axis === "b" ? c.b : c.a) % period + period) % period === 0 && c.bd(2) > 1 ? [[0, h, pid]] : null);

// ---- the styles ------------------------------------------------------------------------------------------------------
const GR = (c) => (c.shade < 0.4 ? P["grass.0"] : c.shade < 0.75 ? P["grass.1"] : P["grass.2"]);
const SAND = (c) => (c.fine < 0.55 ? P["sand.0"] : P["sand.1"]);
const SNOW = (c) => (c.fine < 0.6 ? P["snow.0"] : P["snow.1"]);
const ROCK = (c) => (c.shade < 0.5 ? P["rock.0"] : P["rock.1"]);
const CAVE = (c) => (c.fine < 0.5 ? P["cave.floor.0"] : P["cave.floor.1"]);
const road = (pid, half = 1.6) => ({ half, pid });
const water = (pid = () => P["water.channel"], half = 2.4, depth = 2) => ({ half, pid, depth });
const wall = (pid, ft = 10, half = 1.5) => ({ half, pid, ft });

export const STYLES = {
  // ground and fields
  meadow: { families: ["earth", "grass", "flora"], surface: (c) => (c.shade < 0.5 ? P["grass.light"] : P["grass.1"]), decor: (c) => dots(c, 0.07, (x) => pick(x, P["flora.yellow"], P["flora.white"], P["flora.purple"])) },
  garden: { families: ["earth", "grass", "field", "flora"], surface: (c) => P["field.plough.0"], decor: (c) => rows(c, 2, P["flora.veg"], 1) },
  orchard: { families: ["earth", "grass", "forest", "flora"], surface: GR, decor: (c) => trees(c, { cell: 5, density: 0.95, trunkFt: [3, 4], crownFt: 4, radius: 1.5, leaf: [P["forest.leaf.1"], P["forest.leaf.0"]] }) },
  vineyard: { families: ["earth", "field", "flora", "struct"], surface: (c) => P["field.furrow"], decor: (c) => rows(c, 3, P["flora.vine"], 2) },
  pasture: { families: ["earth", "grass"], surface: (c) => (c.fine < 0.7 ? P["grass.light"] : P["grass.dry"]) },
  dirt: { families: ["earth", "mud"], surface: (c) => (c.fine < 0.6 ? P["dirt.0"] : P.earth) },
  sand: { families: ["earth", "sand"], surface: SAND },
  snow: { families: ["earth", "snow"], surface: SNOW },
  mud: { families: ["earth", "mud", "water"], surface: (c) => (c.fine < 0.5 ? P["mud.0"] : P["mud.1"]), inner: (c) => (hash3(c.seed + 41, Math.floor(c.a / 3), Math.floor(c.b / 3)) < 0.25 ? { surface: P["water.marsh"] } : null) },
  flowerbed: { families: ["earth", "grass", "flora"], surface: GR, decor: (c) => dots(c, 0.45, (x) => pick(x, P["flora.red"], P["flora.yellow"], P["flora.white"], P["flora.purple"])) },
  ploughed: { families: ["earth", "field"], surface: (c) => ((c.b % 3) + 3) % 3 === 0 ? P["field.plough.1"] : P["field.plough.0"] },
  // relief (height comes from the layout's elevation; the style adds what a slope cannot)
  hill: { families: ["earth", "grass", "rock"], surface: (c) => (c.fine < 0.08 ? P["rock.0"] : c.shade < 0.5 ? P["grass.1"] : P["grass.2"]) },
  cliff: { families: ["earth", "rock", "grass"], surface: ROCK, inner: (c) => ({ dy: (Math.floor(c.g / 3) * 3) - c.g }) },
  outcrop: { families: ["earth", "rock", "grass", "struct"], surface: (c) => (c.fine < 0.5 ? P["grass.1"] : P["rock.0"]), decor: (c) => (c.bd(3) > 3 && hash3(c.seed + 51, Math.floor(c.a / 3), Math.floor(c.b / 3)) < 0.35 ? [[0, 2 + Math.floor(hash3(c.seed + 52, Math.floor(c.a / 3), Math.floor(c.b / 3)) * 5), c.fine < 0.5 ? P["struct.rock"] : P["struct.rock.dark"]]] : null) },
  ridge: { families: ["earth", "rock", "grass"], surface: (c) => (c.shade < 0.6 ? P["rock.1"] : P["grass.2"]) },
  crater: { families: ["earth", "rock", "mud"], surface: (c) => (c.dist < 4.5 ? P["rock.dark"] : ROCK(c)), inner: (c) => (c.dist < 4.5 ? { dy: -3 } : c.dist < 6 ? { dy: 1 } : null) },
  cavemouth: { families: ["earth", "rock", "struct"], surface: ROCK, decor: (c) => (c.dist < 6.5 && c.bd(3) > 2 ? (c.dist < 2.8 && c.lx - c.cx > -1 ? [[0, 1, P["struct.void"]], [4, 9, P["struct.rock"]]] : [[0, 7 - Math.floor(c.dist / 2), P["struct.rock"]]]) : null) },
  mineentrance: { families: ["earth", "rock", "struct"], surface: ROCK, decor: (c) => (c.dist < 6.5 && c.bd(3) > 2 ? (c.dist < 2.5 ? [[0, 1, P["struct.void"]], [5, 6, P["struct.timber"]]] : c.dist < 3.6 ? [[0, 6, P["struct.timber"]]] : [[0, 8 - Math.floor(c.dist), P["struct.rock"]]]) : null) },
  // water
  stream: { groups: { water: "linear" }, families: ["earth", "grass", "water"], surface: GR, bands: { water: water(() => P["water.stream"], 1.6, 1) } },
  canal: { groups: { water: "linear" }, families: ["earth", "plaza", "water"], surface: (c) => ((c.a + c.b) % 2 ? P["plaza.0"] : P["plaza.1"]), bands: { water: water(() => P["water.channel"], 2.4, 2) } },
  waterfall: { groups: { water: "linear" }, families: ["earth", "rock", "water"], surface: ROCK, bands: { water: water((c) => (c.fine < 0.45 ? P["water.foam"] : P["water.channel"]), 2.4, 1) } },
  lake: { groups: { water: "member" }, families: ["earth", "water"], lake: () => P["water.open"] },
  sea: { groups: { water: "member" }, families: ["earth", "water"], lake: (c) => (c.shade < 0.5 ? P["water.deep"] : P["water.open"]) },
  pond: { families: ["earth", "grass", "water", "flora"], surface: GR, inner: (c) => (c.dist < 4.6 ? { surface: P["water.open"], dy: -1 } : null), decor: (c) => (c.dist >= 4.6 && c.dist < 5.6 && c.fine < 0.4 ? [[0, 2, P["flora.reed"]]] : null) },
  shore: { families: ["earth", "sand", "grass", "struct"], surface: (c) => (c.shade < 0.45 ? P["grass.dry"] : SAND(c)), decor: (c) => dots(c, 0.04, () => P["struct.stone"]) },
  marsh: { families: ["earth", "grass", "water", "flora"], surface: (c) => P["grass.dark"], inner: (c) => (hash3(c.seed + 61, Math.floor(c.a / 3), Math.floor(c.b / 3)) < 0.4 ? { surface: P["water.marsh"] } : null), decor: (c) => dots(c, 0.12, () => P["flora.reed"], 2) },
  fountain: { families: ["earth", "plaza", "struct", "water"], surface: (c) => ((c.a + c.b) % 2 ? P["plaza.0"] : P["plaza.1"]), decor: (c) => (c.dist < 1 ? [[0, 5, P["struct.stone"]], [5, 6, P["struct.water"]]] : c.dist < 3.4 ? [[0, 1, P["struct.water"]]] : c.dist < 4.4 ? [[0, 2, P["struct.stone"]]] : null) },
  well: { families: ["earth", "grass", "struct"], surface: GR, decor: (c) => (c.dist < 1.2 ? [[0, 1, P["struct.water"]], [6, 7, P["struct.timber"]]] : c.dist < 2.4 ? [[0, 2, P["struct.stone"]]] : (Math.abs(c.lx - c.cx) < 0.6 && Math.abs(c.ly - c.cy) < 3) ? [[0, 7, P["struct.timber"]]] : null) },
  spring: { families: ["earth", "grass", "water", "struct", "flora"], surface: GR, inner: (c) => (c.dist < 2.5 ? { surface: P["water.stream"] } : null), decor: (c) => (c.dist >= 2.5 && c.dist < 3.6 && c.fine < 0.5 ? [[0, 2, P["struct.rock"]]] : dots(c, 0.05, () => P["flora.white"])) },
  // roads and crossings
  cobble: { groups: { road: "linear" }, families: ["earth", "grass", "road"], surface: GR, bands: { road: road((c) => (c.fine < 0.5 ? P["road.cobble.0"] : P["road.cobble.1"]), 1.8) } },
  path: { groups: { road: "linear" }, families: ["earth", "grass", "road"], surface: GR, bands: { road: road(() => P["road.path"], 1.2) } },
  stairs: { groups: { road: "linear" }, families: ["earth", "grass", "road"], surface: GR, bands: { road: road((c) => ((c.a + c.b) % 3 === 0 ? P["road.step"] : P["road.cobble.0"]), 1.8) } },
  ramp: { groups: { road: "linear" }, families: ["earth", "grass", "road"], surface: GR, bands: { road: road(() => P["road.0"], 1.8) } },
  bridge: { groups: { road: "linear", water: "linear" }, families: ["earth", "grass", "road", "water", "struct"], surface: GR, bands: { road: road((c) => P["road.cobble.0"], 1.8), water: water() }, deck: (c) => (c.band.road ? [[0, 1, P["struct.stone"]]] : null) },
  woodbridge: { groups: { road: "linear", water: "linear" }, families: ["earth", "grass", "road", "water"], surface: GR, bands: { road: road(() => P["road.plank"], 1.6), water: water() } },
  ropebridge: { groups: { road: "linear", water: "linear" }, families: ["earth", "rock", "road", "water", "struct"], surface: ROCK, bands: { road: road((c) => ((c.a + c.b) % 2 ? P["road.plank"] : P["road.path"]), 1.2), water: water(() => P["water.deep"], 2.4, 3) }, decor: (c) => (c.band.road && c.bd(1) === 1 ? [[0, 3, P["struct.rope"]]] : null) },
  ford: { groups: { road: "linear", water: "linear" }, families: ["earth", "grass", "road", "water"], surface: GR, bands: { road: road((c) => (c.fine < 0.5 ? P["road.cobble.1"] : P["road.1"]), 1.8), water: water(() => P["water.stream"], 2.4, 1) } },
  dock: { groups: { road: "linear", water: "member" }, families: ["earth", "road", "water", "struct"], lake: () => P["water.open"], bands: { road: road(() => P["road.plank"], 2.2) }, decor: (c) => (c.band.road && c.fine < 0.05 ? [[0, 3, P["struct.timber"]]] : null) },
  pier: { groups: { road: "linear", water: "member" }, families: ["earth", "road", "water", "struct"], lake: () => P["water.open"], bands: { road: road(() => P["road.plank"], 1.4) } },
  tunnel: { groups: { road: "linear" }, families: ["earth", "cave", "road", "struct"], surface: CAVE, bands: { road: road(() => P["road.cave"], 2.2) }, decor: (c) => (!c.band.road ? [[0, c.L(9), c.fine < 0.5 ? P["struct.rock"] : P["struct.rock.dark"]]] : null) },
  rails: { groups: { road: "linear" }, families: ["earth", "cave", "road", "struct"], surface: CAVE, bands: { road: road(() => P["road.cave"], 2.2) }, decor: (c) => (c.band.road ? (c.railLine ? [[0, 1, P["struct.metal"]]] : null) : [[0, c.L(9), c.fine < 0.5 ? P["struct.rock"] : P["struct.rock.dark"]]]) },
  pass: { groups: { road: "linear" }, families: ["earth", "rock", "road", "snow"], surface: (c) => (c.shade < 0.3 ? P["snow.1"] : ROCK(c)), bands: { road: road(() => P["road.path"], 1.6) } },
  // walls and fences
  palisade: { groups: { wall: "linear" }, families: ["earth", "grass", "wall"], surface: GR, bands: { wall: wall(() => P["wall.timber"], 12) } },
  fence: { groups: { wall: "linear" }, families: ["earth", "grass", "wall"], surface: GR, bands: { wall: wall((c) => (c.fine < 0.5 ? P["wall.fence"] : P["wall.timber"]), 4) } },
  hedgewall: { groups: { wall: "linear" }, families: ["earth", "grass", "wall"], surface: GR, bands: { wall: wall(() => P["wall.hedge"], 6, 1.8) } },
  wallgate: { groups: { wall: "linear", road: "linear" }, families: ["earth", "grass", "wall", "road"], surface: GR, bands: { wall: wall((c) => (c.dist < 3.2 ? P["wall.gate"] : c.fine < 0.5 ? P["wall.0"] : P["wall.1"]), 12), road: road(() => P["road.0"], 1.8) }, gate: true },
  ruinwall: { groups: { wall: "linear" }, families: ["earth", "grass", "wall"], surface: GR, bands: { wall: wall(() => P["wall.ruin"], 6) }, wallJag: true },
  lowwall: { groups: { wall: "linear" }, families: ["earth", "grass", "wall"], surface: GR, bands: { wall: wall((c) => (c.fine < 0.5 ? P["wall.0"] : P["wall.1"]), 3) } },
  railing: { groups: { wall: "linear" }, families: ["earth", "plaza", "wall"], surface: (c) => ((c.a + c.b) % 2 ? P["plaza.0"] : P["plaza.1"]), bands: { wall: wall(() => P["wall.iron"], 4) } },
  // underground (floor-like)
  cavefloor: { families: ["earth", "cave", "struct"], surface: CAVE, decor: (c) => dots(c, 0.03, () => P["struct.rock.dark"], 2) },
  cavelake: { groups: { water: "member" }, families: ["earth", "water", "cave"], lake: () => P["water.deep"] },
  lava: { groups: { lava: "linear" }, families: ["earth", "cave", "lava"], surface: (c) => (c.fine < 0.5 ? P["lava.crust"] : P["cave.floor.1"]), bands: { lava: water((c) => (c.fine < 0.6 ? P["lava.0"] : P["lava.1"]), 2.6, 1) } },
  mushroomcave: { families: ["earth", "cave", "flora"], surface: CAVE, decor: (c) => trees(c, { cell: 5, density: 0.8, trunkFt: [2, 4], crownFt: 1.3, radius: 1.5, leaf: [P["flora.cap"]], trunk: P["flora.stem"], seed: 71 }) },
  // realm land
  plains: { families: ["earth", "grass"], surface: (c) => (c.shade < 0.5 ? P["grass.light"] : P["grass.1"]) },
  farmland: { families: ["earth", "field", "grass"], surface: (c) => { const k = hash3(c.seed + 81, Math.floor(c.a / 4), Math.floor(c.b / 4)); return k < 0.33 ? P["field.crop"] : k < 0.66 ? P["field.plough.0"] : P["grass.light"]; } },
  deepforest: { families: ["earth", "forest"], surface: () => P["forest.floor"], decor: (c) => trees(c, { cell: 3, density: 1, trunkFt: [2, 3], crownFt: 3, radius: 1.6, leaf: [P["forest.leaf.0"], P["forest.leaf.1"]], seed: 91, minBd: 2 }) },
  mountains: { families: ["earth", "rock", "snow"], surface: (c) => (c.elev >= 3 ? SNOW(c) : ROCK(c)), inner: (c) => ({ dy: hash3(c.seed + 101, Math.floor(c.a / 2), Math.floor(c.b / 2)) < 0.3 ? 1 : 0 }) },
  peaks: { families: ["earth", "rock", "snow"], surface: (c) => (c.elev >= 5 ? SNOW(c) : P["rock.dark"]), inner: (c) => ({ dy: hash3(c.seed + 103, Math.floor(c.a / 2), Math.floor(c.b / 2)) < 0.4 ? 2 : 0 }) },
  swamp: { families: ["earth", "grass", "water", "flora", "forest"], surface: () => P["grass.dark"], inner: (c) => (hash3(c.seed + 111, Math.floor(c.a / 3), Math.floor(c.b / 3)) < 0.45 ? { surface: P["water.marsh"] } : null), decor: (c) => trees(c, { cell: 6, density: 0.4, trunkFt: [2, 3], crownFt: 2, radius: 1.2, leaf: [P["forest.leaf.0"]], seed: 113 }) },
  desert: { families: ["earth", "sand"], surface: SAND, inner: (c) => ({ dy: Math.round(Math.sin((c.a + c.b * 0.5) / 2.2)) }) },
  tundra: { families: ["earth", "snow", "grass"], surface: (c) => (c.shade < 0.55 ? SNOW(c) : P["grass.dry"]) },
  badlands: { families: ["earth", "rock"], surface: (c) => (c.fine < 0.5 ? P["rock.red.0"] : P["rock.red.1"]), inner: (c) => ({ dy: hash3(c.seed + 121, Math.floor(c.a / 3), Math.floor(c.b / 3)) < 0.3 ? 2 : 0 }) },
  coast: { groups: { water: "linear" }, families: ["earth", "sand", "water"], surface: SAND, bands: { water: { half: 4.2, pid: () => P["water.open"], depth: 2 } } },
  delta: { groups: { water: "linear" }, families: ["earth", "sand", "grass", "water"], surface: (c) => (c.shade < 0.5 ? P["grass.light"] : SAND(c)), bands: { water: water(() => P["water.channel"], 1.8, 1) }, inner: (c) => (hash3(c.seed + 131, Math.floor(c.a / 2), Math.floor(c.b / 2)) < 0.22 ? { surface: P["water.stream"] } : null) },
};

/** The groups of any terrain word: the phase 3 keywords keep their old behaviour. */
const OLD_GROUPS = { road: { road: "linear" }, plaza: { road: "member" }, water: { water: "linear" }, wall: { wall: "linear" } };
export function groupsOf(terrain) { return STYLES[terrain]?.groups ?? OLD_GROUPS[terrain] ?? {}; }
export const GROUP_EDGE = { road: "road", water: "water", wall: "wall", lava: "water" };
/** The edge type two hexes share through a group, or null (order: road, water, wall, lava). */
export function sharedGroup(a, b) {
  const ga = groupsOf(a), gb = groupsOf(b);
  for (const g of ["road", "water", "wall", "lava"]) if (ga[g] && gb[g]) return g;
  return null;
}
export const STYLE_WORDS = Object.keys(STYLES);
