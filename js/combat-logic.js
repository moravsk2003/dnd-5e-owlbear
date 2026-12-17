/**
 * Pure helpers for the combat tracker.
 * The current turn is stored as an entry id, so adding, removing or re-sorting
 * participants never moves the turn to somebody else.
 */

export const EMPTY_COMBAT = { round: 1, active: false, activeId: null, entries: [] };

function toNumber(value, fallback) {
  if (value === null || value === undefined || value === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) ? n : fallback;
}

export function makeEntry(data, newId) {
  const hp = toNumber(data.hp, 10);
  return {
    id: data.id || newId(),
    name: data.name || "Учасник",
    initiative: toNumber(data.initiative, 10),
    hp,
    maxHp: toNumber(data.maxHp, hp),
    ac: toNumber(data.ac, 10),
    conditions: Array.isArray(data.conditions) ? data.conditions : [],
    hidden: Boolean(data.hidden),
    kind: data.kind === "pc" ? "pc" : "npc",
    faction: data.faction || (data.kind === "pc" ? "party" : "monsters"),
    ownFaction: Boolean(data.ownFaction), // picked in the tracker for this copy only
    refId: data.refId || null,
    tokenId: data.tokenId || null,
  };
}

function sortEntries(entries) {
  // Array.prototype.sort is stable: on a tie the earlier participant stays first
  return [...entries].sort((a, b) => b.initiative - a.initiative);
}

/** Accepts saved data of any version (old saves used activeIndex) and returns a valid combat. */
export function normalizeCombat(raw, newId) {
  if (!raw || typeof raw !== "object") return structuredClone(EMPTY_COMBAT);
  const entries = (Array.isArray(raw.entries) ? raw.entries : [])
    .filter((e) => e && typeof e === "object")
    .map((e) => makeEntry(e, newId));
  let activeId = raw.activeId ?? null;
  if (!entries.some((e) => e.id === activeId)) {
    activeId = entries[toNumber(raw.activeIndex, 0)]?.id ?? entries[0]?.id ?? null;
  }
  return {
    round: Math.max(1, toNumber(raw.round, 1)),
    active: Boolean(raw.active) && entries.length > 0,
    activeId,
    entries: sortEntries(entries),
  };
}

export function activeIndexOf(combat) {
  return combat.entries.findIndex((e) => e.id === combat.activeId);
}

export function addEntry(combat, entry) {
  const entries = sortEntries([...combat.entries, entry]);
  return { ...combat, entries, activeId: combat.active ? combat.activeId : entries[0].id };
}

export function removeEntry(combat, id) {
  const idx = combat.entries.findIndex((e) => e.id === id);
  if (idx < 0) return combat;
  const entries = combat.entries.filter((e) => e.id !== id);
  if (entries.length === 0) return structuredClone(EMPTY_COMBAT);
  if (combat.activeId !== id) return { ...combat, entries };
  // The active participant left: the turn goes to whoever was next
  const wraps = idx >= entries.length;
  return {
    ...combat,
    entries,
    activeId: entries[wraps ? 0 : idx].id,
    round: combat.round + (wraps && combat.active ? 1 : 0),
  };
}

export function updateEntry(combat, id, patch) {
  const entries = combat.entries.map((e) => (e.id === id ? { ...e, ...patch } : e));
  return { ...combat, entries: patch.initiative === undefined ? entries : sortEntries(entries) };
}

export function stepTurn(combat, direction) {
  const { entries } = combat;
  if (entries.length === 0) return combat;
  if (!combat.active) return { ...combat, active: true, activeId: entries[0].id };

  let idx = Math.max(0, activeIndexOf(combat)) + direction;
  let { round } = combat;
  if (idx >= entries.length) {
    idx = 0;
    round += 1;
  } else if (idx < 0) {
    if (round <= 1) return combat; // already at the very first turn
    idx = entries.length - 1;
    round -= 1;
  }
  return { ...combat, round, activeId: entries[idx].id };
}
