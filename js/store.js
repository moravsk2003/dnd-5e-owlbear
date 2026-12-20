import OBR from "./obr-sdk.js";
import {
  EMPTY_COMBAT,
  activeIndexOf,
  addEntry,
  makeEntry,
  normalizeCombat,
  removeEntry,
  stepTurn,
  updateEntry,
} from "./combat-logic.js";
import {
  textChecksum,
  unzipSheetTexts,
  unzipText,
  zipText,
} from "./text-zip.js";
import { textSync } from "./text-sync.js";

export const NS = "ua.dnd.hub";
const KEY_COMBAT = `${NS}/combat`;
const KEY_ROLLS = `${NS}/rolls`;
const KEY_HANDOUTS = `${NS}/handouts`;
const KEY_ASSET_BASE = `${NS}/assetBase`;
const KEY_TEXT_TOKEN = `${NS}/textToken`;
const CHANNEL_ROLL = `${NS}/roll-event`;
const CHANNEL_HANDOUT = `${NS}/handout-show`;
const CHANNEL_COMBAT_JOIN = `${NS}/combat-join`;
const CHANNEL_NPC_SAY = `${NS}/npc-say`;
const GH_TOKEN_PREFIX = "https://moravsk2003.github.io/dnd-5e-owlbear/media/tokens/";
const HANDOUT_ZIP_THRESHOLD = 200;

// Used by older versions. Now every hero has its own key and GM data is not kept in the room.
const KEY_CHARACTERS = `${NS}/characters`;
const KEY_NPCS = `${NS}/npcs`;
const KEY_GM_NOTES = `${NS}/gmNotes`;
const LEGACY_KEYS = [KEY_CHARACTERS, KEY_NPCS, KEY_GM_NOTES];

const LOCAL_STORAGE_KEY = "ua_dnd_hub_room_state_v1";
const SECRET_ROLLS_KEY = "ua_dnd_hub_secret_rolls_v1";
const GM_STORAGE_PREFIX = "ua_dnd_hub_gm_v2:";

export const ABILITIES = [
  { key: "str", short: "СИЛ", name: "Сила" },
  { key: "dex", short: "СПР", name: "Спритність" },
  { key: "con", short: "СТА", name: "Статура" },
  { key: "int", short: "ІНТ", name: "Інтелект" },
  { key: "wis", short: "МУД", name: "Мудрість" },
  { key: "cha", short: "ХАР", name: "Харизма" },
];

export const SKILLS = [
  { key: "acrobatics", name: "Акробатика", ability: "dex" },
  { key: "investigation", name: "Аналіз", ability: "int" },
  { key: "athletics", name: "Атлетика", ability: "str" },
  { key: "survival", name: "Виживання", ability: "wis" },
  { key: "performance", name: "Виступ", ability: "cha" },
  { key: "animalHandling", name: "Догляд за тваринами", ability: "wis" },
  { key: "intimidation", name: "Залякування", ability: "cha" },
  { key: "history", name: "Історія", ability: "int" },
  { key: "arcana", name: "Магія", ability: "int" },
  { key: "medicine", name: "Медицина", ability: "wis" },
  { key: "deception", name: "Обман", ability: "cha" },
  { key: "persuasion", name: "Переконання", ability: "cha" },
  { key: "nature", name: "Природа", ability: "int" },
  { key: "insight", name: "Проникливість", ability: "wis" },
  { key: "religion", name: "Релігія", ability: "int" },
  { key: "stealth", name: "Скритність", ability: "dex" },
  { key: "perception", name: "Сприйняття", ability: "wis" },
  { key: "sleightOfHand", name: "Спритність рук", ability: "dex" },
];

export const CONDITIONS = [
  "Без свідомості",
  "Глухий",
  "Захоплений",
  "Збитий з ніг",
  "Зляканий",
  "Концентрація",
  "Невидимий",
  "Недієздатний",
  "Окам'янілий",
  "Отруєний",
  "Очарований",
  "Паралізований",
  "Приголомшений",
  "Скований",
  "Сліпий",
];

export function abilityMod(score) {
  const n = Number(score);
  return Math.floor(((Number.isFinite(n) ? n : 10) - 10) / 2);
}

export function fmtMod(mod) {
  return mod >= 0 ? `+${mod}` : `${mod}`;
}

export function profBonusForLevel(level) {
  const lvl = Math.max(1, Math.min(20, Number(level) || 1));
  return Math.ceil(lvl / 4) + 1;
}

export function uid(prefix = "id") {
  if (crypto.randomUUID) return `${prefix}_${crypto.randomUUID().slice(0, 8)}`;
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export function createEmptyCharacter(overrides = {}) {
  const id = overrides.id || uid("pc");
  return {
    id,
    name: "Новий герой",
    race: "Людина",
    className: "Воїн",
    level: 1,
    ac: 14,
    hp: 12,
    maxHp: 12,
    tempHp: 0,
    speed: 30,
    initiativeBonus: 0,
    inspiration: false,
    hitDice: "1d10",
    hitDiceUsed: 0,
    deathSaves: { success: 0, fail: 0 },
    spellAbility: "int",
    abilities: { str: 14, dex: 12, con: 14, int: 10, wis: 10, cha: 10 },
    saves: { str: true, dex: false, con: true, int: false, wis: false, cha: false },
    skills: {}, // 0 = none, 1 = prof, 2 = expertise
    attacks: [
      { name: "Довгий меч", ability: "melee", prof: true, bonus: 0, damage: "1d8", type: "рублячий" },
    ],
    spellSlots: {
      1: { max: 0, used: 0 },
      2: { max: 0, used: 0 },
      3: { max: 0, used: 0 },
      4: { max: 0, used: 0 },
      5: { max: 0, used: 0 },
      6: { max: 0, used: 0 },
      7: { max: 0, used: 0 },
      8: { max: 0, used: 0 },
      9: { max: 0, used: 0 },
    },
    spells: "",
    inventory: "",
    coins: { gp: 15, sp: 0, cp: 0 },
    notes: "",
    tokenId: null,
    tokenAsset: "",
    faction: "party",
    ownerId: null,
    ownerName: "",
    updatedAt: Date.now(),
    ...overrides,
  };
}

export function createEmptyNpc(overrides = {}) {
  const id = overrides.id || uid("npc");
  return {
    id,
    name: "Новий NPC",
    sizeType: "Середній гуманоїд",
    cr: "1/4",
    ac: 12,
    hp: 11,
    maxHp: 11,
    speed: "30 фт.",
    abilities: { str: 10, dex: 12, con: 10, int: 10, wis: 10, cha: 10 },
    savesText: "",
    skillsText: "",
    traits: "",
    actions: [
      { name: "Короткий меч", hit: 4, damage: "1d6+2", note: "колючий" },
    ],
    notes: "",
    tokenId: null,
    tokenAsset: "",
    faction: "monsters",
    updatedAt: Date.now(),
    ...overrides,
  };
}

export const NPC_TEMPLATES = {
  goblin: {
    name: "Гоблін",
    sizeType: "Маленький гуманоїд (гобліноїд)",
    cr: "1/4 (50 XP)",
    ac: 15,
    hp: 7,
    maxHp: 7,
    speed: "30 фт.",
    abilities: { str: 8, dex: 14, con: 10, int: 10, wis: 8, cha: 8 },
    skillsText: "Скритність +6",
    traits: "Спритна втеча: може виконати Відхід або Ховання бонусною дією.",
    actions: [
      { name: "Скімітар", hit: 4, damage: "1d6+2", note: "рублячий" },
      { name: "Короткий лук", hit: 4, damage: "1d6+2", note: "колючий, 80/320 фт." },
    ],
    notes: "Шкіряний обладунок та щит.",
  },
  bandit: {
    name: "Розбійник",
    sizeType: "Середній гуманоїд",
    cr: "1/8 (25 XP)",
    ac: 12,
    hp: 11,
    maxHp: 11,
    speed: "30 фт.",
    abilities: { str: 11, dex: 12, con: 12, int: 10, wis: 10, cha: 10 },
    skillsText: "Залякування +2",
    traits: "",
    actions: [
      { name: "Скімітар", hit: 3, damage: "1d6+1", note: "рублячий" },
      { name: "Легкий арбалет", hit: 3, damage: "1d8+1", note: "колючий, 80/320 фт." },
    ],
    notes: "Часто діють групами на дорогах або в тавернах.",
  },
  wolf: {
    name: "Вовк",
    sizeType: "Середній звір",
    cr: "1/4 (50 XP)",
    ac: 13,
    hp: 11,
    maxHp: 11,
    speed: "40 фт.",
    abilities: { str: 12, dex: 15, con: 12, int: 3, wis: 12, cha: 6 },
    skillsText: "Сприйняття +3, Скритність +4",
    traits: "Тактика зграї: перевага на атаку, якщо союзник поруч з ціллю. Гострий нюх і слух.",
    actions: [
      { name: "Укус", hit: 4, damage: "2d4+2", note: "колючий, СЛ 11 Сили або збитий з ніг" },
    ],
    notes: "",
  },
  innkeeper: {
    name: "Трактирник",
    sizeType: "Середній гуманоїд (мирний)",
    cr: "0 (10 XP)",
    ac: 10,
    hp: 9,
    maxHp: 9,
    speed: "30 фт.",
    abilities: { str: 11, dex: 10, con: 11, int: 11, wis: 13, cha: 12 },
    skillsText: "Проникливість +3, Переконання +3",
    traits: "Знає всі місцеві чутки та останні новини міста.",
    actions: [
      { name: "Дубинка під прилавком", hit: 2, damage: "1d4", note: "дроблячий" },
    ],
    faction: "allies",
    notes: "Дружній NPC для соціальних сцен.",
  },
  skeleton: {
    name: "Скелет",
    sizeType: "Середня нежить",
    cr: "1/4 (50 XP)",
    ac: 13,
    hp: 13,
    maxHp: 13,
    speed: "30 фт.",
    abilities: { str: 10, dex: 14, con: 15, int: 6, wis: 8, cha: 5 },
    skillsText: "Уразливість: дробляча; Імунітет: отрута, виснаження",
    traits: "Темний зір 60 фт.",
    actions: [
      { name: "Короткий меч", hit: 4, damage: "1d6+2", note: "колючий" },
      { name: "Короткий лук", hit: 4, damage: "1d6+2", note: "колючий, 80/320 фт." },
    ],
    notes: "Охоронець гробниць та підземель.",
  },
  zombie: {
    name: "Зомбі",
    sizeType: "Середня нежить",
    cr: "1/4 (50 XP)",
    ac: 8,
    hp: 22,
    maxHp: 22,
    speed: "20 фт.",
    abilities: { str: 13, dex: 6, con: 16, int: 3, wis: 6, cha: 5 },
    skillsText: "Рятувальний кидок МУД +0; Імунітет: отрута",
    traits: "Стійкість нежиті: при падінні до 0 ХП кидок СТА СЛ 5 + шкода (не крит/світло), щоб залишитись із 1 ХП.",
    actions: [
      { name: "Удар", hit: 3, damage: "1d6+1", note: "дроблячий" },
    ],
    notes: "",
  },
  orc: {
    name: "Орк",
    sizeType: "Середній гуманоїд (орк)",
    cr: "1/2 (100 XP)",
    ac: 13,
    hp: 15,
    maxHp: 15,
    speed: "30 фт.",
    abilities: { str: 16, dex: 12, con: 16, int: 7, wis: 11, cha: 10 },
    skillsText: "Залякування +2",
    traits: "Агресія: бонусною дією може рухатись на повну швидкість до ворога. Темний зір 60 фт.",
    actions: [
      { name: "Велика сокира", hit: 5, damage: "1d12+3", note: "рублячий" },
      { name: "Спис", hit: 5, damage: "1d6+3", note: "колючий, 30/120 фт." },
    ],
    notes: "",
  },
  guard: {
    name: "Стражник",
    sizeType: "Середній гуманоїд",
    cr: "1/8 (25 XP)",
    ac: 16,
    hp: 11,
    maxHp: 11,
    speed: "30 фт.",
    abilities: { str: 13, dex: 12, con: 12, int: 10, wis: 11, cha: 10 },
    skillsText: "Сприйняття +2",
    traits: "Кольчужна сорочка та щит.",
    actions: [
      { name: "Спис", hit: 3, damage: "1d6+1", note: "колючий" },
    ],
    faction: "allies",
    notes: "Міська варта або охорона каравану.",
  },
  giantSpider: {
    name: "Гігантський павук",
    sizeType: "Великий звір",
    cr: "1 (200 XP)",
    ac: 14,
    hp: 26,
    maxHp: 26,
    speed: "30 фт., лазіння 30 фт.",
    abilities: { str: 14, dex: 16, con: 12, int: 2, wis: 11, cha: 4 },
    skillsText: "Скритність +7",
    traits: "Павуче лазіння: може ходити по стінах і стелі. Чуття павутини.",
    actions: [
      { name: "Укус", hit: 5, damage: "1d8+3", note: "+2d8 отрути (СЛ 11 СТА навпіл)" },
      { name: "Павутина (5–6)", hit: 5, damage: "0", note: "ціль скована, СЛ 12 СИЛ щоб вирватись" },
    ],
    notes: "",
  },
};

/** OBR keeps under 16 kB of metadata per room for everything together; leave a small margin. */
export const ROOM_LIMIT_BYTES = 15500;
const ROLLS_IN_ROOM = 12;
const ROLLS_IN_MEMORY = 40;
const SETTLE_MS = 3000;

const CHAR_PREFIX = `${NS}/char/`;
const charKey = (id) => `${CHAR_PREFIX}${id}`;

const byteLength = (value) => new TextEncoder().encode(JSON.stringify(value)).length;

/** Shallow-merges `patch` into `base`, deleting keys whose value is `undefined`. */
function mergeMeta(base, patch) {
  const out = { ...(base || {}) };
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === undefined) delete out[k];
    else out[k] = v;
  }
  return out;
}

