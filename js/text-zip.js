// Compact storage of long sheet texts: Owlbear gives 16 kB of metadata per room for everything.
// A small context-mixing compressor: synchronous, no dependencies.
//
// Both directions must predict identically in every browser, so only + - * / and integer
// operations are used (Math.exp / Math.log may differ between engines).
// PRIMER, the alphabet and every constant below are part of format "1": never change them,
// add a new version instead, or the saved texts become unreadable.

const VERSION = "1";

const PRIMER = `Заговор, воплощение. Время накладывания: 1 действие. Дистанция: 60 футов. Компоненты: В, С, М. Длительность: Мгновенная. Концентрация, вплоть до 1 минуты. Вы выбираете существо в пределах дистанции. Цель должна преуспеть в спасброске Ловкости, иначе получает 1к8 урона излучением. Урон этого заклинания увеличивается на 1к8, когда вы достигаете 5-го уровня (2к8), 11-го уровня (3к8) и 17-го уровня (4к8). На больших уровнях: если вы накладываете это заклинание, используя ячейку заклинания 2-го уровня или выше.
=== Заклинання (1-й рівень) ===
• Час накладання: 1 дія, бонусна дія, реакція. Дистанція: дотик, на себе, 30 футів, 120 фт. Компоненти: В, С, М. Тривалість: миттєва, концентрація, до 1 хвилини, 1 година.
  - Ціль має зробити рятівний кидок Мудрості, Статури, Спритності (СЛ 13), інакше отримує 2d6 шкоди вогнем, холодом, психічної, некротичної, променистої. При успіху половина шкоди.
• Ви можете обрати істоту, яку бачите в межах дистанції. Істота отримує перевагу на кидки атаки та перешкоду на перевірки характеристик до кінця вашого наступного ходу.
=== Особливості класу ===
• Темний зір: 60 футів. Майстерність: +2. Модифікатор атаки: +5. Відновлюється після довгого відпочинку або короткого відпочинку.
=== Передісторія ===
Риси характеру, ідеали, прив'язаності, слабкості. Мови: Загальна, Ельфійська, Дварфійська. Володіння: легкі обладунки, проста зброя, інструменти. Спорядження: рюкзак, спальний мішок, мотузка 15 м, смолоскипи ×10, раціони на 10 днів, бурдюк, кинджал, короткий меч, довгий лук, 20 стріл, зілля лікування (2d4+2), набір мандрівника, одяг, гаманець із 10 зм.
`;

// --- One byte for the letters we use; anything else is written as 255 + UTF-16 code ---

const EXTRA = "ґҐ«»—–•’№…×“”„°é\u00a0";

function toBytes(text) {
  const out = [];
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c < 0x80) out.push(c);
    else if (c >= 0x400 && c < 0x460) out.push(c - 0x400 + 0x80);
    else {
      const e = EXTRA.indexOf(text[i]);
      if (e >= 0) out.push(0xe0 + e);
      else out.push(255, c >> 8, c & 255);
    }
  }
  return out;
}

function fromBytes(bytes) {
  let text = "";
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (b < 0x80) text += String.fromCharCode(b);
    else if (b < 0xe0) text += String.fromCharCode(b - 0x80 + 0x400);
    else if (b === 255) {
      text += String.fromCharCode((bytes[i + 1] << 8) | bytes[i + 2]);
      i += 2;
    } else text += EXTRA[b - 0xe0] || "";
  }
  return text;
}

// --- Predictor: how likely the next bit is 1, learned from the text so far ---

function exactExp(x) {
  const y = x / 64;
  let r = 1 + y * (1 + (y / 2) * (1 + (y / 3) * (1 + (y / 4) * (1 + (y / 5) * (1 + y / 6)))));
  for (let i = 0; i < 6; i++) r *= r;
  return r;
}

function exactLn(v) {
  let k = 0;
  while (v > 1.5) (v /= 2), k++;
  while (v < 0.75) (v *= 2), k--;
  const z = (v - 1) / (v + 1);
  let sum = 0;
  let term = z;
  for (let i = 1; i < 40; i += 2) {
    sum += term / i;
    term *= z * z;
  }
  return 2 * sum + k * 0.6931471805599453;
}

const STRETCH = new Float64Array(4096);
for (let i = 0; i < 4096; i++) STRETCH[i] = exactLn((i + 0.5) / (4095.5 - i));

function squash(x) {
  return 1 / (1 + exactExp(x > 12 ? -12 : x < -12 ? 12 : -x));
}

const ORDERS = 7; // previous 1, 2, 3, 4, 6 letters, current word, and no context
const SLOT_BITS = 17;
const SLOTS = 1 << SLOT_BITS;
const CONFIDENCE = [0, 0.5, 0.75, 0.9, 1, 1.1, 1.2, 1.25, 1.3];

