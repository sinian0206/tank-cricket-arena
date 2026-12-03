/**
 * @fileoverview Shared multi-faction metadata and normalization helpers used by the
 * server room scheduler, simulation engine, Canvas 2D renderer, and browser UIs.
 * Zero `node:*` imports so this module is 100% isomorphic between Node.js and browsers.
 */

export const FACTIONS = Object.freeze([
  Object.freeze({
    id: 'red',
    name: '红队',
    shortName: '红',
    color: '#dc2626',
    halo: '#ef4444',
    softBg: 'rgba(220, 38, 38, 0.14)',
  }),
  Object.freeze({
    id: 'blue',
    name: '蓝队',
    shortName: '蓝',
    color: '#2563eb',
    halo: '#3b82f6',
    softBg: 'rgba(37, 99, 235, 0.14)',
  }),
  Object.freeze({
    id: 'gold',
    name: '金队',
    shortName: '金',
    color: '#d97706',
    halo: '#f59e0b',
    softBg: 'rgba(217, 119, 6, 0.14)',
  }),
  Object.freeze({
    id: 'green',
    name: '绿队',
    shortName: '绿',
    color: '#059669',
    halo: '#10b981',
    softBg: 'rgba(5, 150, 105, 0.14)',
  }),
  Object.freeze({
    id: 'purple',
    name: '紫队',
    shortName: '紫',
    color: '#7c3aed',
    halo: '#a855f7',
    softBg: 'rgba(124, 58, 237, 0.14)',
  }),
  Object.freeze({
    id: 'orange',
    name: '橙队',
    shortName: '橙',
    color: '#ea580c',
    halo: '#f97316',
    softBg: 'rgba(234, 88, 12, 0.14)',
  }),
]);

export const FACTIONS_BY_ID = new Map(FACTIONS.map((f) => [f.id, f]));
export const VALID_FACTION_IDS = new Set(FACTIONS.map((f) => f.id));

/**
 * Normalizes a faction identifier to a known faction ID or `null` (auto-assign).
 *
 * @param {unknown} rawValue
 * @returns {string | null}
 */
export function normalizeFactionId(rawValue) {
  if (rawValue === null || rawValue === undefined) {
    return null;
  }
  const normalized = String(rawValue).trim().toLowerCase();
  if (!normalized || normalized === 'auto' || normalized === 'none') {
    return null;
  }
  return VALID_FACTION_IDS.has(normalized) ? normalized : null;
}

/**
 * Returns display metadata for a faction ID, with a deterministic fallback for custom IDs.
 *
 * @param {unknown} teamId
 * @returns {{ id: string, name: string, shortName: string, color: string, halo: string, softBg: string } | null}
 */
export function getFactionMeta(teamId) {
  if (typeof teamId !== 'string') return null;
  const key = teamId.trim().toLowerCase();
  if (!key) return null;
  const known = FACTIONS_BY_ID.get(key);
  if (known) return known;

  let hash = 0;
  for (let i = 0; i < key.length; i += 1) {
    hash = ((hash << 5) - hash + key.charCodeAt(i)) | 0;
  }
  const fallback = FACTIONS[Math.abs(hash) % FACTIONS.length];
  return {
    id: key,
    name: `${key.toUpperCase()}队`,
    shortName: key.slice(0, 2).toUpperCase(),
    color: fallback.color,
    halo: fallback.halo,
    softBg: fallback.softBg,
  };
}