function generateTextToken() {
  const bytes = new Uint8Array(12);
  if (globalThis.crypto?.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i++) bytes[i] = Math.floor(Math.random() * 256);
  }
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function computeTextHash(c) {
  const s = String(c?.spells ?? "");
  const i = String(c?.inventory ?? "");
  const n = String(c?.notes ?? "");
  if (!s && !i && !n) return "";
  return textChecksum(JSON.stringify({ s, i, n }));
}

function shortenTokenAsset(url) {
  const str = String(url || "");
  if (str.startsWith(GH_TOKEN_PREFIX)) return `@gh/${str.slice(GH_TOKEN_PREFIX.length)}`;
  return str;
}

function expandTokenAsset(url) {
  const str = String(url || "");
  if (str.startsWith("@gh/")) return `${GH_TOKEN_PREFIX}${str.slice(4)}`;
  return str;
}

function packSharedHandouts(map) {
  const out = {};
  for (const [id, h] of Object.entries(map || {})) {
    if (!h || typeof h !== "object") continue;
    const copy = { ...h };
    const body = typeof copy.body === "string" ? copy.body : "";
    if (body.length > HANDOUT_ZIP_THRESHOLD && !copy.hz) {
      try {
        const hz = zipText(body);
        if (unzipText(hz) === body) {
          copy.hz = hz;
          delete copy.body;
        }
      } catch {
        // leave plain body if compression fails
      }
    }
    out[id] = copy;
  }
  return out;
}

function unpackSharedHandouts(map) {
  const out = {};
  for (const [id, h] of Object.entries(map || {})) {
    if (!h || typeof h !== "object") continue;
    const copy = { ...h };
    if (copy.hz && !copy.body) {
      try {
        copy.body = unzipText(copy.hz);
      } catch (err) {
        console.warn(`Failed to unpack handout ${id}:`, err);
      }
    }
    out[id] = copy;
  }
  return out;
}

/** Field values that are not worth storing in the room: they are filled back in on reading. */
const NEUTRAL_FIELDS = {
  tempHp: 0,
  initiativeBonus: 0,
  inspiration: false,
  hitDiceUsed: 0,
  deathSaves: { success: 0, fail: 0 },
  saves: {},
  skills: {},
  attacks: [],
  spellSlots: {},
  spells: "",
  inventory: "",
  coins: {},
  notes: "",
  tokenId: null,
  tokenAsset: "",
  faction: "party",
  ownerId: null,
  ownerName: "",
};

function pickTruthy(obj) {
  return Object.fromEntries(Object.entries(obj || {}).filter(([, v]) => v));
}

/** Packs only the compact hero core into `OBR.room`; heavy texts live in `textSync`. */
function packCharacter(c) {
  const slim = {
    ...c,
    tokenAsset: shortenTokenAsset(c.tokenAsset),
    saves: pickTruthy(c.saves),
    skills: pickTruthy(c.skills),
    coins: pickTruthy(c.coins),
    spellSlots: Object.fromEntries(Object.entries(c.spellSlots || {}).filter(([, s]) => s?.max || s?.used)),
  };
  delete slim.id;
  delete slim.spells;
  delete slim.inventory;
  delete slim.notes;
  delete slim.z;
  delete slim.textsUpdatedAt;
  delete slim._tv;
  delete slim._th;
  for (const [key, neutral] of Object.entries(NEUTRAL_FIELDS)) {
    if (slim[key] === undefined || JSON.stringify(slim[key]) === JSON.stringify(neutral)) delete slim[key];
  }
  const tv = Number(c.textsUpdatedAt ?? c._tv) || 0;
  const th = typeof c._th === "string" && c._th ? c._th : computeTextHash(c);
  if (tv > 0) slim.tv = tv;
  if (th) slim.th = th;
  return slim;
}

function hasInlineTexts(stored) {
  if (!stored || typeof stored !== "object") return false;
  return Boolean(stored.z || stored.spells || stored.inventory || stored.notes);
}

function unpackCharacter(stored, id) {
  const packed = unzipSheetTexts(stored || {});
  const base = createEmptyCharacter({ id });
  const inlineSpells = typeof packed.spells === "string" ? packed.spells : "";
  const inlineInv = typeof packed.inventory === "string" ? packed.inventory : "";
  const inlineNotes = typeof packed.notes === "string" ? packed.notes : "";
  const hasInline = Boolean(inlineSpells || inlineInv || inlineNotes);
  const packedTv = Number(packed.tv) || 0;
  const inlineTv = hasInline ? packedTv || Number(packed.updatedAt) || 1 : packedTv;
  const packedTh = typeof packed.th === "string" ? packed.th : "";

  if (hasInline) {
    textSync.ingest(
      id,
      {
        spells: inlineSpells,
        inventory: inlineInv,
        notes: inlineNotes,
        tv: inlineTv,
        th: packedTh || computeTextHash({ spells: inlineSpells, inventory: inlineInv, notes: inlineNotes }),
      },
      { persist: true, notify: false }
    );
  }

  const cached = textSync.get(id);
  const useCache = Boolean(cached && (!hasInline || cached.tv >= inlineTv));
  const spells = useCache ? cached.spells : inlineSpells;
  const inventory = useCache ? cached.inventory : inlineInv;
  const notes = useCache ? cached.notes : inlineNotes;
  const textsUpdatedAt = Math.max(packedTv, cached?.tv || 0, hasInline ? inlineTv : 0);
  const th = packedTh || (useCache ? cached.th : computeTextHash({ spells, inventory, notes }));

  const { tv: _dropTv, th: _dropTh, z: _dropZ, ...rest } = packed;
  return {
    ...base,
    ...structuredClone(NEUTRAL_FIELDS),
    ...rest,
    id,
    tokenAsset: expandTokenAsset(rest.tokenAsset),
    spells,
    inventory,
    notes,
    textsUpdatedAt,
    _tv: packedTv,
    _th: th,
    deathSaves: { success: 0, fail: 0, ...rest.deathSaves },
    coins: { gp: 0, sp: 0, cp: 0, ...rest.coins },
    spellSlots: { ...base.spellSlots, ...rest.spellSlots },
    updatedAt: rest.updatedAt || 0,
  };
}

