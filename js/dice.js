/**
 * D&D 5e dice formula parser and roller.
 * Supports: 1d20+5, 2d6+3, 1d8-1, 4d6kh3, 2d20kl1, +4 (as 1d20+4), 1d8+1d6+4.
 */

function rollDie(sides) {
  return Math.floor(Math.random() * sides) + 1;
}

function normalizeFormula(raw) {
  let f = String(raw || "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[−–]/g, "-")
    .replace(/[дк](?=\d)/g, "d"); // "1д8", "1к8" typed on a Ukrainian keyboard
  if (!f) return "1d20";
  if (/^[+-]\d+$/.test(f)) {
    const n = parseInt(f, 10);
    return n >= 0 ? `1d20+${n}` : `1d20${n}`;
  }
  if (/^d\d+/.test(f)) {
    f = `1${f}`;
  }
  return f;
}

function parseTerms(formula) {
  const tokens = formula.match(/[+-]?[^+-]+/g);
  if (!tokens) throw new Error(`Невірна формула кубика: ${formula}`);

  const terms = [];
  for (const tok of tokens) {
    const sign = tok.startsWith("-") ? -1 : 1;
    const body = tok.replace(/^[+-]/, "");
    const diceMatch = body.match(/^(\d*)d(\d+)(?:(kh|kl)(\d+))?$/);
    if (diceMatch) {
      const count = diceMatch[1] ? parseInt(diceMatch[1], 10) : 1;
      const sides = parseInt(diceMatch[2], 10);
      const keepType = diceMatch[3] || null;
      const keepCount = diceMatch[4] ? parseInt(diceMatch[4], 10) : count;
      if (count < 1 || count > 100 || sides < 2 || sides > 1000) {
        throw new Error(`Некоректний кубик: ${tok}`);
      }
      terms.push({ kind: "dice", sign, count, sides, keepType, keepCount, raw: tok });
    } else if (/^\d+$/.test(body)) {
      terms.push({ kind: "flat", sign, value: parseInt(body, 10), raw: tok });
    } else {
      throw new Error(`Нерозпізнаний елемент формули: ${tok}`);
    }
  }
  return terms;
}

/** D&D 5e: any mix of advantage and disadvantage cancels out to a normal roll. */
export function combineRollModes(...modes) {
  const hasAdv = modes.includes("adv");
  const hasDis = modes.includes("dis");
  if (hasAdv && hasDis) return "normal";
  if (hasAdv) return "adv";
  if (hasDis) return "dis";
  return "normal";
}

export function rollFormula(rawFormula, options = {}) {
  const {
    label = "Кидок",
    roller = "Гравець",
    mode = "normal", // "normal" | "adv" | "dis"
    secret = false,
    minTotal = null,
  } = options;

  const formula = normalizeFormula(rawFormula);
  const terms = parseTerms(formula);

  let total = 0;
  const parts = [];
  let isCrit = false;
  let isFumble = false;

  const firstTerm = terms[0];
  const canAdvDis =
    (mode === "adv" || mode === "dis") &&
    firstTerm &&
    firstTerm.kind === "dice" &&
    firstTerm.count === 1 &&
    firstTerm.sides === 20 &&
    !firstTerm.keepType;

  terms.forEach((term, idx) => {
    if (term.kind === "flat") {
      const val = term.sign * term.value;
      total += val;
      if (idx === 0) {
        parts.push(String(val));
      } else {
        parts.push(val >= 0 ? `+ ${val}` : `- ${Math.abs(val)}`);
      }
      return;
    }

    if (idx === 0 && canAdvDis) {
      const r1 = rollDie(20);
      const r2 = rollDie(20);
      const chosen = mode === "adv" ? Math.max(r1, r2) : Math.min(r1, r2);
      const dropped = chosen === r1 ? r2 : r1;
      total += term.sign * chosen;
      if (chosen === 20) isCrit = true;
      if (chosen === 1) isFumble = true;
      const tag = mode === "adv" ? "перев." : "перешк.";
      parts.push(`[${chosen}, ̶${dropped}̶ (${tag})]`);
      return;
    }

    const rolls = [];
    for (let i = 0; i < term.count; i++) {
      rolls.push(rollDie(term.sides));
    }

    let kept = rolls;
    if (term.keepType) {
      const indexed = rolls.map((v, i) => ({ v, i }));
      indexed.sort((a, b) => (term.keepType === "kh" ? b.v - a.v : a.v - b.v));
      const keptIdx = new Set(indexed.slice(0, term.keepCount).map((x) => x.i));
      kept = rolls.filter((_, i) => keptIdx.has(i));
      const formatted = rolls
        .map((v, i) => (keptIdx.has(i) ? String(v) : `̶${v}̶`))
        .join(", ");
      const subtotal = kept.reduce((s, n) => s + n, 0) * term.sign;
      total += subtotal;
      parts.push(`${term.sign < 0 && idx > 0 ? "- " : ""}[${formatted}]`);
    } else {
      const subtotal = kept.reduce((s, n) => s + n, 0) * term.sign;
      total += subtotal;
      if (idx === 0 && term.count === 1 && term.sides === 20) {
        if (rolls[0] === 20) isCrit = true;
        if (rolls[0] === 1) isFumble = true;
      }
      const prefix = idx > 0 ? (term.sign < 0 ? "- " : "+ ") : term.sign < 0 ? "-" : "";
      parts.push(`${prefix}[${rolls.join(", ")}]`);
    }
  });

  let breakdown = parts.join(" ").replace(/^\+\s*/, "");
  if (minTotal !== null && minTotal !== undefined && Number.isFinite(Number(minTotal)) && total < Number(minTotal)) {
    total = Number(minTotal);
    breakdown = `${breakdown} (мін. ${total})`;
  }

  return {
    id: crypto.randomUUID ? crypto.randomUUID() : `roll_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    timestamp: Date.now(),
    roller,
    label,
    formula,
    mode: canAdvDis ? mode : "normal",
    secret: Boolean(secret),
    total,
    breakdown,
    isCrit,
    isFumble,
  };
}

/** A critical hit rolls every damage die twice: 1d8+3 -> 2d8+3, 2d6+1d4 -> 4d6+2d4. */
export function doubleDamageDice(formula) {
  return String(formula || "").replace(/(\d*)\s*[dдк]\s*(\d+)/gi, (_, count, sides) => `${(Number(count) || 1) * 2}d${sides}`);
}

/**
 * One click on an attack: the hit roll (with advantage/disadvantage: two d20, the better/worse counts)
 * and, unless it is a natural 1, the damage (dice doubled on a natural 20).
 */
export function rollAttack({ name, bonus, damage, mode = "normal", roller, labelPrefix = "", secret = false }) {
  const b = Number(bonus) || 0;
  const hit = rollFormula(`1d20${b > 0 ? `+${b}` : b < 0 ? `${b}` : ""}`, {
    label: `${labelPrefix}Атака: ${name}`,
    roller,
    mode,
    secret,
  });
  const dmgFormula = String(damage || "").trim();
  if (!dmgFormula || dmgFormula === "0" || hit.isFumble) return { hit, dmg: null };
  const dmg = rollFormula(hit.isCrit ? doubleDamageDice(dmgFormula) : dmgFormula, {
    label: `${labelPrefix}Шкода${hit.isCrit ? " (КРИТ!)" : ""}: ${name}`,
    roller,
    secret,
    minTotal: 0,
  });
  // The toast shows both numbers together
  dmg.attackOf = { total: hit.total, breakdown: hit.breakdown, isCrit: hit.isCrit, isFumble: hit.isFumble, mode: hit.mode };
  dmg.pairOf = hit.id; // the history shows the hit and its damage as one card
  return { hit, dmg };
}
