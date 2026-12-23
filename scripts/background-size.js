// FoundryRealm (D-41.2.1): the pure part of the background cap (no Foundry, no browser), tested in voxel/test/.

export const CAP_CHOICES = ["auto", "0", "6000", "4096", "3072", "2048"];
// Measured on a 12000 × 8000 village scene whose map is 6000 × 4000: a 6000 cap changes nothing there; 4096 saves
// 180–280 MB of a player's working set and 80 MB of GPU memory in 2D
export const AUTO_INTEGRATED = 4096;

/** The largest side loaded for a setting value: « auto » is 4096 on integrated graphics and no cap (0) on a card. */
export function capFor(value, integrated) {
  const v = String(value ?? "auto");
  if (v === "auto") return integrated ? AUTO_INTEGRATED : 0;
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/** The size a picture of w × h gets under the cap (its aspect kept); the same size when it already fits. */
export function cappedSize(w, h, cap) {
  if (!(cap > 0) || Math.max(w, h) <= cap) return { width: w, height: h, scaled: false };
  const k = cap / Math.max(w, h);
  return { width: Math.max(1, Math.round(w * k)), height: Math.max(1, Math.round(h * k)), scaled: true };
}