function packRoll(r) {
  const breakdown = String(r.breakdown ?? "");
  const packed = {
    id: r.id,
    timestamp: r.timestamp,
    roller: r.roller,
    label: r.label,
    formula: r.formula,
    total: r.total,
    breakdown: breakdown.length > 140 ? `${breakdown.slice(0, 140)}…` : breakdown,
  };
  if (r.isCrit) packed.isCrit = true;
  if (r.isFumble) packed.isFumble = true;
  if (r.pairOf) packed.pairOf = r.pairOf;
  if (r.defenseTag) packed.defenseTag = String(r.defenseTag);
  if (r.defenseKind) packed.defenseKind = String(r.defenseKind);
  if (Number.isFinite(r.effectiveTotal)) packed.effectiveTotal = r.effectiveTotal;
  if (r.kind === "card") {
    // A shown card: the room keeps a short copy (the full text went out live)
    const text = String(r.text || "");
    packed.kind = "card";
    packed.text = text.length > 280 ? `${text.slice(0, 280)}…` : text;
  }
  return packed;
}

/** Joins two notes without losing or duplicating text. */
function mergeNotes(current, incoming) {
  const a = String(current || "").trim();
  const b = String(incoming || "").trim();
  if (!b || a.includes(b)) return String(current || "");
  if (!a || b.includes(a)) return String(incoming);
  return `${a}\n\n${b}`;
}

/** Joins two id -> item maps; on a conflict the more recently edited item wins. */
function mergeById(a, b) {
  const merged = { ...a };
  for (const [id, item] of Object.entries(b)) {
    if (!merged[id] || (item.updatedAt || 0) > (merged[id].updatedAt || 0)) merged[id] = item;
  }
  return merged;
}

const newEntryId = () => uid("cmb");

export const DEFAULT_FACTIONS = {
  groups: [
    { id: "party", name: "Партія", color: "#5c7cfa" },
    { id: "allies", name: "Союзники", color: "#4ac26b" },
    { id: "monsters", name: "Вороги", color: "#e5534b" },
    { id: "bandits", name: "Бандити", color: "#e2a43b" },
    { id: "neutral", name: "Нейтральні", color: "#8e96b0" },
  ],
  hostilePairs: [
    ["party", "monsters"],
    ["party", "bandits"],
    ["allies", "monsters"],
    ["allies", "bandits"],
    ["monsters", "bandits"],
  ],
  aggroRadius: 6,
  autoAggro: true,
  autoTurns: true,
  autoDamage: true,
};

export function normalizeFactions(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const byId = new Map();
  for (const g of Array.isArray(src.groups) ? src.groups : DEFAULT_FACTIONS.groups) {
    if (g?.id && g?.name) {
      byId.set(String(g.id), { id: String(g.id), name: String(g.name), color: g.color || "#8e96b0" });
    }
  }
  for (const req of ["party", "monsters", "neutral"]) {
    if (!byId.has(req)) {
      const def = DEFAULT_FACTIONS.groups.find((g) => g.id === req);
      byId.set(req, { ...def });
    }
  }
  const validIds = new Set(byId.keys());
  const pairsRaw = Array.isArray(src.hostilePairs) ? src.hostilePairs : DEFAULT_FACTIONS.hostilePairs;
  const seenPairs = new Set();
  const hostilePairs = [];
  for (const p of pairsRaw) {
    if (!Array.isArray(p) || p.length !== 2) continue;
    const [a, b] = [String(p[0]), String(p[1])];
    if (a === b || a === "neutral" || b === "neutral" || !validIds.has(a) || !validIds.has(b)) continue;
    const key = a < b ? `${a}|${b}` : `${b}|${a}`;
    if (!seenPairs.has(key)) {
      seenPairs.add(key);
      hostilePairs.push([a, b]);
    }
  }
  const rad = Number(src.aggroRadius);
  return {
    groups: [...byId.values()],
    hostilePairs,
    aggroRadius: Number.isFinite(rad) ? Math.max(1, Math.min(30, Math.round(rad))) : DEFAULT_FACTIONS.aggroRadius,
    autoAggro: src.autoAggro !== undefined ? Boolean(src.autoAggro) : DEFAULT_FACTIONS.autoAggro,
    autoTurns: src.autoTurns !== undefined ? Boolean(src.autoTurns) : DEFAULT_FACTIONS.autoTurns,
    autoDamage: src.autoDamage !== undefined ? Boolean(src.autoDamage) : DEFAULT_FACTIONS.autoDamage,
  };
}

function emptyGmData() {
  return {
    gmId: uid("gm"),
    updatedAt: 0,
    npcs: {},
    handouts: {},
    gmNotes: "",
    combat: structuredClone(EMPTY_COMBAT),
    combatUpdatedAt: 0,
    factions: structuredClone(DEFAULT_FACTIONS),
  };
}

function readGmData(raw) {
  const base = emptyGmData();
  return {
    gmId: raw.gmId || base.gmId,
    updatedAt: Number(raw.updatedAt) || 0,
    npcs: Object.fromEntries(
      Object.entries(raw.npcs || {})
        .filter(([, n]) => n && typeof n === "object")
        .map(([id, n]) => [n.id || id, createEmptyNpc({ ...n, id: n.id || id })])
    ),
    handouts: raw.handouts || {},
    gmNotes: typeof raw.gmNotes === "string" ? raw.gmNotes : "",
    combat: normalizeCombat(raw.combat, newEntryId),
    combatUpdatedAt: Number(raw.combatUpdatedAt) || 0,
    factions: normalizeFactions(raw.factions),
  };
}

/**
 * Where the data lives:
 *  - characters, shared handouts, the visible part of the combat and the last rolls are in the
 *    room metadata, which every player can read;
 *  - NPCs, GM notes, hidden handouts and the full combat stay on the GM's computer
 *    (localStorage, plus rooms/*.json and state.json on the local server).
 */
class HubStore {
  constructor() {
    this.role = OBR.isAvailable ? "PLAYER" : "GM";
    this.playerName = "ГМ";
    this.playerId = null;
    this.roomId = null;

    this.characters = {};
    this.rolls = [];
    this.rollsClearedAt = 0;
    this.secretRolls = this._loadSecretRolls();
    // A second window of the same client (the dice window): reads and rolls, never does the GM's chores
    this.passive = false;
    this.publicHandouts = {};
    this.publicCombat = null;
    this.publicAssetBase = "";
    this.roomTextToken = "";
    this.gm = emptyGmData();

    this.lastMeta = {};
    this.pending = new Map(); // key -> value waiting to be written
    this.inflight = new Map(); // key -> value being written right now
    this.unsaved = new Set(); // keys whose last write failed: the local value wins
    this.settling = new Set(); // written keys whose echo has not come back yet
    this.waiters = [];
    this.flushing = false;
    this.reconcileTimer = null;

    this.deletedHandouts = new Set();
    this.legacyAbsorbed = false;
    this.legacyStripping = false;
    this.localSaveOk = true;
    this.serverConnected = false;

    this.listeners = new Set();
    this.rollListeners = new Set();
    this.handoutListeners = new Set();
    this.hpListeners = new Set();
    this.initialized = false;
  }

  get isGM() {
    return this.role === "GM";
  }

  // --- Local storage ---

  _loadSecretRolls() {
    try {
      const raw = localStorage.getItem(SECRET_ROLLS_KEY);
      return raw ? JSON.parse(raw) : [];
    } catch {
      return [];
    }
  }

  _saveSecretRolls() {
    try {
      localStorage.setItem(SECRET_ROLLS_KEY, JSON.stringify(this.secretRolls.slice(0, 30)));
    } catch {
      // ignore
    }
  }

  _gmStorageKey() {
    return `${GM_STORAGE_PREFIX}${this.roomId || "default"}`;
  }

  _loadGmData() {
    try {
      const raw = localStorage.getItem(this._gmStorageKey());
      if (raw) this.gm = readGmData(JSON.parse(raw));
    } catch (err) {
      console.warn("Failed to read GM data:", err);
    }
  }

  _saveGmData() {
    this.gm.updatedAt = Math.max(Date.now(), this.gm.updatedAt + 1);
    if (!OBR.isAvailable) return; // saved together with everything else in _saveLocalFallback
    try {
      localStorage.setItem(this._gmStorageKey(), JSON.stringify(this.gm));
      this.localSaveOk = true;
    } catch {
      this.localSaveOk = false;
    }
  }

