// Hex geometry for Foundry VTT v14 core hex grids, as plain math.
// The formulas reproduce Foundry's documented behaviour of foundry.grid.HexagonalGrid (cubeToPoint, pointToCube,
// cubeRound, offset <-> cube), https://foundryvtt.com/api/v14/classes/foundry.grid.HexagonalGrid.html (read 2026-12-16),
// so a hex (q, r) here has the same centre as canvas.grid.getCenterPoint({q, r}) in Foundry. The placement macro
// asserts that equality on the live grid before placing anything.

export const SQRT3 = Math.sqrt(3);
export const SQRT1_3 = 1 / SQRT3;

// Foundry CONST.GRID_TYPES: 2 HEXODDR, 3 HEXEVENR, 4 HEXODDQ, 5 HEXEVENQ.
const TYPES = {
  hexoddr: { columns: false, even: false },
  hexevenr: { columns: false, even: true },
  hexoddq: { columns: true, even: false },
  hexevenq: { columns: true, even: true },
  2: { columns: false, even: false },
  3: { columns: false, even: true },
  4: { columns: true, even: false },
  5: { columns: true, even: true },
};

/** A hex grid: { columns, even, size, sizeX, sizeY }. `type` is a Foundry grid type number or name. */
export function makeGrid(type, size) {
  const key = typeof type === "string" ? type.toLowerCase() : type;
  const t = TYPES[key];
  if (!t) throw new Error(`not a hex grid type: ${type}`);
  if (!(size > 0)) throw new Error(`bad grid size: ${size}`);
  const sizeX = t.columns ? size * 2 * SQRT1_3 : size;
  const sizeY = t.columns ? size : size * 2 * SQRT1_3;
  return { columns: t.columns, even: t.even, size, sizeX, sizeY };
}

export function cubeToPoint(g, { q, r }) {
  const s = g.size;
  if (g.columns) return { x: 0.5 * SQRT1_3 * ((3 * q + 2) * s), y: (0.5 * (q + (g.even ? 1 : 0)) + r) * s };
  return { x: (0.5 * (r + (g.even ? 1 : 0)) + q) * s, y: 0.5 * SQRT1_3 * ((3 * r + 2) * s) };
}

export function pointToCube(g, { x, y }) {
  x /= g.size;
  y /= g.size;
  let q, r;
  if (g.columns) {
    q = 2 * SQRT1_3 * x - 2 / 3;
    r = -0.5 * (q + (g.even ? 1 : 0)) + y;
  } else {
    r = 2 * SQRT1_3 * y - 2 / 3;
    q = -0.5 * (r + (g.even ? 1 : 0)) + x;
  }
  return { q, r, s: -q - r };
}

export function cubeRound({ q, r, s = -q - r }) {
  let rq = Math.round(q), rr = Math.round(r), rs = Math.round(s);
  const dq = Math.abs(rq - q), dr = Math.abs(rr - r), ds = Math.abs(rs - s);
  if (dq > dr && dq > ds) rq = -rr - rs;
  else if (dr > ds) rr = -rq - rs;
  return { q: rq + 0, r: rr + 0 };
}

export function hexOfPoint(g, p) {
  return cubeRound(pointToCube(g, p));
}

/** The 6 neighbour directions, in order; direction d faces direction (d + 3) % 6 on the neighbour. */
export const DIRS = [
  { q: 1, r: 0 }, { q: 1, r: -1 }, { q: 0, r: -1 },
  { q: -1, r: 0 }, { q: -1, r: 1 }, { q: 0, r: 1 },
];
export const opposite = (d) => (d + 3) % 6;
export const key = (q, r) => `${q},${r}`;
export const neighbour = ({ q, r }, d) => ({ q: q + DIRS[d].q, r: r + DIRS[d].r });
export function dirBetween(a, b) {
  for (let d = 0; d < 6; d++) if (a.q + DIRS[d].q === b.q && a.r + DIRS[d].r === b.r) return d;
  return -1;
}

export function offsetToCube(g, { i, j }) {
  if (g.columns) return { q: j, r: i - ((j + (g.even ? 1 : -1) * (j & 1)) >> 1) };
  return { q: j - ((i + (g.even ? 1 : -1) * (i & 1)) >> 1), r: i };
}
