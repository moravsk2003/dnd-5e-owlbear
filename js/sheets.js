import OBR, { buildImage } from "./obr-sdk.js";
import { defaultTokenUrl } from "./scene-images.js";
import { rollFormula, rollAttack, combineRollModes } from "./dice.js";
import { bridge } from "./bridge.js";
import { syncTokenHpBar } from "./token-bars.js";
import {
  ICON_HEART,
  ICON_SHIELD,
  ICON_TARGET,
  ICON_SWORD,
  ICON_TRASH,
  ICON_STAR,
  ICON_COPY,
  ICON_DICE,
  ICON_PIN,
  ICON_UPLOAD,
} from "./icons.js";
import {
  store,
  ABILITIES,
  SKILLS,
  NPC_TEMPLATES,
  NS,
  abilityMod,
  fmtMod,
  profBonusForLevel,
  createEmptyCharacter,
  createEmptyNpc,
  uid,
} from "./store.js";
import { addSheetToCombat } from "./combat.js";
import { fitTextarea } from "./editing.js";
import { renderTextBlock, wireTextBlocks } from "./text-cards.js";

/** Colour of an HP badge: healthy, wounded, badly wounded, down. */
export function hpClass(hp, maxHp) {
  const pct = Number(maxHp) > 0 ? (Number(hp) || 0) / Number(maxHp) : 1;
  return pct <= 0 ? "hp-down" : pct <= 0.25 ? "hp-low" : pct <= 0.6 ? "hp-mid" : "hp-ok";
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

let cachedTokenInfo = { fetchedAt: 0, baseUrl: "", tokens: [] };
let tokenFetchInFlight = null;
let spawnOffsetCounter = 0;

/** Players load images from the same site as the extension: "localhost" would be their own computer. */
function getAssetBase() {
  return store.isGM ? bridge.httpBase : (store.publicAssetBase || window.location.origin);
}

async function notify(message, variant = "INFO") {
  if (OBR.isAvailable) await OBR.notification.show(message, variant);
  else alert(message);
}

function getInitials(name) {
  const words = String(name || "")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (words.length === 0) return "?";
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
  return (words[0][0] + words[1][0]).toUpperCase();
}

async function fetchServerTokenInfo(force = false) {
  const localBase = getAssetBase();
  if (!store.isGM) {
    cachedTokenInfo = { fetchedAt: Date.now(), baseUrl: localBase, tokens: [] };
    return cachedTokenInfo;
  }
  const now = Date.now();
  if (!force && cachedTokenInfo.fetchedAt && now - cachedTokenInfo.fetchedAt < 10000) {
    return cachedTokenInfo;
  }
  if (tokenFetchInFlight && !force) return tokenFetchInFlight;

  tokenFetchInFlight = (async () => {
    try {
      const resp = await bridge.fetch("/api/status");
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const st = await resp.json();
      cachedTokenInfo = {
        fetchedAt: Date.now(),
        baseUrl: (st.publicBaseUrl || st.baseUrl || localBase).replace(/\/$/, ""),
        tokens: st.assets?.tokens || [],
      };
    } catch {
      cachedTokenInfo = {
        fetchedAt: Date.now(),
        baseUrl: bridge.publicBaseUrl || localBase,
        tokens: cachedTokenInfo.tokens || [],
      };
    } finally {
      tokenFetchInFlight = null;
    }
    return cachedTokenInfo;
  })();

  return tokenFetchInFlight;
}

function ensureTokenInfoLoaded(rerender) {
  if (!cachedTokenInfo.fetchedAt && !tokenFetchInFlight) {
    fetchServerTokenInfo().then(() => rerender());
  }
}

function resolveAssetUrl(base, assetPath) {
  if (!assetPath) return "";
  if (assetPath.startsWith("https://") || assetPath.startsWith("http://")) {
    return assetPath;
  }
  if (assetPath.startsWith("adventures/")) {
    return `${base}/${encodeURI(assetPath)}`;
  }
  return `${base}/assets/${encodeURI(assetPath)}`;
}

function getTokenPreviewSrc(kind, sheet) {
  if (sheet.tokenAsset) {
    return resolveAssetUrl(getAssetBase(), sheet.tokenAsset);
  }
  return null;
}

/**
 * One attack: full-width name, then bonus and damage with their labels and the roll buttons.
 * f = names of the fields on this kind of sheet (heroes and NPCs store them differently).
 */
/** Normal / advantage / disadvantage for the rolls made from this sheet. */
function renderRollModes(mode) {
  return `
    <div class="btn-row roll-modes" title="Як кидати d20: звичайно, з перевагою (кращий з двох) чи перешкодою (гірший з двох)">
      <span class="roll-modes-label">d20:</span>
      <button class="btn btn-xs ${mode === "normal" ? "btn-gold" : ""}" data-mode="normal">Звич.</button>
      <button class="btn btn-xs ${mode === "adv" ? "btn-gold" : ""}" data-mode="adv">Перев.</button>
      <button class="btn btn-xs ${mode === "dis" ? "btn-gold" : ""}" data-mode="dis">Перешк.</button>
    </div>
  `;
}

function resolveAttackAbility(sheet, atk) {
  const mode = atk?.ability || "manual";
  if (mode === "melee") return "str";
  if (mode === "ranged") return "dex";
  if (mode === "finesse") {
    const strMod = abilityMod(sheet?.abilities?.str);
    const dexMod = abilityMod(sheet?.abilities?.dex);
    return dexMod > strMod ? "dex" : "str";
  }
  if (mode === "spell" || mode === "save") return sheet?.spellAbility || "int";
  return mode;
}

function computeAttackBonus(sheet, atk) {
  const mode = atk?.ability || "manual";
  if (mode === "manual" || !sheet) return Number(atk?.bonus) || 0;
  const abKey = resolveAttackAbility(sheet, atk);
  const mod = abilityMod(sheet.abilities?.[abKey]);
  const prof = atk?.prof !== false ? profBonusForLevel(sheet.level) : 0;
  const extra = Number(atk?.bonus) || 0;
  return mod + prof + extra;
}

function computeSaveDc(sheet, atk) {
  if (!sheet) return 10;
  const abKey = sheet.spellAbility || "int";
  const mod = abilityMod(sheet.abilities?.[abKey]);
  const prof = atk?.prof !== false ? profBonusForLevel(sheet.level) : 0;
  const extra = Number(atk?.bonus) || 0;
  return 8 + prof + mod + extra;
}

function computeAttackDamage(sheet, atk) {
  const raw = String(atk?.damage || "").trim();
  if (!raw || raw === "0" || !sheet) return raw;
  const mode = atk?.ability || "manual";
  if (mode !== "melee" && mode !== "ranged" && mode !== "finesse" && mode !== "str" && mode !== "dex") {
    return raw;
  }
  const abKey = resolveAttackAbility(sheet, atk);
  const mod = abilityMod(sheet.abilities?.[abKey]);
  const extra = Number(atk?.bonus) || 0;
  const totalFlat = mod + extra;
  const compact = raw.replace(/\s+/g, "").replace(/[−–]/g, "-");
  // Flat damage (e.g. unarmed strike "1"): add ability + weapon bonus, min 0
  if (/^\d+$/.test(compact)) {
    return String(Math.max(0, parseInt(compact, 10) + totalFlat));
  }
  if (!totalFlat) return raw;
  // Add flat bonus only to pure dice formulas (e.g. "1d6", "1d4+1d6") so manual "+2" isn't doubled
  if (/^\d*[dдк]\d+(?:\+\d*[dдк]\d+)*$/i.test(compact)) {
    return `${compact}${totalFlat > 0 ? `+${totalFlat}` : totalFlat}`;
  }
  return raw;
}

function getLocalAtkRollFlags(uiState, key) {
  const local = uiState?.atkRollModes?.[key];
  if (!local) return { adv: false, dis: false };
  if (typeof local === "string") {
    return { adv: local === "adv", dis: local === "dis" };
  }
  return { adv: Boolean(local.adv), dis: Boolean(local.dis) };
}

function getAttackRollMode(uiState, key) {
  const local = getLocalAtkRollFlags(uiState, key);
  return combineRollModes(
    uiState?.rollMode || "normal",
    local.adv ? "adv" : null,
    local.dis ? "dis" : null
  );
}

function singleHitDieFormula(raw) {
  const m = String(raw || "").match(/[dдк]\s*(\d+)/i);
  return m ? `1d${m[1]}` : "1d8";
}

function renderAttackBlock(idx, atk, f, sheet = null, uiState = null, modeKey = "") {
  const isPc = Boolean(sheet);
  const rawMode = isPc ? (atk?.ability || "manual") : "manual";
  const mode = rawMode === "str" ? "melee" : rawMode === "dex" ? "ranged" : rawMode;
  const isSave = isPc && mode === "save";
  const isAuto = isPc && ["melee", "ranged", "finesse", "spell", "save"].includes(mode);
  const isWeaponAuto = isPc && ["melee", "ranged", "finesse"].includes(mode);
  const bonus = isPc ? computeAttackBonus(sheet, atk) : (Number(atk[f.bonus]) || 0);
  const rawBonus = Number(atk[f.bonus]) || 0;
  const saveDc = isPc ? computeSaveDc(sheet, atk) : 0;
  const computedDmg = isPc ? computeAttackDamage(sheet, atk) : String(atk.damage || "").trim();
  const hasDmg = computedDmg !== "" && computedDmg !== "0";
  const saveDcHint = isPc && mode === "spell" ? ` · СЛ ${saveDc}` : "";
  const localFlags = getLocalAtkRollFlags(uiState, modeKey);
  const effectiveRollMode = getAttackRollMode(uiState, modeKey);
  const modeArrow = effectiveRollMode === "adv" ? " ↑" : effectiveRollMode === "dis" ? " ↓" : "";

  const pcHitControls = isPc ? `
    <select class="select select-xs atk-ability-sel" ${f.attr}="ability" title="Оберіть тип атаки — влучання і бонус до шкоди рахуються самі">
      <option value="melee" ${mode === "melee" ? "selected" : ""}>⚔ Ближня</option>
      <option value="ranged" ${mode === "ranged" ? "selected" : ""}>🏹 Дальня</option>
      <option value="finesse" ${mode === "finesse" ? "selected" : ""}>🗡 Фехтув.</option>
      <option value="spell" ${mode === "spell" ? "selected" : ""}>✨ Закляття</option>
      <option value="save" ${mode === "save" ? "selected" : ""}>🛡 Спас.</option>
      <option value="manual" ${mode === "manual" ? "selected" : ""}>Вручну</option>
    </select>
    ${isAuto ? `
      <label class="atk-prof-chk" title="Володіння (додає бонус майстерності)">
        <input type="checkbox" ${f.attr}="prof" ${atk?.prof !== false ? "checked" : ""} />
        <span>Вол.</span>
      </label>
      <label class="atk-mini" title="Додатковий бонус (зброя +1, бонус атаки чи СЛ)"><span>±</span><input class="input input-xxs center atk-extra-input" type="number" ${f.attr}="${f.bonus}" value="${rawBonus}" /></label>
    ` : `
      <label class="atk-mini"><span>Влуч.</span><input class="input input-xxs center" type="number" ${f.attr}="${f.bonus}" value="${rawBonus}" /></label>
    `}
  ` : `
    <label class="atk-mini"><span>Влуч.</span><input class="input input-xxs center" type="number" ${f.attr}="${f.bonus}" value="${bonus}" /></label>
  `;

  const rollModeCheckboxes = isSave ? "" : `
    <label class="atk-prof-chk" title="Кидати цю атаку з перевагою (з перешкодою взаємно скасовується)">
      <input type="checkbox" data-atk-mode="adv" data-atk-mode-key="${esc(modeKey)}" ${localFlags.adv ? "checked" : ""} />
      <span>Перев.</span>
    </label>
    <label class="atk-prof-chk" title="Кидати цю атаку з перешкодою (з перевагою взаємно скасовується)">
      <input type="checkbox" data-atk-mode="dis" data-atk-mode-key="${esc(modeKey)}" ${localFlags.dis ? "checked" : ""} />
      <span>Перешк.</span>
    </label>
  `;

  const rollButtons = isSave
    ? `
      <button class="btn btn-xs btn-gold atk-main" ${f.rollAttr}="${idx}" title="Кинути шкоду для заклинання зі спаскидком (СЛ ${saveDc})">🛡 СЛ ${saveDc}${hasDmg ? ` · ${esc(computedDmg)}` : ""}</button>
      ${hasDmg ? `<button class="btn btn-xs" ${f.dmgAttr}="${idx}" title="Лише шкода: ${esc(computedDmg)}">💥</button>` : ""}
    `
    : `
      <button class="btn btn-xs btn-gold atk-main" ${f.rollAttr}="${idx}" title="Кинути влучання${hasDmg ? ` і шкоду (${esc(computedDmg)})` : ""}${saveDcHint}">⚔ ${fmtMod(bonus)}${modeArrow}${hasDmg ? ` · ${esc(computedDmg)}` : ""}</button>
      <button class="btn btn-xs" ${f.hitAttr}="${idx}" title="Лише влучання (${fmtMod(bonus)}${modeArrow}${saveDcHint})">${ICON_TARGET}</button>
      ${hasDmg ? `<button class="btn btn-xs" ${f.dmgAttr}="${idx}" title="Лише шкода: ${esc(computedDmg)}">💥</button>` : ""}
    `;

  return `
    <div class="action-block atk-block" ${f.idxAttr}="${idx}" data-atk-mode-key="${esc(modeKey)}">
      <div class="atk-line">
        <input class="input atk-name" ${f.attr}="name" value="${esc(atk.name)}" placeholder="${f.namePh}" />
        <button class="btn btn-xs btn-danger atk-del" ${f.delAttr}="${idx}" title="Видалити">×</button>
      </div>
      <div class="atk-line atk-line-2">
        ${pcHitControls}
        <label class="atk-mini"><span>${isWeaponAuto ? "Кубик" : "Шкода"}</span><input class="input atk-dmg-input" ${f.attr}="damage" value="${esc(atk.damage)}" placeholder="${isWeaponAuto ? "1d8" : "1d8+2"}" /></label>
        ${rollModeCheckboxes}
        <div class="atk-rolls">
          ${rollButtons}
        </div>
      </div>
      <input class="input input-note" ${f.attr}="${f.note}" value="${esc(atk[f.note] || "")}" placeholder="${f.notePh}" />
    </div>
  `;
}

const PC_ATTACK_FIELDS = {
  idxAttr: "data-atk-idx", attr: "data-atk-field", bonus: "bonus", note: "type",
  delAttr: "data-atk-del", rollAttr: "data-atk-roll", hitAttr: "data-atk-hit", dmgAttr: "data-atk-dmg",
  namePh: "Зброя або заклинання", notePh: "Тип шкоди / властивість (напр. рублячий, фехтувальна)...",
};
const NPC_ACTION_FIELDS = {
  idxAttr: "data-act-idx", attr: "data-af", bonus: "hit", note: "note",
  delAttr: "data-npc-del", rollAttr: "data-npc-roll", hitAttr: "data-npc-hit", dmgAttr: "data-npc-dmg",
  namePh: "Дія", notePh: "Примітка / ефект (напр. СЛ 11 Сили або збитий з ніг)...",
};

function renderAvatar(kind, sheet, large = false) {
  const src = getTokenPreviewSrc(kind, sheet);
  const cls = large ? "avatar-circle avatar-lg" : "avatar-circle";
  const ringCls = kind === "pc" ? "ring-gold" : "ring-red";
  if (src) {
    return `<img class="${cls} ${ringCls} avatar-img" src="${esc(src)}" alt="${esc(sheet.name)}" />`;
  }
  return `<div class="${cls} ${ringCls}">${esc(getInitials(sheet.name))}</div>`;
}

async function spawnSheetTokenOnMap(kind, sheet) {
  if (!OBR.isAvailable) {
    alert("Додавання токена працює всередині відкритої кімнати Owlbear Rodeo.");
    return;
  }
  const sceneReady = await OBR.scene.isReady();
  if (!sceneReady) {
    await OBR.notification.show("Спочатку відкрийте або створіть сцену в Owlbear Rodeo.", "WARNING");
    return;
  }

  const info = await fetchServerTokenInfo(true);
  const publicBase = info.baseUrl || getAssetBase();

  let imageUrl = "";
  if (sheet.tokenAsset) {
    imageUrl = resolveAssetUrl(publicBase, sheet.tokenAsset);
  } else {
    // No picture chosen: a default one that loads for everybody, server running or not
    imageUrl = defaultTokenUrl(kind, publicBase);
  }

  const [vw, vh, dpi] = await Promise.all([
    OBR.viewport.getWidth(),
    OBR.viewport.getHeight(),
    OBR.scene.grid.getDpi(),
  ]);
  const center = await OBR.viewport.inverseTransformPoint({ x: vw / 2, y: vh / 2 });
  const baseX = Math.round(center.x / dpi - 0.5) * dpi + dpi / 2;
  const baseY = Math.round(center.y / dpi - 0.5) * dpi + dpi / 2;

  const offsets = [
    [0, 0],
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
    [1, 1],
    [-1, 1],
  ];
  const [ox, oy] = offsets[spawnOffsetCounter % offsets.length];
  spawnOffsetCounter += 1;

  const item = buildImage(
    { url: imageUrl, mime: "image/png", width: 512, height: 512 },
    { dpi: 512, offset: { x: 256, y: 256 } }
  )
    .name(sheet.name || "Токен")
    .layer("CHARACTER")
    .position({ x: baseX + ox * dpi, y: baseY + oy * dpi })
    .metadata({ [`${NS}/sheetId`]: sheet.id, [`${NS}/sheetKind`]: kind })
    .build();

  await OBR.scene.items.addItems([item]);

  // Remember the new token if the sheet had none or the old one is gone from the scene
  const known = sheet.tokenId ? await OBR.scene.items.getItems([sheet.tokenId]) : [];
  if (known.length === 0) await saveTokenId(kind, sheet.id, item.id);
  await syncTokenHpBar(item.id, { hp: sheet.hp, maxHp: sheet.maxHp, kind });
  await notify(`Токен «${sheet.name}» додано на карту!`, "SUCCESS");
}

function saveTokenId(kind, sheetId, tokenId) {
  return kind === "pc" ? store.patchCharacter(sheetId, { tokenId }) : store.patchNpc(sheetId, { tokenId });
}

function renderTokenPickerCard(kind, sheet) {
  if (!store.isGM) {
    return `
      <div class="card token-bar">
        ${renderAvatar(kind, sheet, true)}
        <div class="token-bar-controls"><span class="muted">Зображення токена обирає ГМ.</span></div>
      </div>
    `;
  }
  const tokens = cachedTokenInfo.tokens || [];
  const current = sheet.tokenAsset || "";
  return `
    <div class="card token-bar">
      ${renderAvatar(kind, sheet, true)}
      <div class="token-bar-controls">
        <span class="token-bar-title">Зображення токена</span>
        <div class="form-row">
          <select class="select select-sm" data-token-select="1">
            <option value="">Авто (ініціали ${esc(getInitials(sheet.name))})</option>
            ${tokens
              .map(
                (t) =>
                  `<option value="${esc(t.assetPath)}" ${current === t.assetPath ? "selected" : ""}>${esc(t.name)}</option>`
              )
              .join("")}
          </select>
          <button class="btn btn-xs" data-act="upload-token-photo" title="Завантажити фото з ПК (авто-рамка)">${ICON_UPLOAD} Фото</button>
          <input type="file" data-role="token-file-input" accept="image/*" style="display:none;" />
        </div>
      </div>
    </div>
  `;
}

function wireTokenPicker(container, kind, sheet, saveFn, rerender) {
  container.querySelector('[data-token-select]')?.addEventListener("change", (e) => {
    saveFn({ tokenAsset: e.target.value });
  });

  const fileInput = container.querySelector('[data-role="token-file-input"]');
  container.querySelector('[data-act="upload-token-photo"]')?.addEventListener("click", () => {
    if (fileInput) {
      fileInput.value = "";
      fileInput.click();
    }
  });

  fileInput?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
      const resp = await bridge.fetch("/api/assets/upload-token", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: sheet.name || file.name,
          dataUrl,
          borderColor: kind === "pc" ? "#d4af37" : "#e5534b",
        }),
      });
      const res = await resp.json();
      if (!resp.ok || !res.ok) throw new Error(res.error || `HTTP ${resp.status}`);
      await fetchServerTokenInfo(true);
      await saveFn({ tokenAsset: res.data.assetPath });
      if (OBR.isAvailable) await notify("Токен збережено!", "SUCCESS");
      rerender();
    } catch (err) {
      await notify(`Помилка завантаження фото: ${err?.message || err}`, "ERROR");
    }
  });
}

