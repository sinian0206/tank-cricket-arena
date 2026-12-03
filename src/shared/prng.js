/**
 * @fileoverview Deterministic Mulberry32 PRNG shared across Node.js and browser environments.
 */

/**
 * Normalizes arbitrary seed inputs into an unsigned 32-bit integer.
 * @param {number|string|undefined|null} seed Raw seed value.
 * @returns {number} Unsigned 32-bit integer seed.
 */
function normalizeSeed(seed) {
  if (typeof seed === 'string') {
    let hash = 2166136261;
    for (let i = 0; i < seed.length; i++) {
      hash ^= seed.charCodeAt(i);
      hash = Math.imul(hash, 16777619);
    }
    return hash >>> 0;
  }
  if (typeof seed === 'number' && Number.isFinite(seed)) {
    return (Math.floor(seed) >>> 0);
  }
  return 1;
}

/**
 * Creates a deterministic Mulberry32 pseudo-random number generator.
 * @param {number|string} [seed=1] Seed value; identical seeds yield identical sequences.
 * @returns {{
 *   nextFloat: () => number,
 *   nextInt: (min: number, maxInclusive: number) => number,
 *   pick: <T>(arr: T[]) => T | undefined,
 *   shuffle: <T>(arr: T[]) => T[]
 * }} PRNG helper interface.
 */
export function createRng(seed = 1) {
  let state = normalizeSeed(seed);

  function nextFloat() {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  function nextInt(min, maxInclusive) {
    const lo = Math.ceil(Math.min(min, maxInclusive));
    const hi = Math.floor(Math.max(min, maxInclusive));
    return Math.floor(nextFloat() * (hi - lo + 1)) + lo;
  }

  function pick(arr) {
    if (!Array.isArray(arr) || arr.length === 0) {
      return undefined;
    }
    return arr[Math.floor(nextFloat() * arr.length)];
  }

  function shuffle(arr) {
    if (!Array.isArray(arr)) {
      return [];
    }
    const copy = arr.slice();
    for (let i = copy.length - 1; i > 0; i--) {
      const j = Math.floor(nextFloat() * (i + 1));
      const tmp = copy[i];
      copy[i] = copy[j];
      copy[j] = tmp;
    }
    return copy;
  }

  return { nextFloat, nextInt, pick, shuffle };
}