  _loadLocalFallback() {
    try {
      const raw = localStorage.getItem(LOCAL_STORAGE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      this.characters = Object.fromEntries(
        Object.entries(parsed.characters || {}).map(([id, c]) => [id, createEmptyCharacter({ ...c, id })])
      );
      this.rolls = parsed.rolls || [];
      this.gm = readGmData(parsed);
    } catch {
      // ignore
    }
  }

  _saveLocalFallback() {
    try {
      localStorage.setItem(
        LOCAL_STORAGE_KEY,
        JSON.stringify({ ...this.gm, characters: this.characters, rolls: this.rolls })
      );
    } catch {
      // ignore
    }
  }

  // --- Reading the room ---

  _applyMetadata(meta) {
    if (!meta) return;
    this.lastMeta = meta;
    if (typeof meta[KEY_TEXT_TOKEN] === "string" && meta[KEY_TEXT_TOKEN]) {
      this.roomTextToken = meta[KEY_TEXT_TOKEN];
    }
    this._applyCharacters(meta);
    this._applyRolls(meta[KEY_ROLLS]);
    this.publicHandouts = unpackSharedHandouts(meta[KEY_HANDOUTS] || {});
    this.publicCombat = meta[KEY_COMBAT] || null;
    this.publicAssetBase = typeof meta[KEY_ASSET_BASE] === "string" ? meta[KEY_ASSET_BASE] : "";
    textSync.setContext({
      isGM: this.isGM,
      passive: this.passive,
      publicAssetBase: this.publicAssetBase,
      textToken: this.roomTextToken,
    });
    textSync.ensureSynced(this.characters);
    if (this.isGM && !this.passive) {
      this._absorbLegacy(meta);
      this._yieldCombatIfTakenOver();
    }
  }

  _applyCharacters(meta) {
    const incoming = {};
    for (const [id, c] of Object.entries(meta[KEY_CHARACTERS] || {})) {
      if (c) incoming[id] = createEmptyCharacter({ ...c, id });
    }
    for (const [key, value] of Object.entries(meta)) {
      if (!key.startsWith(CHAR_PREFIX)) continue;
      const id = key.slice(CHAR_PREFIX.length);
      if (value) incoming[id] = unpackCharacter(value, id);
      else delete incoming[id];
    }

    const next = {};
    for (const id of new Set([...Object.keys(this.characters), ...Object.keys(incoming)])) {
      const key = charKey(id);
      const local = this.characters[id];
      const remote = incoming[id];
      let chosen = remote;
      if (this.pending.has(key) || this.inflight.has(key) || this.unsaved.has(key)) {
        chosen = local;
      } else if (this.settling.has(key)) {
        const caughtUp = local ? remote && remote.updatedAt >= local.updatedAt : !remote;
        if (caughtUp) this.settling.delete(key);
        else chosen = local;
      }
      if (chosen) next[id] = chosen;
    }
    this.characters = next;
  }

  _applyRolls(stored) {
    if (!stored) return;
    this.rollsClearedAt = Math.max(this.rollsClearedAt, Number(stored.clearedAt) || 0);
    this._mergeRolls(stored.history || []);
  }

  _mergeRolls(incoming) {
    const byId = new Map();
    for (const r of [...incoming, ...this.rolls]) {
      if (r && (r.timestamp || 0) > this.rollsClearedAt) byId.set(r.id, r);
    }
    this.rolls = [...byId.values()].sort((a, b) => b.timestamp - a.timestamp).slice(0, ROLLS_IN_MEMORY);
  }

  // --- Moving secrets of older versions out of the room ---

  _hasInlineCharTexts(meta) {
    return Object.entries(meta || {}).some(([k, v]) => k.startsWith(CHAR_PREFIX) && hasInlineTexts(v));
  }

  _hasUncompressedHandouts(meta) {
    return Object.values(meta?.[KEY_HANDOUTS] || {}).some(
      (h) => h && h.shared && typeof h.body === "string" && h.body.length > HANDOUT_ZIP_THRESHOLD && !h.hz
    );
  }

  _hasLegacy(meta) {
    return Boolean(
      meta[KEY_CHARACTERS] ||
        meta[KEY_NPCS] ||
        meta[KEY_GM_NOTES] ||
        (meta[KEY_COMBAT] && meta[KEY_COMBAT].v !== 2) ||
        Object.values(meta[KEY_HANDOUTS] || {}).some((h) => h && !h.shared)
    );
  }

  _needsRoomCleanup(meta) {
    return Boolean(
      this._hasLegacy(meta) ||
        this._hasInlineCharTexts(meta) ||
        this._hasUncompressedHandouts(meta) ||
        (this.isGM && !meta[KEY_TEXT_TOKEN])
    );
  }

  _absorbLegacy(meta) {
    if (this.legacyAbsorbed) return;
    this.legacyAbsorbed = true;
    if (!this._hasLegacy(meta)) return;
    const old = readGmData({
      npcs: meta[KEY_NPCS],
      handouts: meta[KEY_HANDOUTS],
      gmNotes: meta[KEY_GM_NOTES],
      combat: meta[KEY_COMBAT]?.v === 2 ? null : meta[KEY_COMBAT],
    });
    this.gm.npcs = { ...old.npcs, ...this.gm.npcs };
    this.gm.handouts = { ...old.handouts, ...this.gm.handouts };
    this.gm.gmNotes = mergeNotes(this.gm.gmNotes, old.gmNotes);
    if (!this.gm.combat.entries.length) this.gm.combat = old.combat;
  }

  /** Migrates legacy keys, inline character texts, uncompressed handouts and missing textToken. */
  async stripLegacy() {
    if (!OBR.isAvailable || !this.isGM || this.passive || this.legacyStripping) return;
    if (!this._needsRoomCleanup(this.lastMeta)) return;
    this.legacyStripping = true;
    try {
      const patch = {};
      const canStripGmSecrets = this.localSaveOk || this.serverConnected;

      if (!this.roomTextToken) {
        this.roomTextToken = generateTextToken();
      }
      if (!this.lastMeta[KEY_TEXT_TOKEN]) {
        patch[KEY_TEXT_TOKEN] = this.roomTextToken;
      }

      if (this.lastMeta[KEY_CHARACTERS] || this._hasInlineCharTexts(this.lastMeta)) {
        for (const [id, c] of Object.entries(this.characters)) {
          const tv = Number(c.textsUpdatedAt ?? c._tv) || 0;
          const th = c._th || computeTextHash(c);
          if (c.spells || c.inventory || c.notes) {
            textSync.ingest(
              id,
              {
                spells: c.spells,
                inventory: c.inventory,
                notes: c.notes,
                tv: tv || c.updatedAt || 1,
                th,
              },
              { persist: true, notify: false }
            );
          }
          const updatedChar = {
            ...c,
            textsUpdatedAt: tv || (c.spells || c.inventory || c.notes ? c.updatedAt || 1 : 0),
            _th: th,
          };
          this.characters[id] = updatedChar;
          patch[charKey(id)] = packCharacter(updatedChar);
        }
        textSync.scheduleSceneVault(this.characters);
      }

      if (canStripGmSecrets) {
        if (this._hasLegacy(this.lastMeta) || this._hasUncompressedHandouts(this.lastMeta)) {
          patch[KEY_HANDOUTS] = this._sharedHandouts();
        }
        if (this._hasLegacy(this.lastMeta)) {
          patch[KEY_COMBAT] = this._combatForPlayers();
          for (const key of LEGACY_KEYS) if (this.lastMeta[key] !== undefined) patch[key] = undefined;
        }
      } else if (this._hasUncompressedHandouts(this.lastMeta)) {
        patch[KEY_HANDOUTS] = packSharedHandouts(this.publicHandouts);
      }

      if (Object.keys(patch).length > 0) {
        await this._commit(patch);
        textSync.setContext({
          isGM: this.isGM,
          passive: this.passive,
          publicAssetBase: this.publicAssetBase,
          textToken: this.roomTextToken,
        });
      }
    } finally {
      this.legacyStripping = false;
    }
  }

  // --- Start ---

  async init() {
    if (this.initialized) return;
    this.initialized = true;

    if (!OBR.isAvailable) {
      this._loadLocalFallback();
      this.emit();
      return;
    }

    await new Promise((resolve) => OBR.onReady(resolve));
    try {
      this.role = await OBR.player.getRole();
      this.playerId = OBR.player.id;
      this.playerName = (await OBR.player.getName()) || (this.isGM ? "ГМ" : "Гравець");
    } catch (err) {
      console.warn("Failed to read player info:", err);
    }
    this.roomId = OBR.room?.id || null;
    if (this.isGM) this._loadGmData();

    await textSync.init({
      roomId: this.roomId,
      isGM: this.isGM,
      passive: this.passive,
      getCharacters: () => this.characters,
      onUpdate: (charId, entry) => {
        const cur = this.characters[charId];
        if (!cur) return;
        this.characters = {
          ...this.characters,
          [charId]: {
            ...cur,
            spells: entry.spells,
            inventory: entry.inventory,
            notes: entry.notes,
            textsUpdatedAt: Math.max(cur.textsUpdatedAt || 0, entry.tv || 0),
            _th: entry.th || cur._th || "",
          },
        };
        if (this.isGM && !this.passive) {
          textSync.scheduleSceneVault(this.characters);
        }
        this.emit();
      },
    });

    try {
      this._applyMetadata(await OBR.room.getMetadata());
    } catch (err) {
      console.warn("Failed to read room metadata:", err);
    }

    if (this.isGM && !this.passive) {
      this.stripLegacy().catch((err) => console.warn("Legacy migration skipped:", err));
    }

    OBR.room.onMetadataChange((meta) => {
      this._applyMetadata(meta);
      this.emit();
    });

    OBR.player.onChange((player) => {
      if (player?.name) this.playerName = player.name;
      if (player?.role && player.role !== this.role) {
        this.role = player.role;
        this.gm = emptyGmData();
        this.legacyAbsorbed = false;
        if (this.isGM) this._loadGmData();
        textSync.setContext({ isGM: this.isGM, passive: this.passive });
        this._applyMetadata(this.lastMeta);
      }
      this.emit();
    });

    OBR.broadcast.onMessage(CHANNEL_ROLL, (event) => {
      if (!event?.data) return;
      this._mergeRolls([event.data]);
      this.emit();
      this.rollListeners.forEach((cb) => cb(event.data));
    });

    OBR.broadcast.onMessage(CHANNEL_HANDOUT, (event) => {
      if (event?.data) this.handoutListeners.forEach((cb) => cb(event.data));
    });

    OBR.broadcast.onMessage(CHANNEL_NPC_SAY, (event) => {
      const { name, text } = event?.data || {};
      if (!text) return;
      OBR.notification.show(`${String(name || "NPC").slice(0, 60)}: «${String(text).slice(0, 300)}»`, "INFO").catch(() => {});
    });

    OBR.broadcast.onMessage(CHANNEL_COMBAT_JOIN, (event) => {
      const { characterId, initiative } = event?.data || {};
      if (this.isGM && !this.passive && !this._isCombatForeign() && this.characters[characterId]) {
        this.putCharacterInCombat(characterId, Number(initiative) || 0);
      }
    });

    // Another tab of the same GM changed the data
    window.addEventListener("storage", (event) => {
      if (this.isGM && event.key === this._gmStorageKey() && event.newValue) {
        this._loadGmData();
        this.emit();
      }
    });

    this.emit();
  }

  // --- Subscriptions ---

  subscribe(cb) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  onRollBroadcast(cb) {
    this.rollListeners.add(cb);
    return () => this.rollListeners.delete(cb);
  }

  onHandoutBroadcast(cb) {
    this.handoutListeners.add(cb);
    return () => this.handoutListeners.delete(cb);
  }

  /** Fires when this client changes HP: cb({ kind, sheet, entry }). */
  onHpChange(cb) {
    this.hpListeners.add(cb);
    return () => this.hpListeners.delete(cb);
  }

  _hpChanged(event) {
    this.hpListeners.forEach((cb) => cb(event));
  }

  emit() {
    this.listeners.forEach((cb) => cb());
  }

  getSnapshot() {
    return {
      role: this.role,
      playerId: this.playerId,
      playerName: this.playerName,
      roomId: this.roomId,
      obrAvailable: OBR.isAvailable,
      characters: this.characters,
      npcs: this.isGM ? this.gm.npcs : {},
      combat: this._currentCombat(),
      factions: this.isGM ? this.gm.factions : structuredClone(DEFAULT_FACTIONS),
      handouts: this._currentHandouts(),
      gmNotes: this.isGM ? this.gm.gmNotes : "",
      rolls: this.getAllRolls(),
    };
  }

  getAllRolls() {
    const combined = this.isGM ? [...this.secretRolls, ...this.rolls] : [...this.rolls];
    combined.sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
    return combined.slice(0, ROLLS_IN_MEMORY);
  }

  /** How many bytes of the room limit are used now. */
  roomBytes() {
    return byteLength(this.lastMeta);
  }

  /** Detailed byte breakdown of the current `OBR.room` metadata. */
  roomUsageBreakdown() {
    const meta = this.lastMeta || {};
    const entryBytes = (k, v) => byteLength({ [k]: v }) - 2;
    const characters = [];
    let handoutsBytes = 0;
    let combatBytes = 0;
    let rollsBytes = 0;
    let otherOwnBytes = 0;
    let foreignExtensionsBytes = 0;

    for (const [k, v] of Object.entries(meta)) {
      const b = entryBytes(k, v);
      if (k.startsWith(CHAR_PREFIX)) {
        const id = k.slice(CHAR_PREFIX.length);
        characters.push({ id, name: this.characters[id]?.name || v?.name || id, bytes: b });
      } else if (k === KEY_HANDOUTS) {
        handoutsBytes += b;
      } else if (k === KEY_COMBAT) {
        combatBytes += b;
      } else if (k === KEY_ROLLS) {
        rollsBytes += b;
      } else if (k.startsWith(`${NS}/`)) {
        otherOwnBytes += b;
      } else {
        foreignExtensionsBytes += b;
      }
    }
    characters.sort((a, b) => b.bytes - a.bytes);
    return {
      totalBytes: byteLength(meta),
      limitBytes: ROOM_LIMIT_BYTES,
      characters,
      handoutsBytes,
      combatBytes,
      rollsBytes,
      otherOwnBytes,
      foreignExtensionsBytes,
    };
  }

  getCharSyncState(id) {
    const c = this.characters[id];
    const unsaved = this.unsaved.has(charKey(id));
    const textsLoading = c ? textSync.isMissing(id, c._tv ?? c.textsUpdatedAt ?? 0, c._th ?? "") : false;
    return { unsaved, textsLoading };
  }

  // --- Writing to the room ---

  /** Queues keys for writing. Only one write runs at a time; the latest value of a key wins. */
  _commit(patch) {
    if (!OBR.isAvailable) {
      this._saveLocalFallback();
      return Promise.resolve();
    }
    const keys = Object.keys(patch);
    if (keys.length === 0) return Promise.resolve();
    for (const key of keys) this.pending.set(key, patch[key]);
    return new Promise((resolve, reject) => {
      this.waiters.push({ keys, resolve, reject });
      this._flush();
    });
  }

  async _flush() {
    if (this.flushing) return;
    this.flushing = true;
    while (this.pending.size > 0) {
      const batch = this.pending;
      const waiters = this.waiters;
      this.pending = new Map();
      this.waiters = [];
      this.inflight = batch;
      const failed = await this._writeBatch(batch);
      for (const key of batch.keys()) {
        if (failed.has(key)) {
          this.unsaved.add(key);
        } else {
          this.unsaved.delete(key);
          if (key.startsWith(CHAR_PREFIX)) this.settling.add(key);
        }
      }
      this.inflight = new Map();
      for (const w of waiters) {
        const badKey = w.keys.find((k) => failed.has(k));
        if (badKey) w.reject(failed.get(badKey));
        else w.resolve();
      }
    }
    this.flushing = false;
    this._scheduleReconcile();
  }

  async _writeBatch(batch) {
    const failed = new Map();
    try {
      await this._send(Object.fromEntries(batch));
      return failed;
    } catch (err) {
      if (batch.size === 1) {
        failed.set([...batch.keys()][0], err);
        return failed;
      }
    }
    // Save whatever fits. Old keys are removed last, and only if their replacement was saved.
    const isRemoval = ([key, value]) => (value === undefined || value === null) && LEGACY_KEYS.includes(key);
    const items = [...batch].sort((a, b) => isRemoval(a) - isRemoval(b));
    for (const item of items) {
      const [key, value] = item;
      try {
        if (isRemoval(item) && failed.size > 0) throw [...failed.values()][0];
        await this._send({ [key]: value });
      } catch (err) {
        failed.set(key, err);
      }
    }
    return failed;
  }

  async _send(patch) {
    const fitted = this._fitToLimit(patch);
    await OBR.room.setMetadata(fitted);
    this.lastMeta = mergeMeta(this.lastMeta, fitted);
  }

  /** Offloads legacy inline texts, compresses handouts, then trims oldest rolls if room is full. */
  _fitToLimit(patch) {
    let merged = mergeMeta(this.lastMeta, patch);
    let size = byteLength(merged);
    if (size <= ROOM_LIMIT_BYTES) return patch;

    // Offload any legacy inline hero texts (plain or `z`) once cached in textSync
    const slimmed = {};
    for (const [key, value] of Object.entries(merged)) {
      if (!key.startsWith(CHAR_PREFIX) || !value || !hasInlineTexts(value)) continue;
      const id = key.slice(CHAR_PREFIX.length);
      const unpacked = unpackCharacter(value, id);
      const packed = packCharacter(unpacked);
      slimmed[key] = merged[key] = packed;
    }
    if (Object.keys(slimmed).length > 0) {
      patch = { ...patch, ...slimmed };
      size = byteLength(merged);
      if (size <= ROOM_LIMIT_BYTES) return patch;
    }

    // Compress any long shared handouts if still plain
    if (merged[KEY_HANDOUTS] && typeof merged[KEY_HANDOUTS] === "object") {
      const packedH = packSharedHandouts(merged[KEY_HANDOUTS]);
      if (byteLength(packedH) < byteLength(merged[KEY_HANDOUTS])) {
        merged[KEY_HANDOUTS] = packedH;
        patch = { ...patch, [KEY_HANDOUTS]: packedH };
        size = byteLength(merged);
        if (size <= ROOM_LIMIT_BYTES) return patch;
      }
    }

    const rolls = merged[KEY_ROLLS];
    if (rolls?.history?.length) {
      const history = [...rolls.history];
      while (size > ROOM_LIMIT_BYTES && history.length > 0) {
        history.pop();
        size = byteLength({ ...merged, [KEY_ROLLS]: { ...rolls, history } });
      }
      if (size <= ROOM_LIMIT_BYTES) return { ...patch, [KEY_ROLLS]: { ...rolls, history } };
    }
    throw new Error(
      `Кімната переповнена: потрібно ${(size / 1000).toFixed(1)} кБ, а Owlbear дає до 16 кБ. ` +
        "Зміну не збережено. Приховайте старі спільні хендаути або скоротіть кількість записів у трекері бою."
    );
  }

  /** After our writes settle, re-reads the room in case somebody edited the same thing meanwhile. */
  _scheduleReconcile() {
    clearTimeout(this.reconcileTimer);
    this.reconcileTimer = setTimeout(async () => {
      if (this.flushing) return;
      try {
        const meta = await OBR.room.getMetadata();
        if (this.flushing || this.pending.size > 0) return;
        this.settling.clear();
        this._applyMetadata(meta);
        this.emit();
      } catch (err) {
        console.warn("Failed to re-read room metadata:", err);
      }
    }, SETTLE_MS);
  }

  _requireGM() {
    if (!this.isGM) throw new Error("Це може робити лише ГМ.");
  }

  /** Saves GM-only data and publishes the part the players should see, if any. */
  async _commitGm(patch = {}) {
    this._saveGmData();
    this.emit();
    if (!this.localSaveOk && !this.serverConnected) {
      throw new Error(
        "Браузер не дозволяє зберігати дані ГМ. Запустіть start.bat, щоб вони зберігались у state.json."
      );
    }
    await this._commit(patch);
    await this.stripLegacy();
  }

  // --- Characters ---

  canEditCharacter(c) {
    return this.isGM || Boolean(c?.ownerId && c.ownerId === this.playerId);
  }

  _requireEdit(c) {
    if (this.canEditCharacter(c)) return;
    throw new Error(c.ownerId ? "Це герой іншого гравця." : "Спершу натисніть «Це мій герой».");
  }

  async _putCharacter(character) {
    const prev = this.characters[character.id];
    const now = Math.max(Date.now(), (prev?.updatedAt || 0) + 1);
    const next = { ...character, updatedAt: now };

    const textsChanged =
      !prev ||
      String(prev.spells ?? "") !== String(next.spells ?? "") ||
      String(prev.inventory ?? "") !== String(next.inventory ?? "") ||
      String(prev.notes ?? "") !== String(next.notes ?? "");
    const hasAnyText = Boolean(next.spells || next.inventory || next.notes);

    if (textsChanged || (hasAnyText && !next.textsUpdatedAt)) {
      const { tv, th } = textSync.saveLocalAndSync(
        next.id,
        { spells: next.spells, inventory: next.inventory, notes: next.notes },
        { tokenId: next.tokenId }
      );
      next.textsUpdatedAt = tv;
      next._tv = tv;
      next._th = th;
    } else if (prev) {
      next.textsUpdatedAt = prev.textsUpdatedAt || 0;
      next._tv = prev._tv || prev.textsUpdatedAt || 0;
      next._th = prev._th || computeTextHash(next);
    }

    // Always newer than the version it replaces, even if the players' clocks differ
    this.characters = { ...this.characters, [next.id]: next };
    const saved = this._commit({ [charKey(next.id)]: packCharacter(next) });
    this.emit();
    if (prev && (prev.hp !== next.hp || prev.maxHp !== next.maxHp)) this._hpChanged({ kind: "pc", sheet: next });
    await saved;
    return next;
  }

  async upsertCharacter(charData) {
    const existing = charData.id ? this.characters[charData.id] : null;
    if (existing) this._requireEdit(existing);
    const next = createEmptyCharacter({ ...(existing || {}), ...charData });
    if (!existing && !this.isGM) {
      next.ownerId = this.playerId;
      next.ownerName = this.playerName;
    }
    return this._putCharacter(next);
  }

  /** Applies a change to the current version of the character. patch: object or (character) => object. */
  async patchCharacter(id, patch) {
    const current = this.characters[id];
    if (!current) throw new Error("Цього героя вже видалено.");
    this._requireEdit(current);
    const prevHp = Number(current.hp) || 0;
    const changes = typeof patch === "function" ? patch(current) : patch;
    const next = { ...current, ...changes };
    if (changes.hp > 0 && changes.deathSaves === undefined) next.deathSaves = { success: 0, fail: 0 };
    const saved = await this._putCharacter(next);
    const nextHp = Number(next.hp) || 0;
    if (
      this.isGM &&
      !this.passive &&
      !this._isCombatForeign() &&
      ((prevHp > 0 && nextHp <= 0) || (prevHp <= 0 && nextHp > 0))
    ) {
      const entry = this.gm.combat.entries.find((e) => e.kind === "pc" && e.refId === id);
      if (entry) await this._syncUnconscious(entry.id, nextHp);
    }
    return saved;
  }

  async changeCharacterHp(id, delta, options = {}) {
    return this.patchCharacter(id, (c) => {
      const hp = Number(c.hp) || 0;
      const maxHp = Number(c.maxHp) || 0;
      const temp = Number(c.tempHp) || 0;
      if (delta >= 0) return { hp: Math.max(hp, Math.min(maxHp, hp + delta)) };
      const dmg = -delta;
      const absorbed = Math.min(temp, dmg);
      const hpDmg = dmg - absorbed;
      const nextHp = Math.max(0, hp - hpDmg);
      const patch = { hp: nextHp, tempHp: temp - absorbed };
      if (hpDmg > 0 && maxHp > 0 && hpDmg - hp >= maxHp) {
        // Massive damage (PHB p. 197): instant death
        patch.deathSaves = { success: 0, fail: 3 };
      } else if (hp <= 0 && hpDmg > 0) {
        // Taking damage at 0 HP (PHB p. 197): 1 death save fail, 2 on a crit
        const saves = { success: 0, fail: 0, ...c.deathSaves };
        const addFail = options.isCrit ? 2 : 1;
        patch.deathSaves = { ...saves, fail: Math.min(3, saves.fail + addFail) };
      }
      return patch;
    });
  }

  async claimCharacter(id) {
    const current = this.characters[id];
    if (!current || current.ownerId) throw new Error("Цей герой уже має гравця.");
    return this._putCharacter({ ...current, ownerId: this.playerId, ownerName: this.playerName });
  }

  async releaseCharacter(id) {
    return this.patchCharacter(id, { ownerId: null, ownerName: "" });
  }

  async deleteCharacter(id) {
    const current = this.characters[id];
    if (!current) return;
    this._requireEdit(current);
    const patch = { [charKey(id)]: undefined };
    const { combat } = this.gm;
    if (combat.entries.some((e) => e.refId === id)) {
      // The participant stays in the fight with the last known numbers
      const entries = combat.entries.map((e) => (e.refId === id ? { ...this._liveEntry(e), refId: null } : e));
      this._setCombat({ ...combat, entries });
      this._saveGmData();
      patch[KEY_COMBAT] = this._combatForPlayers();
    }
    const { [id]: _removed, ...rest } = this.characters;
    this.characters = rest;
    textSync.deleteChar(id);
    const saved = this._commit(patch);
    this.emit();
    await saved;
  }

  // --- NPCs (GM only) ---

  _soleEntryOf(npcId) {
    const entries = this.gm.combat.entries.filter((e) => e.kind === "npc" && e.refId === npcId);
    return entries.length === 1 ? entries[0] : null;
  }

  async upsertNpc(npcData) {
    this._requireGM();
    const existing = npcData.id ? this.gm.npcs[npcData.id] : null;
    const merged = createEmptyNpc({ ...(existing || {}), ...npcData, updatedAt: Date.now() });
    this.gm.npcs = { ...this.gm.npcs, [merged.id]: merged };

    const hpChanged = Boolean(existing) && (existing.hp !== merged.hp || existing.maxHp !== merged.maxHp);
    const entry = this._soleEntryOf(merged.id);
    const patch = {};
    if (entry && (hpChanged || existing?.ac !== merged.ac)) {
      const entryPatch = { hp: merged.hp, maxHp: merged.maxHp, ac: merged.ac };
      if (hpChanged) {
        const conds = Array.isArray(entry.conditions) ? entry.conditions : [];
        if (merged.hp <= 0 && !conds.includes("Без свідомості")) {
          entryPatch.conditions = [...conds, "Без свідомості"];
        } else if (merged.hp > 0 && conds.includes("Без свідомості")) {
          entryPatch.conditions = conds.filter((cond) => cond !== "Без свідомості");
        }
      }
      this._setCombat(updateEntry(this.gm.combat, entry.id, entryPatch));
      patch[KEY_COMBAT] = this._combatForPlayers();
    }
    const saved = this._commitGm(patch);
    if (hpChanged) this._hpChanged({ kind: "npc", sheet: merged, entry: entry && this._entry(entry.id) });
    await saved;
    return merged;
  }

  async patchNpc(id, patch) {
    const current = this.gm.npcs[id];
    if (!current) throw new Error("Цього NPC вже видалено.");
    return this.upsertNpc({ ...current, ...(typeof patch === "function" ? patch(current) : patch) });
  }

  async changeNpcHp(id, delta) {
    return this.patchNpc(id, (n) => ({
      hp: Math.max(0, Math.min(Number(n.maxHp) || 0, (Number(n.hp) || 0) + delta)),
    }));
  }

  async deleteNpc(id) {
    this._requireGM();
    const { [id]: _removed, ...rest } = this.gm.npcs;
    this.gm.npcs = rest;
    await this._commitGm();
  }

  // --- Combat (changed by the GM only, players get a trimmed copy) ---

  /** True if another GM is running the combat: then this client only watches it. */
  _isCombatForeign() {
    const pub = this.publicCombat;
    return Boolean(
      this.isGM &&
        this.gm.combat.entries.length === 0 &&
        pub?.v === 2 &&
        pub.entries?.length > 0 &&
        pub.owner !== this.gm.gmId
    );
  }

  _yieldCombatIfTakenOver() {
    const pub = this.publicCombat;
    if (
      pub?.v === 2 &&
      pub.owner !== this.gm.gmId &&
      this.gm.combatUpdatedAt > 0 &&
      (pub.updatedAt || 0) > this.gm.combatUpdatedAt
    ) {
      this.gm.combat = structuredClone(EMPTY_COMBAT);
    }
  }

  _entry(entryId) {
    const entry = this.gm.combat.entries.find((e) => e.id === entryId);
    return entry ? this._liveEntry(entry) : null;
  }

  /** A hero's numbers always come from the sheet, so the sheet and the tracker cannot disagree. */
  _liveEntry(entry) {
    if (entry.kind === "pc" && entry.refId && this.characters[entry.refId]) {
      const c = this.characters[entry.refId];
      const hp = Number(c.hp) || 0;
      const rawConds = Array.isArray(entry.conditions) ? entry.conditions : [];
      const conditions = hp > 0 ? rawConds.filter((cond) => cond !== "Без свідомості") : rawConds;
      return {
        ...entry,
        name: c.name,
        hp,
        maxHp: Number(c.maxHp) || 0,
        ac: Number(c.ac) || 0,
        faction: c.faction || entry.faction || "party",
        conditions,
      };
    }
    if (entry.kind === "npc" && entry.refId && this.gm.npcs[entry.refId] && !entry.ownFaction) {
      const n = this.gm.npcs[entry.refId];
      return { ...entry, faction: n.faction || entry.faction || "monsters" };
    }
    return entry;
  }

  async _syncUnconscious(entryId, nextHp) {
    if (!this.isGM || this.passive || this._isCombatForeign()) return;
    const entry = this.gm.combat.entries.find((e) => e.id === entryId);
    if (!entry) return;
    const conds = Array.isArray(entry.conditions) ? entry.conditions : [];
    const has = conds.includes("Без свідомості");
    if (nextHp <= 0 && !has) {
      await this.patchEntry(entryId, { conditions: [...conds, "Без свідомості"] });
    } else if (nextHp > 0 && has) {
      await this.patchEntry(entryId, { conditions: conds.filter((c) => c !== "Без свідомості") });
    }
  }

  _currentCombat() {
    const foreign = this._isCombatForeign();
    let source = this.gm.combat;
    if (!this.isGM || foreign) {
      source = normalizeCombat(this.publicCombat, newEntryId);
      source.entries = source.entries.filter((e) => !e.hidden);
      if (this.publicCombat?.v === 2) source.activeId = this.publicCombat.activeId;
    }
    const combat = { ...source, foreign, entries: source.entries.map((e) => this._liveEntry(e)) };
    return { ...combat, activeIndex: activeIndexOf(combat) };
  }

  _combatForPlayers() {
    const { round, active, activeId, entries } = this.gm.combat;
    const visible = entries.filter((e) => !e.hidden);
    return {
      v: 2,
      owner: this.gm.gmId,
      updatedAt: this.gm.combatUpdatedAt,
      round,
      active,
      activeId: visible.some((e) => e.id === activeId) ? activeId : null,
      entries: visible.map((e) => {
        const entry = { id: e.id, name: e.name, initiative: e.initiative, kind: e.kind };
        if (e.conditions.length) entry.conditions = e.conditions;
        if (e.kind === "pc") {
          if (e.refId && this.characters[e.refId]) entry.refId = e.refId;
          else Object.assign(entry, { hp: e.hp, maxHp: e.maxHp, ac: e.ac });
        } else {
          // Players see only roughly how wounded a monster is
          entry.hp = e.maxHp > 0 ? Math.ceil(Math.min(1, e.hp / e.maxHp) * 20) * 5 : 0;
          entry.maxHp = 100;
        }
        return entry;
      }),
    };
  }

  _setCombat(next) {
    this.gm.combat = normalizeCombat(next, newEntryId);
    this.gm.combatUpdatedAt = Math.max(
      Date.now(),
      this.gm.combatUpdatedAt + 1,
      (this.publicCombat?.updatedAt || 0) + 1
    );
  }

  /** change: (combat) => combat. Works on the current state, so quick clicks are never lost. */
  async mutateCombat(change) {
    this._requireGM();
    if (this._isCombatForeign()) throw new Error("Бій веде інший ГМ. Очистіть трекер, щоб почати свій.");
    this._setCombat(change(this.gm.combat));
    await this._commitGm({ [KEY_COMBAT]: this._combatForPlayers() });
    return this._currentCombat();
  }

  async clearCombat() {
    this._requireGM();
    this._setCombat(EMPTY_COMBAT);
    await this._commitGm({ [KEY_COMBAT]: this._combatForPlayers() });
    return this._currentCombat();
  }

  async stepTurn(direction) {
    return this.mutateCombat((combat) => stepTurn(combat, direction));
  }

  async patchEntry(entryId, patch) {
    return this.mutateCombat((combat) => {
      const entry = combat.entries.find((e) => e.id === entryId);
      if (!entry) throw new Error(`Учасника бою не знайдено: ${entryId}`);
      return updateEntry(combat, entryId, typeof patch === "function" ? patch(entry) : patch);
    });
  }

  async removeFromCombat(entryId) {
    return this.mutateCombat((combat) => removeEntry(combat, entryId));
  }

  async addToCombat(entries) {
    return this.mutateCombat((combat) =>
      entries.reduce((acc, data) => addEntry(acc, makeEntry(data, newEntryId)), combat)
    );
  }

  /** Adds a hero, or only updates the initiative if the hero is already fighting. */
  async putCharacterInCombat(characterId, initiative, tokenId = null) {
    const c = this.characters[characterId];
    if (!c) throw new Error("Цього героя вже видалено.");
    const existing = this.gm.combat.entries.find((e) => e.kind === "pc" && e.refId === characterId);
    if (existing) {
      return this.patchEntry(existing.id, { initiative, tokenId: tokenId || existing.tokenId });
    }
    const { name, hp, maxHp, ac } = c;
    return this.addToCombat([
      {
        kind: "pc",
        refId: characterId,
        name,
        initiative,
        hp,
        maxHp,
        ac,
        faction: c.faction || "party",
        tokenId: tokenId || c.tokenId,
      },
    ]);
  }

  // --- Factions (GM only) ---

  /** The faction picked in the tracker: a hero or a single NPC changes its sheet, a copy of a monster only itself. */
  async setEntryFaction(entryId, faction) {
    this._requireGM();
    const entry = this._entry(entryId);
    if (!entry) throw new Error(`Учасника бою не знайдено: ${entryId}`);
    if (entry.kind === "pc" && this.characters[entry.refId]) {
      await this.patchCharacter(entry.refId, { faction });
      return this.patchEntry(entryId, { faction, ownFaction: false });
    }
    if (entry.refId && this.gm.npcs[entry.refId] && this._soleEntryOf(entry.refId)) {
      await this.patchNpc(entry.refId, { faction });
      return this.patchEntry(entryId, { faction, ownFaction: false });
    }
    return this.patchEntry(entryId, { faction, ownFaction: true });
  }

  /** Shows an NPC's line to everybody in the room, the GM included. */
  /** Shows one card of a sheet (a spell, a feature) to everyone; it stays in the roll history. */
  async shareCard({ from, title, text }) {
    const body = String(text || "").trim();
    if (!body) return null;
    return this.recordRoll({
      id: uid("card"),
      kind: "card",
      timestamp: Date.now(),
      roller: String(from || "").slice(0, 80),
      label: String(title || "Опис").slice(0, 120),
      text: body.slice(0, 2000),
      formula: "",
      total: "",
      breakdown: "",
    });
  }

  async sayToRoom(name, text) {
    const clean = String(text || "").trim();
    if (!clean) return { shown: false };
    const data = { name: String(name || "NPC"), text: clean };
    if (OBR.isAvailable) {
      await OBR.broadcast.sendMessage(CHANNEL_NPC_SAY, data, { destination: "ALL" });
    }
    return { shown: true };
  }

  _resolveFactionId(id) {
    if (id === "enemy" && !this.gm.factions.groups.some((g) => g.id === "enemy")) {
      return "monsters";
    }
    return id;
  }

  getFaction(id) {
    const resolved = this._resolveFactionId(id);
    return (
      this.gm.factions.groups.find((g) => g.id === resolved) || {
        id: resolved || "neutral",
        name: resolved || "Нейтральні",
        color: "#8e96b0",
      }
    );
  }

  areFactionsHostile(a, b) {
    const fa = this._resolveFactionId(a);
    const fb = this._resolveFactionId(b);
    if (!fa || !fb || fa === fb || fa === "neutral" || fb === "neutral") return false;
    return this.gm.factions.hostilePairs.some(([x, y]) => (x === fa && y === fb) || (x === fb && y === fa));
  }

  async updateFactions(patchOrFn) {
    this._requireGM();
    const cur = this.gm.factions;
    const patch = typeof patchOrFn === "function" ? patchOrFn(cur) : patchOrFn;
    this.gm.factions = normalizeFactions({ ...cur, ...patch });
    await this._commitGm();
    return this.gm.factions;
  }

  async addFactionGroup(name, color = "#a855f7") {
    const clean = String(name || "").trim();
    if (!clean) throw new Error("Введіть назву групи.");
    return this.updateFactions((cur) => ({
      groups: [...cur.groups, { id: uid("grp"), name: clean, color }],
    }));
  }

  async deleteFactionGroup(id) {
    if (["party", "monsters", "neutral"].includes(id)) return this.gm.factions;
    return this.updateFactions((cur) => ({
      groups: cur.groups.filter((g) => g.id !== id),
      hostilePairs: cur.hostilePairs.filter(([a, b]) => a !== id && b !== id),
    }));
  }

  async toggleFactionHostility(a, b) {
    const fa = this._resolveFactionId(a);
    const fb = this._resolveFactionId(b);
    if (!fa || !fb || fa === fb || fa === "neutral" || fb === "neutral") return this.gm.factions;
    return this.updateFactions((cur) => {
      const exists = cur.hostilePairs.some(([x, y]) => (x === fa && y === fb) || (x === fb && y === fa));
      const hostilePairs = exists
        ? cur.hostilePairs.filter(([x, y]) => !((x === fa && y === fb) || (x === fb && y === fa)))
        : [...cur.hostilePairs, [fa, fb]];
      return { hostilePairs };
    });
  }

  /** A player asks the GM's client to add the hero to the tracker. */
  async requestCombatJoin(characterId, initiative) {
    await OBR.broadcast.sendMessage(
      CHANNEL_COMBAT_JOIN,
      { characterId, initiative },
      { destination: "REMOTE" }
    );
  }

  /** change: { delta, isCrit } or { hp }. Heroes and single monsters are updated together with their sheet. */
  async changeEntryHp(entryId, { delta, hp, isCrit = false }) {
    this._requireGM();
    const entry = this._entry(entryId);
    if (!entry) throw new Error(`Учасника бою не знайдено: ${entryId}`);
    if (entry.kind === "pc" && this.characters[entry.refId]) {
      const updated =
        delta !== undefined
          ? await this.changeCharacterHp(entry.refId, delta, { isCrit })
          : await this.patchCharacter(entry.refId, { hp: Math.max(0, hp) });
      await this._syncUnconscious(entryId, Number(updated.hp) || 0);
      return this._currentCombat();
    }
    const nextHp = delta !== undefined ? Math.max(0, Math.min(entry.maxHp, entry.hp + delta)) : Math.max(0, hp);
    if (entry.refId && this.gm.npcs[entry.refId] && this._soleEntryOf(entry.refId)) {
      await this.patchNpc(entry.refId, { hp: nextHp, maxHp: entry.maxHp });
      return this._currentCombat();
    }
    await this.patchEntry(entryId, { hp: nextHp });
    await this._syncUnconscious(entryId, nextHp);
    this._hpChanged({ kind: entry.kind, entry: this._entry(entryId) });
    return this._currentCombat();
  }

  // --- Rolls ---

  async recordRoll(roll) {
    const timed = { ...roll, timestamp: Math.max(roll.timestamp || Date.now(), this.rollsClearedAt + 1) };
    if (timed.secret) {
      this.secretRolls = [timed, ...this.secretRolls].slice(0, 30);
      this._saveSecretRolls();
      this.rollListeners.forEach((cb) => cb(timed));
      this.emit();
      return timed;
    }

    this._mergeRolls([timed]);
    this.emit();
    if (OBR.isAvailable) {
      try {
        await OBR.broadcast.sendMessage(CHANNEL_ROLL, timed, { destination: "ALL" });
      } catch (err) {
        console.warn("Roll broadcast failed:", err);
      }
    } else {
      this.rollListeners.forEach((cb) => cb(timed));
    }
    try {
      await this._commit({ [KEY_ROLLS]: this._rollsForRoom() });
    } catch (err) {
      // Everyone online has already seen the roll; only the saved history is affected
      console.warn("Roll history was not saved:", err);
    }
    return timed;
  }

  _rollsForRoom() {
    return { history: this.rolls.slice(0, ROLLS_IN_ROOM).map(packRoll), clearedAt: this.rollsClearedAt };
  }

  async clearRolls() {
    this.secretRolls = [];
    this._saveSecretRolls();
    this.rollsClearedAt = Math.max(Date.now(), ...this.rolls.map((r) => r.timestamp || 0));
    this.rolls = [];
    this.emit();
    await this._commit({ [KEY_ROLLS]: this._rollsForRoom() });
  }

  // --- Handouts ---

  _currentHandouts() {
    if (!this.isGM) {
      return Object.fromEntries(Object.entries(this.publicHandouts).filter(([, h]) => h?.shared));
    }
    return { ...this._handoutsOfOthers(), ...this.gm.handouts };
  }

  /** Shared handouts published by another GM. */
  _handoutsOfOthers() {
    return Object.fromEntries(
      Object.entries(this.publicHandouts).filter(
        ([id, h]) => h?.shared && !this.gm.handouts[id] && !this.deletedHandouts.has(id)
      )
    );
  }

  _sharedHandouts() {
    const own = Object.fromEntries(Object.entries(this.gm.handouts).filter(([, h]) => h?.shared));
    return packSharedHandouts({ ...this._handoutsOfOthers(), ...own });
  }

  _saveHandout(hData) {
    const id = hData.id || uid("hnd");
    const existing = this._currentHandouts()[id];
    const merged = {
      title: "Записка",
      body: "",
      imageUrl: "",
      shared: false,
      ...(existing || {}),
      ...hData,
      id,
      updatedAt: Date.now(),
    };
    this.gm.handouts = { ...this.gm.handouts, [id]: merged };
    const visible = merged.shared || existing?.shared;
    return { merged, saved: this._commitGm(visible ? { [KEY_HANDOUTS]: this._sharedHandouts() } : {}) };
  }

  async upsertHandout(hData) {
    this._requireGM();
    const { merged, saved } = this._saveHandout(hData);
    await saved;
    return merged;
  }

  async deleteHandout(id) {
    this._requireGM();
    const wasShared = this._currentHandouts()[id]?.shared;
    const { [id]: _removed, ...rest } = this.gm.handouts;
    this.gm.handouts = rest;
    this.deletedHandouts.add(id);
    await this._commitGm(wasShared ? { [KEY_HANDOUTS]: this._sharedHandouts() } : {});
  }

  async broadcastHandout(hOrId) {
    this._requireGM();
    const id = typeof hOrId === "string" ? hOrId : hOrId?.id;
    const current = id ? this._currentHandouts()[id] : null;
    if (!current && typeof hOrId === "string") throw new Error("Хендаут не знайдено.");
    const { merged, saved } = this._saveHandout({ ...(current || hOrId), shared: true });
    saved.catch(() => {}); // rethrown below, after the players have seen the handout
    if (OBR.isAvailable) {
      await OBR.broadcast.sendMessage(CHANNEL_HANDOUT, merged, { destination: "ALL" });
    } else {
      this.handoutListeners.forEach((cb) => cb(merged));
    }
    await saved;
    return merged;
  }

  async setGmNotes(notes) {
    this._requireGM();
    this.gm.gmNotes = String(notes ?? "");
    await this._commitGm();
  }

  async setPublicAssetBase(url) {
    if (!this.isGM) return;
    const clean = String(url || "").trim().replace(/\/$/, "");
    if (!clean || clean === this.publicAssetBase) return;
    this.publicAssetBase = clean;
    textSync.setContext({
      isGM: this.isGM,
      passive: this.passive,
      publicAssetBase: this.publicAssetBase,
      textToken: this.roomTextToken,
    });
    try {
      await this._commit({ [KEY_ASSET_BASE]: clean });
    } catch (err) {
      console.warn("Failed to publish asset base URL:", err);
    }
  }

  /** Clears characters, NPCs, combat, handouts, GM notes, rolls, and factions for a fresh game. */
  async resetRoom() {
    this._requireGM();
    const patch = {};
    for (const id of Object.keys(this.characters)) {
      patch[charKey(id)] = undefined;
    }
    this.secretRolls = [];
    this._saveSecretRolls();
    this.rollsClearedAt = Math.max(Date.now(), ...this.rolls.map((r) => r.timestamp || 0));
    this.rolls = [];
    patch[KEY_ROLLS] = this._rollsForRoom();

    for (const id of Object.keys(this._currentHandouts())) {
      this.deletedHandouts.add(id);
    }
    this.gm.handouts = {};
    this.publicHandouts = {};
    patch[KEY_HANDOUTS] = {};

    this._setCombat(structuredClone(EMPTY_COMBAT));
    this.publicCombat = null;
    patch[KEY_COMBAT] = this._combatForPlayers();

    this.characters = {};
    this.gm.npcs = {};
    this.gm.gmNotes = "";
    this.gm.factions = structuredClone(DEFAULT_FACTIONS);
    await textSync.clearRoom();

    await this._commitGm(patch);
    return { reset: true };
  }

  // --- Backup ---

  exportBackup() {
    return {
      version: 1,
      exportedAt: new Date().toISOString(),
      roomId: this.roomId,
      roomTextToken: this.roomTextToken || "",
      gmId: this.gm.gmId,
      updatedAt: this.gm.updatedAt,
      characters: this.characters,
      npcs: this.gm.npcs,
      combat: { ...this.gm.combat, entries: this.gm.combat.entries.map((e) => this._liveEntry(e)) },
      combatUpdatedAt: this.gm.combatUpdatedAt,
      factions: this.gm.factions,
      handouts: this.gm.handouts,
      gmNotes: this.gm.gmNotes,
    };
  }

  /** Takes the GM data the local server keeps for this room, e.g. after the site address changed. */
  adoptServerState(raw) {
    if (!this.isGM || !OBR.isAvailable) return;
    const local = this.gm;
    const saved = raw ? readGmData(raw) : null;
    if (raw?.roomTextToken && !this.roomTextToken) {
      this.roomTextToken = String(raw.roomTextToken);
    }
    if (raw?.characters && typeof raw.characters === "object") {
      let updatedChar = false;
      const nextChars = { ...this.characters };
      for (const [id, sc] of Object.entries(raw.characters)) {
        if (!sc || typeof sc !== "object") continue;
        const spells = typeof sc.spells === "string" ? sc.spells : "";
        const inventory = typeof sc.inventory === "string" ? sc.inventory : "";
        const notes = typeof sc.notes === "string" ? sc.notes : "";
        if (!(spells || inventory || notes)) continue;
        const tv = Number(sc.textsUpdatedAt ?? sc._tv) || Number(sc.updatedAt) || 1;
        const th = typeof sc._th === "string" && sc._th ? sc._th : computeTextHash({ spells, inventory, notes });
        const ingested = textSync.ingest(id, { spells, inventory, notes, tv, th }, { persist: true, notify: false });
        if (ingested && nextChars[id]) {
          nextChars[id] = {
            ...nextChars[id],
            spells,
            inventory,
            notes,
            textsUpdatedAt: Math.max(nextChars[id].textsUpdatedAt || 0, tv),
            _th: th,
          };
          updatedChar = true;
        }
      }
      if (updatedChar) {
        this.characters = nextChars;
      }
      textSync.scheduleSceneVault(this.characters);
    }
    textSync.setContext({
      isGM: this.isGM,
      passive: this.passive,
      publicAssetBase: this.publicAssetBase,
      textToken: this.roomTextToken,
    });
    if (saved && saved.gmId === local.gmId) {
      if (saved.updatedAt > local.updatedAt) this.gm = saved;
    } else if (saved) {
      // Another browser or a lost localStorage: join both, newer items win
      const localCombatIsNewer = local.combatUpdatedAt > saved.combatUpdatedAt;
      const useLocalCombat = local.combat.entries.length > 0 && (localCombatIsNewer || !saved.combat.entries.length);
      const combatSource = useLocalCombat ? local : saved;
      this.gm = {
        gmId: local.updatedAt === 0 ? saved.gmId : local.gmId,
        updatedAt: Math.max(local.updatedAt, saved.updatedAt),
        npcs: mergeById(saved.npcs, local.npcs),
        handouts: mergeById(saved.handouts, local.handouts),
        gmNotes: mergeNotes(saved.gmNotes, local.gmNotes),
        combat: combatSource.combat,
        combatUpdatedAt: combatSource.combatUpdatedAt,
        factions: local.updatedAt > saved.updatedAt ? local.factions : saved.factions,
      };
    }
    this._saveGmData();
    this.emit();
  }

  async importBackup(jsonObj) {
    this._requireGM();
    if (!jsonObj || typeof jsonObj !== "object") {
      throw new Error("Невірний формат файлу резервної копії.");
    }
    const entriesOf = (map) =>
      Object.entries(map && typeof map === "object" ? map : {}).filter(([, v]) => v && typeof v === "object");

    const chars = entriesOf(jsonObj.characters);
    const npcs = entriesOf(jsonObj.npcs);
    const handouts = entriesOf(jsonObj.handouts);
    const hasNotes = typeof jsonObj.gmNotes === "string" && jsonObj.gmNotes.trim() !== "";
    if (!chars.length && !npcs.length && !handouts.length && !hasNotes) {
      throw new Error("У файлі не знайдено персонажів або NPC для імпорту.");
    }

    const patch = {};
    if (!this.roomTextToken) {
      this.roomTextToken = typeof jsonObj.roomTextToken === "string" && jsonObj.roomTextToken
        ? jsonObj.roomTextToken
        : generateTextToken();
      patch[KEY_TEXT_TOKEN] = this.roomTextToken;
    }

    const nextChars = { ...this.characters };
    for (const [key, raw] of chars) {
      const id = raw.id || key;
      const updatedAt = Math.max(Date.now(), (this.characters[id]?.updatedAt || 0) + 1);
      const created = createEmptyCharacter({ ...raw, id, updatedAt });
      const { tv, th } = textSync.saveLocalAndSync(
        id,
        { spells: created.spells, inventory: created.inventory, notes: created.notes },
        { tokenId: created.tokenId }
      );
      created.textsUpdatedAt = tv;
      created._tv = tv;
      created._th = th;
      nextChars[id] = created;
      patch[charKey(id)] = packCharacter(created);
    }
    this.characters = nextChars;
    if (chars.length) textSync.scheduleSceneVault(this.characters);

    const nextNpcs = { ...this.gm.npcs };
    for (const [key, raw] of npcs) {
      const id = raw.id || key;
      const tokenId = raw.tokenId || this.gm.npcs[id]?.tokenId || null;
      nextNpcs[id] = createEmptyNpc({ ...raw, id, tokenId, updatedAt: Date.now() });
    }
    this.gm.npcs = nextNpcs;

    if (jsonObj.combat?.entries?.length) {
      this._setCombat(jsonObj.combat);
      patch[KEY_COMBAT] = this._combatForPlayers();
    }

    if (jsonObj.factions && typeof jsonObj.factions === "object") {
      this.gm.factions = normalizeFactions(jsonObj.factions);
    }

    if (handouts.length) {
      const imported = Object.fromEntries(
        handouts.map(([key, h]) => [h.id || key, { ...h, id: h.id || key, updatedAt: Date.now() }])
      );
      for (const id of Object.keys(imported)) this.deletedHandouts.delete(id);
      this.gm.handouts = { ...this.gm.handouts, ...imported };
      patch[KEY_HANDOUTS] = this._sharedHandouts();
    }

    // The GM's own notes are never replaced: imported text is added below them
    this.gm.gmNotes = mergeNotes(this.gm.gmNotes, jsonObj.gmNotes);

    await this._commitGm(patch);
    return { charCount: chars.length, npcCount: npcs.length };
  }
}

export const store = new HubStore();