class Model {
  constructor() {
    this.probs = new Uint16Array(ORDERS * SLOTS).fill(32768);
    this.counts = new Uint8Array(ORDERS * SLOTS);
    this.weights = new Float64Array(ORDERS * ORDERS).fill(0.35);
    this.hashes = new Int32Array(ORDERS);
    this.slots = new Int32Array(ORDERS);
    this.inputs = new Float64Array(ORDERS);
    this.past = [0, 0, 0, 0, 0, 0];
    this.word = 0;
    this.node = 1; // bits of the current byte, with a leading 1
    for (const b of toBytes(PRIMER)) {
      for (let i = 7; i >= 0; i--) {
        this.predict();
        this.learn((b >> i) & 1);
      }
    }
  }

  predict() {
    let sum = 0;
    let longest = 0;
    for (let o = 0; o < ORDERS; o++) {
      let h = Math.imul(this.hashes[o] ^ Math.imul(this.node, 0x2f0b4c47), 0x9e3779b1 | 0);
      h ^= h >>> 15;
      const slot = o * SLOTS + (Math.imul(h, 0x85ebca6b | 0) >>> (32 - SLOT_BITS));
      this.slots[o] = slot;
      const n = this.counts[slot];
      if (n > 0 && o < 5) longest = o + 1;
      this.inputs[o] = STRETCH[this.probs[slot] >> 4] * CONFIDENCE[n > 8 ? 8 : n];
    }
    this.set = longest * ORDERS;
    for (let o = 0; o < ORDERS; o++) sum += this.inputs[o] * this.weights[this.set + o];
    this.p = squash(sum);
    const p16 = Math.floor(this.p * 65536);
    return p16 < 32 ? 32 : p16 > 65504 ? 65504 : p16;
  }

  learn(bit) {
    const err = (bit - this.p) * 0.02;
    for (let o = 0; o < ORDERS; o++) {
      this.weights[this.set + o] += err * this.inputs[o];
      const slot = this.slots[o];
      const n = this.counts[slot];
      const target = bit ? 65535 : 0;
      this.probs[slot] += Math.trunc((target - this.probs[slot]) / (n + 1.6));
      if (n < 30) this.counts[slot] = n + 1;
    }
    this.node = (this.node << 1) | bit;
    if (this.node >= 256) this.nextByte(this.node & 255);
  }

  nextByte(b) {
    this.node = 1;
    this.past.unshift(b);
    this.past.length = 6;
    const isLetter = b >= 0x80 && b < 0xe2 || (b >= 65 && b <= 90) || (b >= 97 && b <= 122);
    this.word = isLetter ? Math.imul(this.word + b + 1, 0x2c1b3c6d) : 0;
    let h = 0;
    const take = { 1: 0, 2: 1, 3: 2, 4: 3, 6: 4 };
    for (let i = 1; i <= 6; i++) {
      h = Math.imul(h + this.past[i - 1] + 1, 0x2545f491);
      if (take[i] !== undefined) this.hashes[take[i]] = h ^ i;
    }
    this.hashes[5] = this.word ^ 77;
    this.hashes[6] = 0;
  }
}

function checksum(bytes) {
  let h = 0x811c9dc5 | 0;
  for (const b of bytes) h = Math.imul(h ^ b, 0x01000193);
  return (h ^ (h >>> 16)) & 0xffff;
}

/** text -> short ASCII string */
export function zipText(text) {
  const body = toBytes(text);
  const sum = checksum(body);
  const out = [body.length >> 16, (body.length >> 8) & 255, body.length & 255, sum >> 8, sum & 255];
  const model = new Model();
  let lo = 0;
  let hi = 0xffffffff;
  for (const b of body) {
    for (let i = 7; i >= 0; i--) {
      const bit = (b >> i) & 1;
      const mid = lo + Math.floor(((hi - lo) * model.predict()) / 65536);
      if (bit) hi = mid;
      else lo = mid + 1;
      model.learn(bit);
      while ((lo ^ hi) >>> 24 === 0) {
        out.push(hi >>> 24);
        lo = (lo << 8) >>> 0;
        hi = ((hi << 8) | 255) >>> 0;
      }
    }
  }
  out.push(lo >>> 24, (lo >>> 16) & 255, (lo >>> 8) & 255, lo & 255);
  return VERSION + btoa(out.map((b) => String.fromCharCode(b)).join(""));
}