async function linkSelectedTokenToSheet(kind, sheet) {
  if (!OBR.isAvailable) {
    alert("Прив'язка до токена працює всередині відкритої кімнати Owlbear Rodeo.");
    return;
  }
  const sel = await OBR.player.getSelection();
  if (!sel || sel.length !== 1) {
    await OBR.notification.show("Виділіть рівно 1 токен на карті для прив'язки.", "WARNING");
    return;
  }
  const tokenId = sel[0];
  await OBR.scene.items.updateItems([tokenId], (items) => {
    for (const item of items) {
      item.metadata = {
        ...(item.metadata || {}),
        [`${NS}/sheetId`]: sheet.id,
        [`${NS}/sheetKind`]: kind,
      };
    }
  });
  await saveTokenId(kind, sheet.id, tokenId);
  await syncTokenHpBar(tokenId, { hp: sheet.hp, maxHp: sheet.maxHp, kind });
  await notify(`Токен прив'язано до «${sheet.name}»!`, "SUCCESS");
}

/** Rolls all six abilities (4d6, drop the lowest), shows the result in the log and returns the scores. */
async function rollAbilities(name, secret) {
  const abilities = {};
  let total = 0;
  for (const ab of ABILITIES) {
    abilities[ab.key] = rollFormula("4d6kh3").total;
    total += abilities[ab.key];
  }
  await store.recordRoll({
    id: uid("roll"),
    timestamp: Date.now(),
    roller: name,
    label: `${name}: Генерація 4d6kh3`,
    formula: "6×(4d6kh3)",
    mode: "normal",
    secret,
    total,
    breakdown: ABILITIES.map((ab) => `${ab.short}: ${abilities[ab.key]}`).join(" | "),
    isCrit: false,
    isFumble: false,
  });
  return abilities;
}

function renderOwnerBar(c, snap) {
  const bar = (text, button = "") =>
    `<div class="section-bar"><span class="muted">${text}</span>${button}</div>`;
  if (snap.role === "GM") {
    if (!snap.obrAvailable) return "";
    return c.ownerId
      ? bar(
          `Гравець: ${esc(c.ownerName || "без імені")}`,
          `<button class="btn btn-xs" data-act="release-pc" title="Гравець більше не зможе змінювати цей лист">Відв'язати</button>`
        )
      : bar("Гравця не призначено. Він може обрати цього героя сам.");
  }
  if (store.canEditCharacter(c)) return "";
  return c.ownerId
    ? bar(`Герой гравця ${esc(c.ownerName || "без імені")}: лише перегляд`)
    : bar("Герой вільний", `<button class="btn btn-sm btn-primary" data-act="claim-pc">Це мій герой</button>`);
}

/** A sheet of another player can be read, but not changed or rolled from. */
function lockSheet(container) {
  container.querySelectorAll("input, select, textarea, button").forEach((el) => {
    if (!el.matches('[data-act="back"], [data-act="claim-pc"], [data-act="open-hero-win"]')) el.disabled = true;
  });
  const initBox = container.querySelector("[data-roll-init]");
  if (initBox) initBox.inert = true;
}

function wireAccordionPersistence(container, uiState) {
  uiState.openSections = uiState.openSections || {
    skills: true,
    attacks: true,
    spells: false,
    inventory: false,
  };
  container.querySelectorAll("details[data-section]").forEach((det) => {
    det.addEventListener("toggle", () => {
      uiState.openSections[det.dataset.section] = det.open;
      if (det.open) det.querySelectorAll("textarea[data-autogrow]").forEach(fitTextarea);
    });
  });
}