/** Reverse of zipText; throws if the string is damaged or from an unknown version. */
export function unzipText(zipped) {
  if (typeof zipped !== "string" || zipped[0] !== VERSION) throw new Error("Unknown text format");
  const raw = atob(zipped.slice(1));
  let pos = 5;
  const next = () => (pos < raw.length ? raw.charCodeAt(pos++) : 0);
  const length = (raw.charCodeAt(0) << 16) | (raw.charCodeAt(1) << 8) | raw.charCodeAt(2);
  const sum = (raw.charCodeAt(3) << 8) | raw.charCodeAt(4);
  if (!(length <= 500000)) throw new Error("Damaged text");
  const model = new Model();
  const body = [];
  let lo = 0;
  let hi = 0xffffffff;
  let x = 0;
  for (let i = 0; i < 4; i++) x = ((x << 8) | next()) >>> 0;
  while (body.length < length) {
    let b = 0;
    for (let i = 0; i < 8; i++) {
      const mid = lo + Math.floor(((hi - lo) * model.predict()) / 65536);
      const bit = x <= mid ? 1 : 0;
      if (bit) hi = mid;
      else lo = mid + 1;
      model.learn(bit);
      b = (b << 1) | bit;
      while ((lo ^ hi) >>> 24 === 0) {
        lo = (lo << 8) >>> 0;
        hi = ((hi << 8) | 255) >>> 0;
        x = ((x << 8) | next()) >>> 0;
      }
    }
    body.push(b);
  }
  if (checksum(body) !== sum) throw new Error("Damaged text");
  return fromBytes(body);
}

// --- Sheets ---

const ZIP_FIELDS = ["spells", "inventory", "notes"];
const MIN_LENGTH = 120; // shorter texts are not worth it
const cache = new Map(); // the same texts are read and written again and again

function remember(text, zipped) {
  if (cache.size > 60) cache.delete(cache.keys().next().value);
  cache.set(zipped, text);
  cache.set(`t:${text}`, zipped);
}

/** Moves the long texts of a packed hero into one compressed field `z`. */
export function zipSheetTexts(packed) {
  const texts = {};
  for (const f of ZIP_FIELDS) if (typeof packed[f] === "string" && packed[f]) texts[f] = packed[f];
  // `z` is still here only if this version could not read it: keep it untouched
  if (packed.z || Object.values(texts).join("").length < MIN_LENGTH) return packed;
  const json = JSON.stringify(texts);
  let z = cache.get(`t:${json}`);
  if (!z) {
    z = zipText(json);
    if (unzipText(z) !== json) return packed; // never store what cannot be read back
    remember(json, z);
  }
  const slim = { ...packed, z };
  for (const f of ZIP_FIELDS) delete slim[f];
  return slim;
}

/** Reverse of zipSheetTexts. A text present next to `z` (written by an old version) wins. */
export function unzipSheetTexts(packed) {
  if (!packed?.z) return packed;
  try {
    let json = cache.get(packed.z);
    if (json === undefined) {
      json = unzipText(packed.z);
      remember(json, packed.z);
    }
    const { z, ...rest } = packed;
    const texts = JSON.parse(json);
    for (const f of ZIP_FIELDS) if (!rest[f] && texts[f]) rest[f] = texts[f];
    return rest;
  } catch (err) {
    console.warn("Sheet texts could not be read:", err);
    return packed;
  }
}

// --- Text-sync bundle helpers (format "1" above is unchanged) ---

/** 4-char hex FNV-1a checksum over the custom byte encoding of `str`. */
export function textChecksum(str) {
  return checksum(toBytes(String(str || ""))).toString(16).padStart(4, "0");
}

/**
 * Packs `{ spells, inventory, notes }` into `{ th, z, empty }`.
 * Uses canonical short keys (`s`, `i`, `n`) and caches via the existing LRU cache.
 */
export function packTextsBundle({ spells = "", inventory = "", notes = "" } = {}) {
  const s = String(spells ?? "");
  const i = String(inventory ?? "");
  const n = String(notes ?? "");
  if (!s && !i && !n) return { th: "", z: "", empty: true };
  const canonical = JSON.stringify({ s, i, n });
  const th = textChecksum(canonical);
  let z = cache.get(`t:${canonical}`);
  if (!z) {
    z = zipText(canonical);
    if (unzipText(z) !== canonical) {
      throw new Error("Text bundle round-trip verification failed");
    }
    remember(canonical, z);
  }
  return { th, z, empty: false };
}

/** Unpacks a `z` string produced by `packTextsBundle` (also accepts full field names). */
export function unpackTextsBundle(z) {
  if (!z) return { spells: "", inventory: "", notes: "" };
  let json = cache.get(z);
  if (json === undefined) {
    json = unzipText(z);
    remember(json, z);
  }
  const obj = JSON.parse(json) || {};
  return {
    spells: typeof obj.s === "string" ? obj.s : typeof obj.spells === "string" ? obj.spells : "",
    inventory: typeof obj.i === "string" ? obj.i : typeof obj.inventory === "string" ? obj.inventory : "",
    notes: typeof obj.n === "string" ? obj.n : typeof obj.notes === "string" ? obj.notes : "",
  };
}