export function renderCharactersTab(container, snap, uiState, callbacks) {
  ensureTokenInfoLoaded(callbacks.rerender);
  const pcs = Object.values(snap.characters || {}).sort((a, b) =>
    (a.name || "").localeCompare(b.name || "", "uk")
  );
  const selected = uiState.selectedCharId ? snap.characters[uiState.selectedCharId] : null;

  const canPopOutHero =
    !uiState.heroWindowSlot &&
    OBR.isAvailable &&
    Boolean(OBR.popover?.open) &&
    Boolean(callbacks.openHeroWindow);

  if (!selected) {
    container.innerHTML = `
      ${
        canPopOutHero
          ? `<div class="section-bar hero-popout-bar" style="margin-top:0">
              <span class="muted" style="font-size:11px">Герої поверх карти:</span>
              <div class="btn-row">
                <button class="btn btn-xs btn-gold" data-act="open-hero-win" data-slot="1" title="Відкрити окреме вікно героя 1">🗗 Вікно 1</button>
                <button class="btn btn-xs btn-gold" data-act="open-hero-win" data-slot="2" title="Відкрити окреме вікно героя 2">🗗 Вікно 2</button>
              </div>
            </div>`
          : ""
      }
      <div class="section-bar">
        <span class="section-title">Персонажі гравців (${pcs.length})</span>
        <button class="btn btn-sm btn-primary" data-act="new-pc">+ Створити героя</button>
      </div>
      <div class="entity-list">
        ${
          pcs.length === 0
            ? `<div class="empty-state">Ще немає персонажів. Натисніть <b>«+ Створити героя»</b> або попросіть AI додати лист через API.</div>`
            : pcs
                .map((c) => {
                  const fac = store.getFaction(c.faction || "party");
                  return `
                <div class="entity-card" data-open-pc="${esc(c.id)}">
                  ${renderAvatar("pc", c)}
                  <div class="entity-card-main">
                    <div class="entity-name">
                      ${esc(c.name)}
                      ${c.inspiration ? `<span class="tag tag-gold" title="Натхнення">✦</span>` : ""}
                    </div>
                    <div class="entity-sub">
                      <span class="faction-dot" style="background:${esc(fac.color)}" title="Група: ${esc(fac.name)}"></span>
                      ${esc(c.race)} • ${esc(c.className)} ${c.level} р.
                    </div>
                  </div>
                  <div class="entity-stats">
                    <span class="stat-pill hp-pill ${hpClass(c.hp, c.maxHp)}">${ICON_HEART} ${c.hp}/${c.maxHp}</span>
                    <span class="stat-pill ac-pill">${ICON_SHIELD} ${c.ac}</span>
                    ${store.canEditCharacter(c) ? `<button class="btn btn-xs btn-gold" data-spawn-pc="${esc(c.id)}" title="Поставити токен на карту">${ICON_PIN}</button>` : ""}
                  </div>
                </div>
              `;
                })
                .join("")
        }
      </div>
    `;

    container.querySelectorAll('[data-act="open-hero-win"]').forEach((btn) => {
      btn.addEventListener("click", () => callbacks.openHeroWindow(Number(btn.dataset.slot)));
    });

    container.querySelector('[data-act="new-pc"]')?.addEventListener("click", async () => {
      const created = await store.upsertCharacter(createEmptyCharacter());
      uiState.selectedCharId = created.id;
      callbacks.rerender();
    });

    container.querySelectorAll("[data-spawn-pc]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const pc = snap.characters[btn.dataset.spawnPc];
        if (pc) spawnSheetTokenOnMap("pc", pc);
      });
    });

    container.querySelectorAll("[data-open-pc]").forEach((el) => {
      el.addEventListener("click", () => {
        uiState.selectedCharId = el.dataset.openPc;
        callbacks.rerender();
      });
    });
    return;
  }

  const c = selected;
  const openSec = uiState.openSections || {
    skills: true,
    attacks: true,
    spells: false,
    inventory: false,
  };
  const prof = profBonusForLevel(c.level);
  const dexMod = abilityMod(c.abilities?.dex);
  const conMod = abilityMod(c.abilities?.con);
  const wisMod = abilityMod(c.abilities?.wis);
  const initTotal = dexMod + (Number(c.initiativeBonus) || 0);
  const passivePerc = 10 + wisMod + Number(c.skills?.perception || 0) * prof;
  const maxHd = Math.max(1, Number(c.level) || 1);
  const hdUsed = Math.max(0, Math.min(maxHd, Number(c.hitDiceUsed) || 0));
  const hdRemaining = maxHd - hdUsed;
  const hitDiceFormula = c.hitDice || "1d10";
  const ds = c.deathSaves || { success: 0, fail: 0 };
  const showDeathSaves = Number(c.hp) <= 0 || Boolean(uiState.showDeathSaves);
  const spellAbKey = c.spellAbility || "int";
  const spellMod = abilityMod(c.abilities?.[spellAbKey]);
  const spellDc = 8 + prof + spellMod;
  const spellAtk = prof + spellMod;
  const rollMode = uiState.rollMode || "normal";

  const doRoll = async (formula, label, modeOverride = null, extraOpts = {}) => {
    const res = rollFormula(formula, {
      label: `${c.name}: ${label}`,
      roller: c.name || snap.playerName,
      mode: modeOverride || rollMode,
      secret: false,
      ...extraOpts,
    });
    await store.recordRoll(res);
    return res;
  };

  container.innerHTML = `
    <div class="sheet-top">
      <button class="btn btn-sm" data-act="back">← Список</button>
      ${renderRollModes(rollMode)}
      <div class="btn-row sheet-actions">
        <button class="btn btn-xs ${c.inspiration ? "btn-gold" : ""}" data-act="toggle-insp" title="Натхнення">${ICON_STAR} Натхн.</button>
        <button class="btn btn-xs btn-gold" data-act="spawn-token" title="Поставити токен на карту">${ICON_PIN} На карту</button>
        <button class="btn btn-xs" data-act="to-combat" title="Додати в трекер бою">${ICON_SWORD} У бій</button>
        <button class="btn btn-xs ${c.tokenId ? "btn-linked" : ""}" data-act="link-token" title="${c.tokenId ? "Токен прив'язано (клік щоб переприв'язати до вибраного на карті)" : "Прив'язати до токена, вибраного на карті"}">${ICON_TARGET} ${c.tokenId ? "Токен ✓" : "Токен"}</button>
        ${
          canPopOutHero
            ? `<button class="btn btn-xs btn-gold" data-act="open-hero-win" data-slot="1" title="Відкрити цього героя в окремому вікні 1">🗗 1</button>
               <button class="btn btn-xs btn-gold" data-act="open-hero-win" data-slot="2" title="Відкрити цього героя в окремому вікні 2">🗗 2</button>`
            : ""
        }
        <button class="btn btn-xs btn-danger sheet-delete" data-act="delete-pc" title="Видалити персонажа">${ICON_TRASH}</button>
      </div>
    </div>

    ${renderOwnerBar(c, snap)}
    ${(() => {
      const st = store.getCharSyncState?.(c.id) || {};
      const parts = [];
      if (st.unsaved) {
        parts.push(`<div class="sync-notice sync-warn">⚠️ Останні зміни не збережено в кімнаті.</div>`);
      }
      if (st.textsLoading) {
        parts.push(`<div class="sync-notice sync-loading">⏳ Синхронізація текстів заклинань і нотаток… Якщо ГМ офлайн, вони з’являться щойно ГМ зайде або відкриється сцена.</div>`);
      }
      return parts.join("");
    })()}
    ${renderTokenPickerCard("pc", c)}

    <div class="card">
      <div class="form-grid-2">
        <label class="field"><span>Ім'я</span><input class="input" data-k="name" value="${esc(c.name)}" /></label>
        <label class="field"><span>Раса</span><input class="input" data-k="race" value="${esc(c.race)}" /></label>
        <label class="field"><span>Клас</span><input class="input" data-k="className" value="${esc(c.className)}" /></label>
        <div class="form-row">
          <label class="field" style="flex:1"><span>Рівень</span><input class="input center" type="number" min="1" max="20" data-k="level" value="${c.level}" /></label>
          <div class="prof-box"><span>Майст.</span><b>+${prof}</b></div>
        </div>
        ${
          snap.role === "GM"
            ? `<label class="field" style="grid-column:span 2">
                <span>Група (Фракція)</span>
                <select class="select" data-k="faction">
                  ${(snap.factions?.groups || [])
                    .map(
                      (g) =>
                        `<option value="${esc(g.id)}" ${(c.faction || "party") === g.id ? "selected" : ""}>${esc(g.name)}</option>`
                    )
                    .join("")}
                </select>
              </label>`
            : ""
        }
      </div>
    </div>

    <div class="combat-strip">
      <div class="mini-stat">
        <label>КБ (AC)</label>
        <input class="input center" type="number" data-k="ac" value="${c.ac}" />
      </div>
      <div class="mini-stat hp-box">
        <label>ХП / Макс / Тимч.</label>
        <div class="hp-inputs">
          <input class="input center" type="number" data-k="hp" value="${c.hp}" />
          <span>/</span>
          <input class="input center" type="number" data-k="maxHp" value="${c.maxHp}" />
          <input class="input center input-temp" type="number" data-k="tempHp" value="${c.tempHp || 0}" title="Тимчасові ХП" />
        </div>
        <div class="hp-btns">
          <button class="btn btn-xxs btn-danger" data-hp="-5">-5</button>
          <button class="btn btn-xxs btn-danger" data-hp="-1">-1</button>
          <button class="btn btn-xxs btn-success" data-hp="1">+1</button>
          <button class="btn btn-xxs btn-success" data-hp="5">+5</button>
        </div>
      </div>
      <div class="mini-stat">
        <label>Швидк.</label>
        <input class="input center" type="number" data-k="speed" value="${c.speed}" />
      </div>
      <div class="mini-stat clickable" data-roll-init="1" title="Кинути ініціативу">
        <label>Ініц. ${ICON_DICE}</label>
        <div class="big-val">${fmtMod(initTotal)}</div>
        <label class="init-bonus-wrap" title="Додатковий бонус ініціативи (напр. риса Уважний +5)"><span>бонус</span><input class="input input-init-bonus center" type="number" data-k="initiativeBonus" value="${c.initiativeBonus || 0}" /></label>
      </div>
    </div>

    <div class="sub-strip">
      <div class="sub-pill" title="10 + МУД + бонус Сприйняття">
        <span>Пасивна увага:</span>
        <b>${passivePerc}</b>
      </div>
      <div class="sub-pill">
        <span>Кістки хітів:</span>
        <input class="input input-hd center" data-k="hitDice" value="${esc(hitDiceFormula)}" title="Тип кістки хітів (напр. 1d10)" />
        <b>${hdRemaining}/${maxHd}</b>
        <button class="btn btn-xxs btn-success" data-act="short-rest" title="Короткий відпочинок: витратити 1 кістку хітів (+СТА)">☕ Відп.</button>
      </div>
      ${
        Number(c.hp) > 0
          ? `<button class="btn btn-xxs" data-act="toggle-ds" title="Показати рятівні кидки від смерті">☠ Смерть</button>`
          : ""
      }
    </div>

    ${
      showDeathSaves
        ? `<div class="card death-saves-card">
            <div class="ds-head">
              <span>Рятунки від смерті</span>
              <button class="btn btn-xs btn-primary" data-act="roll-death-save">${ICON_DICE} Кидок від смерті</button>
            </div>
            <div class="ds-rows">
              <div class="ds-group">
                <span class="ds-label success">Успіх</span>
                ${[0, 1, 2]
                  .map(
                    (i) =>
                      `<button class="death-pip success ${i < ds.success ? "filled" : ""}" data-ds-type="success" data-ds-i="${i}"></button>`
                  )
                  .join("")}
              </div>
              <div class="ds-group">
                <span class="ds-label fail">Провал</span>
                ${[0, 1, 2]
                  .map(
                    (i) =>
                      `<button class="death-pip fail ${i < ds.fail ? "filled" : ""}" data-ds-type="fail" data-ds-i="${i}"></button>`
                  )
                  .join("")}
              </div>
            </div>
          </div>`
        : ""
    }

    <div class="abilities-bar">
      <span class="muted" style="font-size:11px">Характеристики</span>
      <button class="btn btn-xxs" data-act="roll-4d6kh3" title="Автоматично накидати всі 6 характеристик методом 4d6 (відкинути найменший)">${ICON_DICE} Накидати 4d6kh3</button>
    </div>

    <div class="abilities-grid">
      ${ABILITIES.map((ab) => {
        const val = c.abilities?.[ab.key] ?? 10;
        const mod = abilityMod(val);
        return `
          <div class="ability-box">
            <button class="ability-roll" data-roll-ab="${ab.key}" title="Кинути перевірку: ${ab.name}">
              <span class="ab-short">${ab.short}</span>
              <span class="ab-mod">${fmtMod(mod)}</span>
            </button>
            <input class="ab-score" type="number" min="1" max="30" data-ab="${ab.key}" value="${val}" />
          </div>
        `;
      }).join("")}
    </div>

    <details class="card accordion" data-section="skills" ${openSec.skills ? "open" : ""}>
      <summary>Рятувальні кидки та Навички</summary>
      <div class="saves-grid">
        ${ABILITIES.map((ab) => {
          const isProf = Boolean(c.saves?.[ab.key]);
          const mod = abilityMod(c.abilities?.[ab.key]) + (isProf ? prof : 0);
          return `
            <div class="save-row">
              <input type="checkbox" data-save="${ab.key}" ${isProf ? "checked" : ""} />
              <button class="roll-text-btn" data-roll-save="${ab.key}">
                <span>${ab.short}</span>
                <b>${fmtMod(mod)}</b>
              </button>
            </div>
          `;
        }).join("")}
      </div>
      <div class="skills-list">
        ${SKILLS.map((sk) => {
          const lvl = Number(c.skills?.[sk.key] || 0);
          const mod = abilityMod(c.abilities?.[sk.ability]) + lvl * prof;
          const badge = lvl === 2 ? "★" : lvl === 1 ? "●" : "○";
          return `
            <div class="skill-row">
              <button class="prof-toggle ${lvl > 0 ? "active" : ""}" data-skill-prof="${sk.key}" title="Клік: немає / володіння / експертиза">${badge}</button>
              <button class="roll-text-btn skill-btn" data-roll-skill="${sk.key}">
                <span class="skill-label">${sk.name} <small class="muted">(${ABILITIES.find((a) => a.key === sk.ability).short})</small></span>
                <b>${fmtMod(mod)}</b>
              </button>
            </div>
          `;
        }).join("")}
      </div>
    </details>

    <details class="card accordion" data-section="attacks" ${openSec.attacks ? "open" : ""}>
      <summary>Атаки та Зброя</summary>
      <div class="attacks-list">
        ${(c.attacks || []).map((atk, idx) => renderAttackBlock(idx, atk, PC_ATTACK_FIELDS, c, uiState, `pc:${c.id}:${idx}`)).join("")}
      </div>
      <button class="btn btn-xs" style="margin-top:6px" data-act="add-atk">+ Додати атаку</button>
    </details>

    <details class="card accordion" data-section="spells" ${openSec.spells ? "open" : ""}>
      <summary>Заклинання та Комірки</summary>
      <div class="spell-stats-bar">
        <label class="spell-ab-wrap">
          <span>Характер.:</span>
          <select class="select select-xs" data-k="spellAbility">
            <option value="int" ${spellAbKey === "int" ? "selected" : ""}>ІНТ</option>
            <option value="wis" ${spellAbKey === "wis" ? "selected" : ""}>МУД</option>
            <option value="cha" ${spellAbKey === "cha" ? "selected" : ""}>ХАР</option>
          </select>
        </label>
        <div class="sub-pill"><span>СЛ:</span><b>${spellDc}</b></div>
        <button class="btn btn-xs btn-primary" data-act="roll-spell-atk" title="Кинути атаку заклинанням">${ICON_TARGET} Атака ${fmtMod(spellAtk)}</button>
      </div>
      <div class="sub-label">Комірки заклинань <span class="muted">(число: скільки всього; квадратик: клік витрачає / повертає)</span></div>
      <div class="slots-cells">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9]
          .map((lvl) => {
            const sl = c.spellSlots?.[lvl] || { max: 0, used: 0 };
            const pips = Array.from({ length: sl.max }, (_, i) => {
              const isUsed = i < sl.used;
              return `<button class="slot-pip ${isUsed ? "used" : ""}" data-slot-lvl="${lvl}" data-slot-i="${i}" title="${isUsed ? "Витрачено: клік повертає" : "Вільно: клік витрачає"}"></button>`;
            }).join("");
            return `
              <div class="slot-cell ${sl.max > 0 ? "" : "is-empty"}">
                <div class="slot-cell-top">
                  <span class="slot-lvl">${lvl} р.</span>
                  <input class="input slot-max" type="number" min="0" max="9" data-slot-max="${lvl}" value="${sl.max}" title="Скільки комірок ${lvl} рівня" />
                </div>
                ${sl.max > 0 ? `<div class="slot-pips">${pips}</div><div class="slot-left">вільно ${sl.max - Math.min(sl.used, sl.max)} з ${sl.max}</div>` : ""}
              </div>
            `;
          })
          .join("")}
      </div>
      <div class="sub-label">Заклинання</div>
      ${renderTextBlock({ key: `pc:${c.id}:spells`, field: "spells", text: c.spells, uiState, rows: 4, placeholder: "Заговори та підготовлені заклинання..." })}
      <button class="btn btn-sm btn-success long-rest-btn" data-act="long-rest" title="Відновлює ХП, усі комірки та половину кісток хітів">🌙 Довгий відпочинок</button>
    </details>

    <details class="card accordion" data-section="inventory" ${openSec.inventory ? "open" : ""}>
      <summary>Інвентар, Монети та Нотатки</summary>
      <div class="sub-label">Монети</div>
      <div class="coins-row">
        <label class="coin coin-gp" title="Золоті монети"><span class="coin-dot"></span><span>ЗМ</span><input class="input center" type="number" data-coin="gp" value="${c.coins?.gp || 0}" /></label>
        <label class="coin coin-sp" title="Срібні монети"><span class="coin-dot"></span><span>СМ</span><input class="input center" type="number" data-coin="sp" value="${c.coins?.sp || 0}" /></label>
        <label class="coin coin-cp" title="Мідні монети"><span class="coin-dot"></span><span>ММ</span><input class="input center" type="number" data-coin="cp" value="${c.coins?.cp || 0}" /></label>
      </div>
      <div class="sub-label">Спорядження</div>
      <textarea class="textarea text-long" rows="3" data-autogrow data-k="inventory" placeholder="Спорядження, зілля, артефакти...">${esc(c.inventory)}</textarea>
      <div class="sub-label">Особливості, передісторія, нотатки</div>
      ${renderTextBlock({ key: `pc:${c.id}:notes`, field: "notes", text: c.notes, uiState, placeholder: "Особливості класу, передісторія, нотатки..." })}
    </details>
  `;

  wireAccordionPersistence(container, uiState);

  // Saves only what changed, on top of the current version of the sheet
  const saveChar = (patch) => store.patchCharacter(c.id, patch);
  // The screen may be a moment behind the data, so rolls use the current numbers
  const live = () => store.getSnapshot().characters[c.id] || c;
  wireTextBlocks(container, {
    uiState,
    rerender: callbacks.rerender,
    getText: (field) => String(live()[field] || ""),
    save: saveChar,
    from: () => live().name || "Герой",
  });

  container.querySelector('[data-act="claim-pc"]')?.addEventListener("click", () => store.claimCharacter(c.id));
  container.querySelector('[data-act="release-pc"]')?.addEventListener("click", () => store.releaseCharacter(c.id));

  wireTokenPicker(container, "pc", c, saveChar, callbacks.rerender);

  container.querySelector('[data-act="spawn-token"]')?.addEventListener("click", () => {
    spawnSheetTokenOnMap("pc", live());
  });

  container.querySelector('[data-act="back"]')?.addEventListener("click", () => {
    uiState.selectedCharId = null;
    callbacks.rerender();
  });

  container.querySelectorAll('[data-act="open-hero-win"]').forEach((btn) => {
    btn.addEventListener("click", () => callbacks.openHeroWindow(Number(btn.dataset.slot), { charId: c.id }));
  });

  container.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.rollMode = btn.dataset.mode;
      callbacks.rerender();
    });
  });

  container.querySelector('[data-act="toggle-insp"]')?.addEventListener("click", () => {
    saveChar((cur) => ({ inspiration: !cur.inspiration }));
  });

  container.querySelector('[data-act="to-combat"]')?.addEventListener("click", async () => {
    await addSheetToCombat("pc", live());
    if (!store.isGM) await notify("Ініціативу надіслано ГМ.", "SUCCESS");
    callbacks.switchTab("combat");
  });

  container.querySelector('[data-act="link-token"]')?.addEventListener("click", () => {
    linkSelectedTokenToSheet("pc", live());
  });

  container.querySelector('[data-act="delete-pc"]')?.addEventListener("click", async () => {
    const cur = live();
    if (!confirm(`Видалити персонажа «${cur.name}»?`)) return;
    await store.deleteCharacter(c.id);
    uiState.selectedCharId = null;
    callbacks.rerender();
  });

  container.querySelector('[data-act="short-rest"]')?.addEventListener("click", async () => {
    const cur = live();
    const curMaxHd = Math.max(1, Number(cur.level) || 1);
    const curHdUsed = Math.max(0, Math.min(curMaxHd, Number(cur.hitDiceUsed) || 0));
    const curHdRemaining = Math.max(0, curMaxHd - curHdUsed);
    if (curHdRemaining <= 0) {
      await notify("Не залишилось кісток хітів! Потрібен довгий відпочинок.", "WARNING");
      return;
    }
    const curConMod = abilityMod(cur.abilities?.con ?? 10);
    const singleDie = singleHitDieFormula(cur.hitDice);
    const res = await doRoll(`${singleDie}${fmtMod(curConMod)}`, "Короткий відпочинок (лікування)", "normal", { minTotal: 0 });
    const heal = Math.max(0, res.total);
    await saveChar((s) => {
      const mHd = Math.max(1, Number(s.level) || 1);
      return {
        hp: Math.max(Number(s.hp) || 0, Math.min(Number(s.maxHp) || 0, (Number(s.hp) || 0) + heal)),
        hitDiceUsed: Math.min(mHd, (Number(s.hitDiceUsed) || 0) + 1),
      };
    });
  });

  container.querySelector('[data-act="toggle-ds"]')?.addEventListener("click", () => {
    uiState.showDeathSaves = !uiState.showDeathSaves;
    callbacks.rerender();
  });

  container.querySelector('[data-act="roll-death-save"]')?.addEventListener("click", async () => {
    const res = await doRoll("1d20", "Рятунок від смерті", "normal");
    const d20 = res.total;
    if (d20 === 20) {
      await saveChar({ hp: 1, deathSaves: { success: 0, fail: 0 } });
      await notify(`${live().name}: натуральна 20! Відновлює 1 ХП і отямлюється!`, "SUCCESS");
      return;
    }
    const key = d20 >= 10 ? "success" : "fail";
    const add = d20 === 1 ? 2 : 1;
    const updated = await saveChar((cur) => {
      const saves = { success: 0, fail: 0, ...cur.deathSaves };
      return { deathSaves: { ...saves, [key]: Math.min(3, saves[key] + add) } };
    });
    const dsAfter = updated?.deathSaves || {};
    if (dsAfter.fail >= 3) {
      await notify(`${updated.name}: 3 провали рятунків від смерті — персонаж загинув!`, "ERROR");
    } else if (dsAfter.success >= 3) {
      await notify(`${updated.name}: 3 успіхи — персонаж стабілізований!`, "SUCCESS");
    }
  });

  container.querySelectorAll("[data-ds-type]").forEach((pip) => {
    pip.addEventListener("click", () => {
      const t = pip.dataset.dsType;
      const idx = parseInt(pip.dataset.dsI, 10);
      const cur = ds[t] || 0;
      const nextVal = idx < cur ? idx : idx + 1;
      saveChar((cur) => ({ deathSaves: { ...cur.deathSaves, [t]: nextVal } }));
    });
  });

  container.querySelector('[data-act="roll-spell-atk"]')?.addEventListener("click", () => {
    const cur = live();
    const curProf = profBonusForLevel(cur.level);
    const curSpellAtk = curProf + abilityMod(cur.abilities?.[cur.spellAbility || "int"]);
    doRoll(`1d20${fmtMod(curSpellAtk)}`, "Атака заклинанням");
  });

  container.querySelectorAll("[data-k]").forEach((el) => {
    el.addEventListener("change", () => {
      const k = el.dataset.k;
      const val = el.type === "number" ? parseInt(el.value, 10) || 0 : el.value;
      saveChar({ [k]: val });
    });
  });

  container.querySelectorAll("[data-hp]").forEach((btn) => {
    btn.addEventListener("click", () => store.changeCharacterHp(c.id, parseInt(btn.dataset.hp, 10)));
  });

  // Clicking the "бонус" label must not roll initiative (the card around it does)
  container.querySelector(".init-bonus-wrap")?.addEventListener("click", (e) => e.stopPropagation());
  container.querySelector('[data-k="initiativeBonus"]')?.addEventListener("click", (e) => {
    e.stopPropagation();
  });

  container.querySelector("[data-roll-init]")?.addEventListener("click", () => {
    const cur = live();
    const curInit = abilityMod(cur.abilities?.dex) + (Number(cur.initiativeBonus) || 0);
    doRoll(`1d20${fmtMod(curInit)}`, "Ініціатива");
  });

  container.querySelector('[data-act="roll-4d6kh3"]')?.addEventListener("click", async () => {
    await saveChar({ abilities: await rollAbilities(live().name || snap.playerName, false) });
  });

  container.querySelectorAll("[data-ab]").forEach((el) => {
    el.addEventListener("change", () => {
      const ab = el.dataset.ab;
      saveChar((cur) => ({ abilities: { ...cur.abilities, [ab]: parseInt(el.value, 10) || 10 } }));
    });
  });

  container.querySelectorAll("[data-roll-ab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ab = ABILITIES.find((a) => a.key === btn.dataset.rollAb);
      const mod = abilityMod(live().abilities?.[ab.key]);
      doRoll(`1d20${fmtMod(mod)}`, `Перевірка (${ab.name})`);
    });
  });

  container.querySelectorAll("[data-save]").forEach((cb) => {
    cb.addEventListener("change", () => {
      saveChar((cur) => ({ saves: { ...cur.saves, [cb.dataset.save]: cb.checked } }));
    });
  });

  container.querySelectorAll("[data-roll-save]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ab = ABILITIES.find((a) => a.key === btn.dataset.rollSave);
      const cur = live();
      const mod = abilityMod(cur.abilities?.[ab.key]) + (cur.saves?.[ab.key] ? profBonusForLevel(cur.level) : 0);
      doRoll(`1d20${fmtMod(mod)}`, `Рятувальний кидок (${ab.name})`);
    });
  });

  container.querySelectorAll("[data-skill-prof]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const key = btn.dataset.skillProf;
      saveChar((cur) => ({ skills: { ...cur.skills, [key]: (Number(cur.skills?.[key] || 0) + 1) % 3 } }));
    });
  });

  container.querySelectorAll("[data-roll-skill]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const sk = SKILLS.find((s) => s.key === btn.dataset.rollSkill);
      const cur = live();
      const lvl = Number(cur.skills?.[sk.key] || 0);
      const mod = abilityMod(cur.abilities?.[sk.ability]) + lvl * profBonusForLevel(cur.level);
      doRoll(`1d20${fmtMod(mod)}`, sk.name);
    });
  });

  container.querySelectorAll(".action-block[data-atk-idx]").forEach((row) => {
    const idx = parseInt(row.dataset.atkIdx, 10);
    row.querySelectorAll("[data-atk-field]").forEach((input) => {
      input.addEventListener("change", () => {
        const f = input.dataset.atkField;
        saveChar((cur) => ({
          attacks: cur.attacks.map((atk, i) => {
            if (i !== idx) return atk;
            if (f === "ability") {
              const nextAbility = input.value;
              if (nextAbility === "manual") {
                return {
                  ...atk,
                  ability: "manual",
                  bonus: computeAttackBonus(cur, atk),
                  damage: computeAttackDamage(cur, atk),
                };
              }
              return {
                ...atk,
                ability: nextAbility,
                prof: atk.prof !== false,
                bonus: Number(atk.bonus) || 0,
              };
            }
            if (f === "prof") {
              return { ...atk, prof: input.checked };
            }
            const value = f === "bonus" ? parseInt(input.value, 10) || 0 : input.value;
            return { ...atk, [f]: value };
          }),
        }));
      });
    });
  });

  container.querySelectorAll("[data-atk-mode]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const key = chk.dataset.atkModeKey;
      const modeVal = chk.dataset.atkMode;
      uiState.atkRollModes = uiState.atkRollModes || {};
      const next = getLocalAtkRollFlags(uiState, key);
      next[modeVal] = chk.checked;
      if (!next.adv && !next.dis) {
        delete uiState.atkRollModes[key];
      } else {
        uiState.atkRollModes[key] = next;
      }
      callbacks.rerender();
    });
  });

  container.querySelectorAll("[data-atk-roll]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const cur = live();
      const idx = parseInt(btn.dataset.atkRoll, 10);
      const atk = cur.attacks[idx];
      if (!atk) return;
      if (atk.ability === "save") {
        const saveDc = computeSaveDc(cur, atk);
        const dmgFormula = computeAttackDamage(cur, atk);
        if (dmgFormula && dmgFormula !== "0") {
          await doRoll(dmgFormula, `${atk.name} (СЛ ${saveDc})`, "normal", { minTotal: 0 });
        } else {
          await notify(`${atk.name} — СЛ ряткидку: ${saveDc}`, "INFO");
        }
        return;
      }
      const { hit, dmg } = rollAttack({
        name: atk.name, bonus: computeAttackBonus(cur, atk), damage: computeAttackDamage(cur, atk),
        mode: getAttackRollMode(uiState, `pc:${cur.id}:${idx}`), roller: cur.name || snap.playerName, labelPrefix: `${cur.name}: `,
      });
      await store.recordRoll(hit);
      if (dmg) await store.recordRoll(dmg);
    });
  });

  container.querySelectorAll("[data-atk-hit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cur = live();
      const idx = parseInt(btn.dataset.atkHit, 10);
      const atk = cur.attacks[idx];
      if (!atk) return;
      doRoll(`1d20${fmtMod(computeAttackBonus(cur, atk))}`, `Атака: ${atk.name}`, getAttackRollMode(uiState, `pc:${cur.id}:${idx}`));
    });
  });

  container.querySelectorAll("[data-atk-dmg]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cur = live();
      const atk = cur.attacks[parseInt(btn.dataset.atkDmg, 10)];
      if (!atk) return;
      doRoll(computeAttackDamage(cur, atk) || "1d6", `Шкода: ${atk.name}`, "normal", { minTotal: 0 });
    });
  });

  container.querySelectorAll("[data-atk-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = parseInt(btn.dataset.atkDel, 10);
      saveChar((cur) => ({ attacks: cur.attacks.filter((_, i) => i !== idx) }));
    });
  });

  container.querySelector('[data-act="add-atk"]')?.addEventListener("click", () => {
    saveChar((cur) => ({
      attacks: [...(cur.attacks || []), { name: "Нова атака", ability: "melee", prof: true, bonus: 0, damage: "1d6", type: "" }],
    }));
  });

  container.querySelectorAll("[data-slot-max]").forEach((input) => {
    input.addEventListener("change", () => {
      const lvl = input.dataset.slotMax;
      const max = Math.max(0, Math.min(9, parseInt(input.value, 10) || 0));
      saveChar((cur) => ({
        spellSlots: { ...cur.spellSlots, [lvl]: { max, used: Math.min(cur.spellSlots?.[lvl]?.used || 0, max) } },
      }));
    });
  });

  container.querySelectorAll("[data-slot-lvl]").forEach((pip) => {
    pip.addEventListener("click", () => {
      const lvl = pip.dataset.slotLvl;
      const idx = parseInt(pip.dataset.slotI, 10);
      saveChar((cur) => {
        const slot = cur.spellSlots?.[lvl] || { max: 0, used: 0 };
        return { spellSlots: { ...cur.spellSlots, [lvl]: { ...slot, used: idx < slot.used ? idx : idx + 1 } } };
      });
    });
  });

  container.querySelector('[data-act="long-rest"]')?.addEventListener("click", () => {
    saveChar((cur) => {
      const curMaxHd = Math.max(1, Number(cur.level) || 1);
      return {
        hp: cur.maxHp,
        tempHp: 0,
        spellSlots: Object.fromEntries(
          Object.entries(cur.spellSlots || {}).map(([lvl, slot]) => [lvl, { ...slot, used: 0 }])
        ),
        hitDiceUsed: Math.max(0, (Number(cur.hitDiceUsed) || 0) - Math.max(1, Math.floor(curMaxHd / 2))),
        deathSaves: { success: 0, fail: 0 },
      };
    });
  });

  container.querySelectorAll("[data-coin]").forEach((input) => {
    input.addEventListener("change", () => {
      saveChar((cur) => ({ coins: { ...cur.coins, [input.dataset.coin]: parseInt(input.value, 10) || 0 } }));
    });
  });

  if (!store.canEditCharacter(c)) lockSheet(container);
}

export function renderNpcsTab(container, snap, uiState, callbacks) {
  ensureTokenInfoLoaded(callbacks.rerender);
  const allNpcs = Object.values(snap.npcs || {}).sort((a, b) =>
    (a.name || "").localeCompare(b.name || "", "uk")
  );
  const selected = uiState.selectedNpcId ? snap.npcs[uiState.selectedNpcId] : null;

  if (!selected) {
    const q = (uiState.npcSearch || "").trim().toLowerCase();
    const npcs = q
      ? allNpcs.filter(
          (n) =>
            (n.name || "").toLowerCase().includes(q) ||
            (n.sizeType || "").toLowerCase().includes(q) ||
            (n.cr || "").toLowerCase().includes(q)
        )
      : allNpcs;

    container.innerHTML = `
      <div class="section-bar">
        <span class="section-title">NPC та Монстри (${allNpcs.length})</span>
        <div class="btn-row">
          <select id="npc-tpl-select" class="select select-sm">
            <option value="">+ З шаблону...</option>
            ${Object.entries(NPC_TEMPLATES)
              .map(([key, tpl]) => `<option value="${key}">${esc(tpl.name)} (CR ${esc(tpl.cr.split(" ")[0])})</option>`)
              .join("")}
          </select>
          <button class="btn btn-sm btn-primary" data-act="new-npc">+ Новий</button>
        </div>
      </div>
      ${
        allNpcs.length > 0
          ? `<div class="npc-search-bar">
              <input id="npc-search-input" class="input" placeholder="Пошук NPC за назвою, типом або CR..." value="${esc(uiState.npcSearch || "")}" />
            </div>`
          : ""
      }
      <div class="entity-list">
        ${
          npcs.length === 0
            ? `<div class="empty-state">${
                allNpcs.length === 0
                  ? "Бестіарій порожній. Додайте NPC із шаблону, створіть вручну або попросіть AI згенерувати монстрів!"
                  : "Нічого не знайдено за цим запитом."
              }</div>`
            : npcs
                .map((n) => {
                  const fac = store.getFaction(n.faction || "monsters");
                  return `
                <div class="entity-card" data-open-npc="${esc(n.id)}">
                  ${renderAvatar("npc", n)}
                  <div class="entity-card-main">
                    <div class="entity-name">${esc(n.name)}</div>
                    <div class="entity-sub">
                      <span class="faction-dot" style="background:${esc(fac.color)}" title="Група: ${esc(fac.name)}"></span>
                      ${esc(n.sizeType)} • CR ${esc(n.cr)}
                    </div>
                  </div>
                  <div class="entity-stats">
                    <span class="stat-pill hp-pill ${hpClass(n.hp, n.maxHp)}">${ICON_HEART} ${n.hp}/${n.maxHp}</span>
                    <span class="stat-pill ac-pill">${ICON_SHIELD} ${n.ac}</span>
                    <button class="btn btn-xs btn-gold" data-spawn-npc="${esc(n.id)}" title="Поставити токен на карту">${ICON_PIN}</button>
                    <button class="btn btn-xs" data-quick-combat="${esc(n.id)}" title="Швидко додати в трекер бою">${ICON_SWORD}</button>
                  </div>
                </div>
              `;
                })
                .join("")
        }
      </div>
    `;

    container.querySelector("#npc-search-input")?.addEventListener("input", (e) => {
      uiState.npcSearch = e.target.value;
      const pos = e.target.selectionStart;
      callbacks.rerender();
      const restored = container.querySelector("#npc-search-input");
      if (restored) {
        restored.focus();
        restored.setSelectionRange(pos, pos);
      }
    });

    container.querySelector('[data-act="new-npc"]')?.addEventListener("click", async () => {
      const created = await store.upsertNpc(createEmptyNpc());
      uiState.selectedNpcId = created.id;
      callbacks.rerender();
    });

    container.querySelector("#npc-tpl-select")?.addEventListener("change", async (e) => {
      const key = e.target.value;
      if (!key || !NPC_TEMPLATES[key]) return;
      const created = await store.upsertNpc(createEmptyNpc(structuredClone(NPC_TEMPLATES[key])));
      uiState.selectedNpcId = created.id;
      callbacks.rerender();
    });

    container.querySelectorAll("[data-spawn-npc]").forEach((btn) => {
      btn.addEventListener("click", (e) => {
        e.stopPropagation();
        const npc = snap.npcs[btn.dataset.spawnNpc];
        if (npc) spawnSheetTokenOnMap("npc", npc);
      });
    });

    container.querySelectorAll("[data-quick-combat]").forEach((btn) => {
      btn.addEventListener("click", async (e) => {
        e.stopPropagation();
        const npc = snap.npcs[btn.dataset.quickCombat];
        if (!npc) return;
        await addSheetToCombat("npc", npc, { hidden: false });
        callbacks.switchTab("combat");
      });
    });

    container.querySelectorAll("[data-open-npc]").forEach((el) => {
      el.addEventListener("click", () => {
        uiState.selectedNpcId = el.dataset.openNpc;
        callbacks.rerender();
      });
    });
    return;
  }

  const n = selected;
  const secretRoll = Boolean(uiState.npcSecretRoll);

  const openSec = uiState.openSections || {};
  const npcChat = (uiState.npcChats || {})[n.id] || [];
  const npcAiBusy = uiState.npcAiBusyId === n.id;

  const doRoll = async (formula, label, modeOverride = null, extraOpts = {}) => {
    const res = rollFormula(formula, {
      label: `${n.name}: ${label}`,
      roller: n.name,
      mode: modeOverride || uiState.rollMode || "normal",
      secret: secretRoll,
      ...extraOpts,
    });
    await store.recordRoll(res);
  };

  container.innerHTML = `
    <div class="sheet-top">
      <button class="btn btn-sm" data-act="back">← Бестіарій</button>
      <label class="toggle-inline" title="Таємний кидок — бачить тільки ГМ">
        <input type="checkbox" id="npc-secret-cb" ${secretRoll ? "checked" : ""} />
        <span>Таємно</span>
      </label>
      ${renderRollModes(uiState.rollMode || "normal")}
      <div class="btn-row sheet-actions">
        <button class="btn btn-xs btn-gold" data-act="spawn-token" title="Поставити токен на карту">${ICON_PIN} На карту</button>
        <button class="btn btn-xs btn-primary" data-act="to-combat" title="Додати в бій">${ICON_SWORD} У бій</button>
        <button class="btn btn-xs" data-act="dup-npc" title="Створити копію цього NPC">${ICON_COPY} Копія</button>
        <button class="btn btn-xs ${n.tokenId ? "btn-linked" : ""}" data-act="link-token" title="${n.tokenId ? "Токен прив'язано (клік щоб переприв'язати до вибраного на карті)" : "Прив'язати до токена, вибраного на карті"}">${ICON_TARGET} ${n.tokenId ? "Токен ✓" : "Токен"}</button>
        <button class="btn btn-xs btn-danger sheet-delete" data-act="delete-npc" title="Видалити NPC">${ICON_TRASH}</button>
      </div>
    </div>

    ${renderTokenPickerCard("npc", n)}

    <div class="card">
      <div class="form-grid-2">
        <label class="field"><span>Ім'я</span><input class="input" data-k="name" value="${esc(n.name)}" /></label>
        <label class="field"><span>CR / Небезпека</span><input class="input" data-k="cr" value="${esc(n.cr)}" /></label>
        <label class="field"><span>Розмір та тип</span><input class="input" data-k="sizeType" value="${esc(n.sizeType)}" /></label>
        <label class="field">
          <span>Група (Фракція)</span>
          <select class="select" data-k="faction">
            ${(snap.factions?.groups || [])
              .map(
                (g) =>
                  `<option value="${esc(g.id)}" ${(n.faction || "monsters") === g.id ? "selected" : ""}>${esc(g.name)}</option>`
              )
              .join("")}
          </select>
        </label>
      </div>
    </div>

    <div class="combat-strip">
      <div class="mini-stat">
        <label>КБ (AC)</label>
        <input class="input center" type="number" data-k="ac" value="${n.ac}" />
      </div>
      <div class="mini-stat hp-box">
        <label>ХП / Макс</label>
        <div class="hp-inputs">
          <input class="input center" type="number" data-k="hp" value="${n.hp}" />
          <span>/</span>
          <input class="input center" type="number" data-k="maxHp" value="${n.maxHp}" />
        </div>
        <div class="hp-btns">
          <button class="btn btn-xxs btn-danger" data-hp="-5">-5</button>
          <button class="btn btn-xxs btn-danger" data-hp="-1">-1</button>
          <button class="btn btn-xxs btn-success" data-hp="1">+1</button>
          <button class="btn btn-xxs btn-success" data-hp="5">+5</button>
        </div>
      </div>
      <div class="mini-stat" style="flex:1.2">
        <label>Швидкість</label>
        <input class="input center" data-k="speed" value="${esc(n.speed)}" />
      </div>
    </div>

    <div class="abilities-bar">
      <span class="muted" style="font-size:11px">Характеристики</span>
      <button class="btn btn-xxs" data-act="roll-4d6kh3" title="Автоматично накидати всі 6 характеристик методом 4d6 (відкинути найменший)">${ICON_DICE} Накидати 4d6kh3</button>
    </div>

    <div class="abilities-grid">
      ${ABILITIES.map((ab) => {
        const val = n.abilities?.[ab.key] ?? 10;
        const mod = abilityMod(val);
        return `
          <div class="ability-box">
            <button class="ability-roll" data-roll-ab="${ab.key}">
              <span class="ab-short">${ab.short}</span>
              <span class="ab-mod">${fmtMod(mod)}</span>
            </button>
            <input class="ab-score" type="number" min="1" max="30" data-ab="${ab.key}" value="${val}" />
          </div>
        `;
      }).join("")}
    </div>

    <div class="card">
      <div class="section-subtitle">Дії та Атаки</div>
      <div class="attacks-list">
        ${(n.actions || []).map((act, idx) => renderAttackBlock(idx, act, NPC_ACTION_FIELDS, null, uiState, `npc:${n.id}:${idx}`)).join("")}
      </div>
      <button class="btn btn-xs" style="margin-top:6px" data-act="add-npc-action">+ Додати дію</button>
    </div>

    <div class="card">
      <label class="field"><span>Спасброски / Навички</span><input class="input" data-k="skillsText" value="${esc(n.skillsText)}" placeholder="Скритність +6, Сприйняття +3" /></label>
      <div class="field" style="margin-top:6px"><span>Особливості (Traits)</span>${renderTextBlock({ key: `npc:${n.id}:traits`, field: "traits", text: n.traits, uiState, placeholder: "• Нюх: перевага на Сприйняття за запахом..." })}</div>
      <label class="field" style="margin-top:6px"><span>Таємні нотатки ГМ</span><textarea class="textarea text-long" rows="3" data-autogrow data-k="notes">${esc(n.notes)}</textarea></label>
    </div>

    <details class="card accordion" data-section="npcAiChat" ${openSec.npcAiChat ? "open" : ""}>
      <summary>🤖 Діалог з NPC (ШІ)</summary>
      <div class="ai-chat-log">
        ${
          npcChat.length === 0
            ? `<div class="muted" style="font-size:11px">Напишіть, що кажуть або роблять гравці — NPC відповість в образі з урахуванням таємних нотаток і пригоди.</div>`
            : npcChat
                .map(
                  (m, i) => `
              <div class="ai-chat-msg ${m.role === "player" ? "ai-msg-player" : "ai-msg-npc"}">
                <div class="ai-chat-head">
                  <strong>${m.role === "player" ? "Гравці" : esc(n.name)}</strong>
                  ${m.mood ? `<span class="tag">${esc(m.mood)}</span>` : ""}
                  ${
                    m.role === "npc"
                      ? `<button class="btn btn-xxs" data-ai-say-idx="${i}" title="Показати репліку всім гравцям" style="margin-left:auto">📢</button>`
                      : ""
                  }
                </div>
                <div>${esc(m.text)}</div>
                ${m.suggestedCheck ? `<div class="ai-check-pill">🎲 Порада ГМ: ${esc(m.suggestedCheck)}</div>` : ""}
                ${
                  m.audioUrl
                    ? `<audio class="ai-audio" controls preload="none" src="${m.audioUrl}"></audio>`
                    : ""
                }
              </div>
            `
                )
                .join("")
        }
      </div>
      <div class="form-row" style="margin-top:6px">
        <input id="npc-ai-msg" class="input" data-keep="1" placeholder="Що кажуть гравці?" ${npcAiBusy ? "disabled" : ""} />
        <button class="btn btn-xs btn-primary" data-act="npc-ai-send" ${npcAiBusy ? "disabled" : ""}>${npcAiBusy ? "..." : "Запитати"}</button>
      </div>
      <div class="btn-row" style="margin-top:5px; justify-content:space-between; align-items:center;">
        <label class="toggle-inline">
          <input type="checkbox" id="npc-ai-voice" ${uiState.npcAiVoice ? "checked" : ""} />
          <span>🔊 Голос (Gemini Live)</span>
        </label>
        ${npcChat.length > 0 ? `<button class="btn btn-xxs" data-act="npc-ai-clear">Очистити чат</button>` : ""}
      </div>
    </details>
  `;

  wireAccordionPersistence(container, uiState);
  const saveNpc = (patch) => store.patchNpc(n.id, patch);
  const live = () => store.getSnapshot().npcs[n.id] || n;
  wireTextBlocks(container, {
    uiState,
    rerender: callbacks.rerender,
    getText: (field) => String(live()[field] || ""),
    save: saveNpc,
    from: () => live().name || "NPC",
  });

  wireTokenPicker(container, "npc", n, saveNpc, callbacks.rerender);

  container.querySelector('[data-act="spawn-token"]')?.addEventListener("click", () => {
    spawnSheetTokenOnMap("npc", live());
  });

  container.querySelector('[data-act="back"]')?.addEventListener("click", () => {
    uiState.selectedNpcId = null;
    callbacks.rerender();
  });

  container.querySelectorAll("[data-mode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.rollMode = btn.dataset.mode;
      callbacks.rerender();
    });
  });

  container.querySelector("#npc-secret-cb")?.addEventListener("change", (e) => {
    uiState.npcSecretRoll = e.target.checked;
  });

  container.querySelector('[data-act="to-combat"]')?.addEventListener("click", async () => {
    await addSheetToCombat("npc", live(), { hidden: false });
    callbacks.switchTab("combat");
  });

  container.querySelector('[data-act="dup-npc"]')?.addEventListener("click", async () => {
    const cur = live();
    const copy = createEmptyNpc({ ...structuredClone(cur), id: uid("npc"), name: `${cur.name} (копія)`, tokenId: null });
    const created = await store.upsertNpc(copy);
    uiState.selectedNpcId = created.id;
    callbacks.rerender();
  });

  container.querySelector('[data-act="link-token"]')?.addEventListener("click", () => {
    linkSelectedTokenToSheet("npc", live());
  });

  container.querySelector('[data-act="delete-npc"]')?.addEventListener("click", async () => {
    const cur = live();
    if (!confirm(`Видалити NPC «${cur.name}»?`)) return;
    await store.deleteNpc(n.id);
    uiState.selectedNpcId = null;
    callbacks.rerender();
  });

  container.querySelectorAll("[data-k]").forEach((el) => {
    el.addEventListener("change", () => {
      const k = el.dataset.k;
      const val = el.type === "number" ? parseInt(el.value, 10) || 0 : el.value;
      saveNpc({ [k]: val });
    });
  });

  container.querySelectorAll("[data-hp]").forEach((btn) => {
    btn.addEventListener("click", () => store.changeNpcHp(n.id, parseInt(btn.dataset.hp, 10)));
  });

  container.querySelector('[data-act="roll-4d6kh3"]')?.addEventListener("click", async () => {
    await saveNpc({ abilities: await rollAbilities(live().name, true) });
  });

  container.querySelectorAll("[data-ab]").forEach((el) => {
    el.addEventListener("change", () => {
      saveNpc((cur) => ({ abilities: { ...cur.abilities, [el.dataset.ab]: parseInt(el.value, 10) || 10 } }));
    });
  });

  container.querySelectorAll("[data-roll-ab]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const ab = ABILITIES.find((a) => a.key === btn.dataset.rollAb);
      const mod = abilityMod(live().abilities?.[ab.key]);
      doRoll(`1d20${fmtMod(mod)}`, `Перевірка (${ab.name})`);
    });
  });

  container.querySelectorAll(".action-block[data-act-idx]").forEach((row) => {
    const idx = parseInt(row.dataset.actIdx, 10);
    row.querySelectorAll("[data-af]").forEach((input) => {
      input.addEventListener("change", () => {
        const f = input.dataset.af;
        const value = f === "hit" ? parseInt(input.value, 10) || 0 : input.value;
        saveNpc((cur) => ({ actions: cur.actions.map((act, i) => (i === idx ? { ...act, [f]: value } : act)) }));
      });
    });
  });

  container.querySelectorAll("[data-atk-mode]").forEach((chk) => {
    chk.addEventListener("change", () => {
      const key = chk.dataset.atkModeKey;
      const modeVal = chk.dataset.atkMode;
      uiState.atkRollModes = uiState.atkRollModes || {};
      const next = getLocalAtkRollFlags(uiState, key);
      next[modeVal] = chk.checked;
      if (!next.adv && !next.dis) {
        delete uiState.atkRollModes[key];
      } else {
        uiState.atkRollModes[key] = next;
      }
      callbacks.rerender();
    });
  });

  container.querySelectorAll("[data-npc-roll]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const cur = live();
      const idx = parseInt(btn.dataset.npcRoll, 10);
      const act = cur.actions[idx];
      if (!act) return;
      const { hit, dmg } = rollAttack({
        name: act.name, bonus: act.hit, damage: act.damage,
        mode: getAttackRollMode(uiState, `npc:${cur.id}:${idx}`), roller: cur.name, labelPrefix: `${cur.name}: `,
        secret: Boolean(uiState.npcSecretRoll),
      });
      await store.recordRoll(hit);
      if (dmg) await store.recordRoll(dmg);
    });
  });

  container.querySelectorAll("[data-npc-hit]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const cur = live();
      const idx = parseInt(btn.dataset.npcHit, 10);
      const act = cur.actions[idx];
      if (!act) return;
      doRoll(`1d20${fmtMod(Number(act.hit) || 0)}`, `Атака: ${act.name}`, getAttackRollMode(uiState, `npc:${cur.id}:${idx}`));
    });
  });

  container.querySelectorAll("[data-npc-dmg]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const act = live().actions[parseInt(btn.dataset.npcDmg, 10)];
      doRoll(act.damage || "1d6", `Шкода: ${act.name}`, "normal", { minTotal: 0 });
    });
  });

  container.querySelectorAll("[data-npc-del]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = parseInt(btn.dataset.npcDel, 10);
      saveNpc((cur) => ({ actions: cur.actions.filter((_, i) => i !== idx) }));
    });
  });

  container.querySelector('[data-act="add-npc-action"]')?.addEventListener("click", () => {
    saveNpc((cur) => ({ actions: [...(cur.actions || []), { name: "Удар", hit: 3, damage: "1d6+1", note: "" }] }));
  });

  container.querySelector("#npc-ai-voice")?.addEventListener("change", (e) => {
    uiState.npcAiVoice = e.target.checked;
  });

  container.querySelector('[data-act="npc-ai-clear"]')?.addEventListener("click", () => {
    if (uiState.npcChats) delete uiState.npcChats[n.id];
    callbacks.rerender();
  });

  container.querySelectorAll("[data-ai-say-idx]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const m = ((uiState.npcChats || {})[n.id] || [])[parseInt(btn.dataset.aiSayIdx, 10)];
      if (m?.text) await store.sayToRoom(live().name, m.text);
    });
  });

  const sendNpcAi = async () => {
    const inp = container.querySelector("#npc-ai-msg");
    const msg = inp?.value.trim();
    if (!msg) return;
    inp.value = "";
    uiState.npcChats = uiState.npcChats || {};
    const prevHist = uiState.npcChats[n.id] || [];
    const nextHist = [...prevHist, { role: "player", text: msg }];
    uiState.npcChats[n.id] = nextHist;
    uiState.npcAiBusyId = n.id;
    callbacks.rerender();
    try {
      const resp = await bridge.fetch("/api/ai/npc-chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          npcId: n.id,
          message: msg,
          history: prevHist,
          voice: Boolean(uiState.npcAiVoice),
        }),
      });
      const res = await resp.json();
      if (!resp.ok || !res.ok) throw new Error(res.error || `HTTP ${resp.status}`);
      const d = res.data || {};
      const audioUrl = d.audioBase64 ? `data:${d.audioMime || "audio/wav"};base64,${d.audioBase64}` : "";
      uiState.npcChats[n.id] = [
        ...uiState.npcChats[n.id],
        {
          role: "npc",
          text: d.speech || "...",
          mood: d.mood || "",
          suggestedCheck: d.suggestedCheck || "",
          audioUrl,
        },
      ];
    } finally {
      uiState.npcAiBusyId = null;
      callbacks.rerender();
    }
  };

  container.querySelector('[data-act="npc-ai-send"]')?.addEventListener("click", sendNpcAi);
  container.querySelector("#npc-ai-msg")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") sendNpcAi();
  });
}
