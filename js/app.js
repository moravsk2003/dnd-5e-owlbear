import OBR from "./obr-sdk.js";
import { rollFormula } from "./dice.js";
import { store, NS } from "./store.js";
import { bridge } from "./bridge.js";
import { renderCharactersTab, renderNpcsTab } from "./sheets.js";
import { renderCombatTab } from "./combat.js";
import { renderToolsTab } from "./tools.js";
import { SafeRenderer, fitTextarea, fitAllTextareas } from "./editing.js";
import { autoCombat } from "./auto-combat.js";
import {
  setupWindowResize,
  DICE_SIZE_CONFIG,
  heroSizeConfig,
  loadSavedWindowSize,
} from "./window-size.js";
import { repairBrokenTokenImages } from "./scene-images.js";

// index.html?view=dice is the separate dice window
// index.html?view=hero&slot=1|2 are the two separate hero sheet windows
const URL_PARAMS = new URLSearchParams(window.location.search);
const VIEW_PARAM = URL_PARAMS.get("view");
const DICE_VIEW = VIEW_PARAM === "dice";
const HERO_VIEW = VIEW_PARAM === "hero";
const HERO_SLOT = URL_PARAMS.get("slot") === "2" ? 2 : 1;
const INITIAL_HERO_CHAR_ID = HERO_VIEW ? (URL_PARAMS.get("charId") || "") : "";
const DICE_WINDOW_ID = `${NS}/dice-window`;
const DICE_CORNER_KEY = "ua_dnd_hub_dice_corner_v1";
const HERO_WINDOW_DEFAULTS = { 1: "tl", 2: "tr" };
const heroWindowId = (slot) => `${NS}/hero-window-${slot}`;
const heroCornerKey = (slot) => `ua_dnd_hub_hero_corner_${slot}_v1`;
const heroCharKey = (slot) => `ua_dnd_hub_hero_char_${slot}_v1`;
import {
  syncBarsAfterHpChange,
  isTokenBarsEnabled,
  setTokenBarsEnabled,
  isHideNpcBarsEnabled,
  setHideNpcBarsEnabled,
} from "./token-bars.js";

const uiState = {
  activeTab: DICE_VIEW ? "dice" : "characters", // "characters" | "npcs" | "combat" | "dice"
  heroWindowSlot: HERO_VIEW ? HERO_SLOT : null,
  selectedCharId: null,
  selectedNpcId: null,
  selectedTokenIds: [],
  npcSearch: "",
  rollMode: "normal",
  diceCount: 1,
  diceMod: 0,
  diceSecret: false,
  npcSecretRoll: false,
  showDeathSaves: false,
  openSections: { skills: true, attacks: true, spells: false, inventory: false },
  showSettings: false,
  lastAiTurn: null,
  aiBusyEntryId: null,
  npcChats: {},
  npcAiBusyId: null,
};

let bridgeStatus = { connected: false, replaced: false, url: bridge.url };
let toastTimer = null;
let renderer = null;
const HANDOUT_VIEW_KEY = "ua_dnd_hub_handout_view_v1";

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function defenseTagHtml(roll) {
  if (!roll?.defenseTag) return "";
  const kind = roll.defenseKind === "vuln" || roll.defenseKind === "resist" || roll.defenseKind === "immune"
    ? roll.defenseKind
    : "neutral";
  return `<span class="tag tag-def-${kind}">${esc(roll.defenseTag)}</span>`;
}

function rollDisplayTotal(roll) {
  return Number.isFinite(roll?.effectiveTotal) ? roll.effectiveTotal : roll?.total;
}

function rollDetailText(roll) {
  const base = `${roll.formula} → ${roll.breakdown}`;
  return Number.isFinite(roll?.effectiveTotal) ? `${base} = ${roll.total}` : base;
}

function showRollToast(roll) {
  if (roll.secret && store.role !== "GM") return;
  const el = document.getElementById("roll-toast");
  if (!el) return;

  const badge = roll.isCrit
    ? `<span class="badge badge-green">КРИТ 20!</span>`
    : roll.isFumble
      ? `<span class="badge badge-danger">Провал 1!</span>`
      : "";
  const secretTag = roll.secret ? `<span class="badge">Таємно</span>` : "";
  const defTag = defenseTagHtml(roll);

  if (roll.kind === "card") {
    el.innerHTML = `
      <div class="toast-head">
        <strong>📜 ${esc(roll.label)}</strong>
        <span class="toast-detail">${esc(roll.roller)}</span>
      </div>
      <div class="toast-card-text">${esc(roll.text)}</div>
    `;
    showToast(el, 10000);
    return;
  }

  const atk = roll.attackOf; // damage rolled together with its hit: show both numbers
  if (atk) {
    const hitBadge = atk.isCrit ? `<span class="badge badge-green">КРИТ 20!</span>` : "";
    const modeTag = atk.mode === "adv" ? " (перевага)" : atk.mode === "dis" ? " (перешкода)" : "";
    el.innerHTML = `
      <div class="toast-head">
        <strong>${esc(roll.label.replace(/Шкода( \(КРИТ!\))?: /, "Атака: "))}</strong>
        <span>${hitBadge} ${secretTag}</span>
      </div>
      <div class="toast-body toast-attack">
        <span class="toast-part"><span class="toast-k">🎯 Влучання</span><span class="toast-total ${atk.isCrit ? "crit" : ""}">${atk.total}</span><span class="toast-detail">${esc(atk.breakdown)}${modeTag}</span></span>
        <span class="toast-part"><span class="toast-k">💥 Шкода</span><span class="toast-total">${roll.total}</span><span class="toast-detail">${esc(roll.formula)} → ${esc(roll.breakdown)}</span></span>
      </div>
    `;
    showToast(el, 6500);
    return;
  }

  el.innerHTML = `
    <div class="toast-head">
      <strong>${esc(roll.label)}</strong>
      <span>${defTag} ${badge} ${secretTag}</span>
    </div>
    <div class="toast-body">
      <span class="toast-total ${roll.isCrit ? "crit" : roll.isFumble ? "fumble" : ""}">${rollDisplayTotal(roll)}</span>
      <span class="toast-detail">${esc(rollDetailText(roll))}</span>
    </div>
  `;
  showToast(el, 4500);
}

function showToast(el, ms) {
  el.classList.add("visible");
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove("visible"), ms);
}

/** Every failed action ends up here, so nothing fails silently. */
function showError(err) {
  console.error(err);
  const el = document.getElementById("roll-toast");
  if (!el) return;
  el.innerHTML = `
    <div class="toast-head"><strong>Не вдалося</strong></div>
    <div class="toast-body"><span class="toast-detail">${esc(err?.message || err)}</span></div>
  `;
  showToast(el, 8000);
}

function renderDiceTab(container, snap) {
  const isGM = snap.role === "GM";
  const diceSides = [4, 6, 8, 10, 12, 20, 100];
  const rolls = snap.rolls || [];
  // A hit and its damage (one attack click) are shown as one card
  const rollsById = new Map(rolls.map((r) => [r.id, r]));
  const pairedHitIds = new Set(rolls.filter((r) => r.pairOf && rollsById.has(r.pairOf)).map((r) => r.pairOf));
  const cnt = Math.max(1, Math.min(20, Number(uiState.diceCount) || 1));
  const mod = Number(uiState.diceMod) || 0;
  const modSuffix = mod > 0 ? `+${mod}` : mod < 0 ? `${mod}` : "";

  const execDice = async (formula, label) => {
    const res = rollFormula(formula, {
      label: label || `Кидок ${formula}`,
      roller: snap.playerName || (isGM ? "ГМ" : "Гравець"),
      mode: uiState.rollMode,
      secret: isGM && uiState.diceSecret,
    });
    await store.recordRoll(res);
  };

  const canPopOut = !DICE_VIEW && OBR.isAvailable && Boolean(OBR.popover?.open);
  container.innerHTML = `
    ${
      canPopOut
        ? `<div class="section-bar" style="margin-top:0">
            <span class="muted" style="font-size:11px">Кубики завжди під рукою, поверх карти:</span>
            <button class="btn btn-xs btn-gold" id="dice-popout-btn">🗗 Окреме вікно</button>
          </div>`
        : ""
    }
    <div class="card">
      <div class="dice-modes">
        <button class="btn btn-xs ${uiState.rollMode === "normal" ? "btn-gold" : ""}" data-dmode="normal">Звичайний</button>
        <button class="btn btn-xs ${uiState.rollMode === "adv" ? "btn-gold" : ""}" data-dmode="adv">Перевага</button>
        <button class="btn btn-xs ${uiState.rollMode === "dis" ? "btn-gold" : ""}" data-dmode="dis">Перешкода</button>
        ${
          isGM
            ? `<label class="toggle-inline" style="margin-left:auto">
                <input type="checkbox" id="dice-secret-cb" ${uiState.diceSecret ? "checked" : ""} />
                <span>Таємно</span>
              </label>`
            : ""
        }
      </div>

      <div class="dice-qty-bar">
        <span class="muted" style="font-size:11px">Кільк.:</span>
        ${[1, 2, 3, 4]
          .map(
            (n) => `<button class="btn btn-xxs ${cnt === n ? "btn-gold" : ""}" data-dcnt="${n}">${n}×</button>`
          )
          .join("")}
        <span class="muted" style="font-size:11px; margin-left:auto">Мод.:</span>
        <input id="dice-mod-input" class="input input-xxs center" type="number" value="${mod}" title="Модифікатор до швидких кубиків" />
      </div>

      <div class="dice-grid">
        ${diceSides
          .map(
            (s) => `<button class="dice-btn" data-quick-sides="${s}">${cnt > 1 ? `${cnt}` : ""}d${s}${modSuffix}</button>`
          )
          .join("")}
      </div>

      <div class="form-row" style="margin-top:8px">
        <input id="dice-formula-input" class="input" data-keep="1" placeholder="Формула, напр. 2d6+3 або 4d6kh3" value="1d20+5" />
        <input id="dice-label-input" class="input input-sm" data-keep="1" placeholder="Назва" />
        <button class="btn btn-primary btn-sm" id="dice-roll-btn">Кинути</button>
      </div>
    </div>

    <div class="section-bar">
      <span class="section-title">Історія кидків (${rolls.length - pairedHitIds.size})</span>
      ${
        isGM && rolls.length > 0
          ? `<button class="btn btn-xs btn-danger" id="dice-clear-btn">Очистити</button>`
          : ""
      }
    </div>

    <div class="roll-log">
      ${
        rolls.length === 0
          ? `<div class="empty-state">Кидків ще немає. Натисніть на кубик вище або клікніть по навичці/атаці в листі персонажа.</div>`
          : rolls
              .filter((r) => !pairedHitIds.has(r.id))
              .map((r) => {
                const time = new Date(r.timestamp || Date.now()).toLocaleTimeString("uk-UA", {
                  hour: "2-digit",
                  minute: "2-digit",
                });
                if (r.kind === "card") {
                  return `
                  <div class="roll-item roll-card">
                    <div class="roll-item-left">
                      <div class="roll-label">📜 ${esc(r.label)}</div>
                      <div class="roll-card-text">${esc(r.text)}</div>
                      <div class="roll-meta">${esc(r.roller)} • ${time}</div>
                    </div>
                  </div>
                `;
                }
                const hit = r.pairOf ? rollsById.get(r.pairOf) : null;
                if (hit) {
                  return `
                  <div class="roll-item roll-attack ${hit.isCrit ? "is-crit" : ""} ${r.secret ? "is-secret" : ""}">
                    <div class="roll-item-left">
                      <div class="roll-label">${esc(hit.label)} ${defenseTagHtml(r)} ${r.secret ? '<span class="tag">Таємно</span>' : ""}</div>
                      <div class="roll-meta">🎯 ${esc(hit.breakdown)} • 💥 ${esc(rollDetailText(r))}</div>
                      <div class="roll-meta">${esc(r.roller)} • ${time}</div>
                    </div>
                    <div class="roll-pair">
                      <span class="roll-pair-part" title="Влучання"><small>🎯</small><b class="${hit.isCrit ? "crit" : ""}">${hit.total}</b></span>
                      <span class="roll-pair-part" title="Шкода"><small>💥</small><b>${rollDisplayTotal(r)}</b></span>
                    </div>
                  </div>
                `;
                }
                return `
                  <div class="roll-item ${r.isCrit ? "is-crit" : r.isFumble ? "is-fumble" : ""} ${r.secret ? "is-secret" : ""}">
                    <div class="roll-item-left">
                      <div class="roll-label">${esc(r.label)} ${defenseTagHtml(r)} ${r.secret ? '<span class="tag">Таємно</span>' : ""}</div>
                      <div class="roll-meta">${esc(r.roller)} • ${esc(rollDetailText(r))} • ${time}</div>
                    </div>
                    <div class="roll-total">${rollDisplayTotal(r)}</div>
                  </div>
                `;
              })
              .join("")
      }
    </div>
  `;

  container.querySelectorAll("[data-dmode]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.rollMode = btn.dataset.dmode;
      render();
    });
  });

  container.querySelector("#dice-secret-cb")?.addEventListener("change", (e) => {
    uiState.diceSecret = e.target.checked;
  });

  container.querySelectorAll("[data-dcnt]").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.diceCount = parseInt(btn.dataset.dcnt, 10) || 1;
      render();
    });
  });

  container.querySelector("#dice-mod-input")?.addEventListener("change", (e) => {
    uiState.diceMod = parseInt(e.target.value, 10) || 0;
    renderer.request(); // not at once: the next click may already be on a die
  });

  container.querySelectorAll("[data-quick-sides]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const bonus = Number(uiState.diceMod) || 0;
      const f = `${cnt}d${btn.dataset.quickSides}${bonus > 0 ? "+" : ""}${bonus || ""}`;
      return execDice(f, `Кидок ${f}`);
    });
  });

  const runCustom = () => {
    const f = container.querySelector("#dice-formula-input").value.trim() || "1d20";
    const lbl = container.querySelector("#dice-label-input").value.trim() || `Кидок ${f}`;
    execDice(f, lbl);
  };

  container.querySelector("#dice-roll-btn")?.addEventListener("click", runCustom);
  container.querySelector("#dice-formula-input")?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") runCustom();
  });
  container.querySelector("#dice-clear-btn")?.addEventListener("click", () => store.clearRolls());
  container.querySelector("#dice-popout-btn")?.addEventListener("click", () => openDiceWindow());
}

function loadCorner(key, fallback = "br") {
  try {
    const c = localStorage.getItem(key);
    return ["tl", "tr", "bl", "br"].includes(c) ? c : fallback;
  } catch {
    return fallback;
  }
}

function saveCorner(key, corner) {
  try {
    localStorage.setItem(key, corner);
  } catch {
    // ignore
  }
}

function loadHeroCharId(slot) {
  try {
    return localStorage.getItem(heroCharKey(slot)) || "";
  } catch {
    return "";
  }
}

function saveHeroCharId(slot, charId) {
  try {
    if (charId) localStorage.setItem(heroCharKey(slot), charId);
    else localStorage.removeItem(heroCharKey(slot));
  } catch {
    // ignore
  }
}

/**
 * Opens a small window over the map in one of the four screen corners. Owlbear cannot
 * move an open window, so the corner is chosen with the arrows in its header.
 */
async function openCornerPopover({ id, url, width, height, corner }) {
  const [vw, vh] = await Promise.all([OBR.viewport.getWidth(), OBR.viewport.getHeight()]);
  const margin = 16;
  const right = corner.endsWith("r");
  const bottom = corner.startsWith("b");
  // Owlbear's tool column on the right, its menus on top and its zoom/toolbar at the bottom stay uncovered
  const RIGHT_TOOLS = 76;
  const TOP_BAR = 72;
  const BOTTOM_BAR = 72;
  const origin = { horizontal: right ? "RIGHT" : "LEFT", vertical: bottom ? "BOTTOM" : "TOP" };
  const fitW = Math.min(width, Math.max(300, vw - RIGHT_TOOLS - margin));
  const fitH = Math.min(height, Math.max(360, vh - TOP_BAR - BOTTOM_BAR));
  await OBR.popover.open({
    id,
    url: extRelUrl(url),
    width: fitW,
    height: fitH,
    anchorReference: "POSITION",
    anchorPosition: { left: right ? vw - RIGHT_TOOLS : margin, top: bottom ? vh - BOTTOM_BAR : TOP_BAR },
    anchorOrigin: origin,
    transformOrigin: origin,
    disableClickAway: true,
    marginThreshold: margin,
  });
}

async function openDiceWindow(corner = loadCorner(DICE_CORNER_KEY, "br")) {
  saveCorner(DICE_CORNER_KEY, corner);
  const size = loadSavedWindowSize(DICE_SIZE_CONFIG) || DICE_SIZE_CONFIG.presets[0];
  await openCornerPopover({
    id: DICE_WINDOW_ID,
    url: "./index.html?view=dice",
    width: size.width,
    height: size.height,
    corner,
  });
}

async function openHeroWindow(slot = 1, { corner, charId } = {}) {
  const s = slot === 2 ? 2 : 1;
  const nextCorner = corner || loadCorner(heroCornerKey(s), HERO_WINDOW_DEFAULTS[s] || "tl");
  saveCorner(heroCornerKey(s), nextCorner);
  let targetChar = charId;
  if (charId !== undefined) {
    saveHeroCharId(s, charId || "");
  } else {
    targetChar = loadHeroCharId(s);
  }
  const qs = new URLSearchParams({ view: "hero", slot: String(s) });
  if (targetChar) qs.set("charId", targetChar);
  const cfg = heroSizeConfig(s);
  const size = loadSavedWindowSize(cfg) || cfg.presets[0];
  await openCornerPopover({
    id: heroWindowId(s),
    url: `./index.html?${qs.toString()}`,
    width: size.width,
    height: size.height,
    corner: nextCorner,
  });
}

function setupCornerWindowChrome({ bodyClass, title, corner, onCorner, onClose, closeTitle }) {
  document.body.classList.add(bodyClass);
  const header = document.querySelector(".app-header");
  if (!header) return null;
  const brand = header.querySelector(".brand");
  if (brand) brand.insertAdjacentHTML("beforeend", `<span class="dice-win-title">${esc(title)}</span>`);
  const bar = document.createElement("div");
  bar.className = "dice-win-actions";
  bar.innerHTML = `
    <button class="btn btn-xxs" data-act="corner-size-btn" title="Розмір вікна">⤢</button>
    ${[
      ["tl", "↖", "У лівий верхній кут"],
      ["tr", "↗", "У правий верхній кут"],
      ["bl", "↙", "У лівий нижній кут"],
      ["br", "↘", "У правий нижній кут"],
    ]
      .map(
        ([c, icon, tip]) =>
          `<button class="btn btn-xxs ${c === corner ? "btn-gold" : ""}" data-corner="${c}" title="${tip}">${icon}</button>`
      )
      .join("")}
    <button class="btn btn-xxs btn-danger" data-act="close-corner-window" title="${esc(closeTitle)}">×</button>
  `;
  header.appendChild(bar);
  bar.querySelectorAll("[data-corner]").forEach((btn) =>
    btn.addEventListener("click", () => onCorner(btn.dataset.corner))
  );
  bar.querySelector('[data-act="close-corner-window"]').addEventListener("click", onClose);
  return { sizeBtn: bar.querySelector('[data-act="corner-size-btn"]'), corner };
}

function setupDiceWindowChrome() {
  return setupCornerWindowChrome({
    bodyClass: "dice-view",
    title: "🎲 Кубики",
    corner: loadCorner(DICE_CORNER_KEY, "br"),
    onCorner: (c) => openDiceWindow(c),
    onClose: () => OBR.popover.close(DICE_WINDOW_ID),
    closeTitle: "Закрити вікно кубиків",
  });
}

function setupHeroWindowChrome(slot) {
  return setupCornerWindowChrome({
    bodyClass: "hero-view",
    title: `🧙 Герой ${slot}`,
    corner: loadCorner(heroCornerKey(slot), HERO_WINDOW_DEFAULTS[slot] || "tl"),
    onCorner: (c) => {
      renderer?.commit();
      return openHeroWindow(slot, { corner: c, charId: uiState.selectedCharId || "" });
    },
    onClose: () => {
      renderer?.commit();
      return OBR.popover.close(heroWindowId(slot));
    },
    closeTitle: `Закрити вікно героя ${slot}`,
  });
}

function renderHeader(snap) {
  const isGM = snap.role === "GM";
  const roleEl = document.getElementById("role-badge");
  const bridgeBtn = document.getElementById("bridge-pill");
  const autoBtn = document.getElementById("auto-combat-pill");
  const npcTabBtn = document.querySelector('[data-tab="npcs"]');

  if (roleEl) {
    roleEl.textContent = isGM ? "ГМ" : "Гравець";
    roleEl.className = `badge ${isGM ? "badge-gold" : ""}`;
  }

  if (npcTabBtn) {
    npcTabBtn.style.display = isGM ? "" : "none";
    if (!isGM && uiState.activeTab === "npcs") {
      uiState.activeTab = "characters";
    }
  }

  if (autoBtn) {
    autoBtn.style.display = isGM ? "inline-flex" : "none";
    if (autoCombat.mode === "combat") {
      autoBtn.className = "auto-pill combat";
      autoBtn.textContent = "⚔ Авто: БІЙ";
    } else if (autoCombat.mode === "full") {
      autoBtn.className = "auto-pill on";
      autoBtn.textContent = "🤖 Авто: ВСЕ";
    } else {
      autoBtn.className = "auto-pill off";
      autoBtn.textContent = "🤖 Авто: ВИМК";
    }
  }

  if (bridgeBtn) {
    bridgeBtn.style.display = isGM ? "inline-flex" : "none";
    bridgeBtn.className = `bridge-pill ${bridgeStatus.connected ? "online" : "offline"}`;
    const label = bridgeStatus.connected
      ? "Онлайн"
      : bridgeStatus.replaced
        ? "в іншій вкладці"
        : bridgeStatus.tunnelLost
          ? "тунель змінився"
          : "Офлайн";
    bridgeBtn.innerHTML = `<span class="dot"></span> API: ${label}`;
    bridgeBtn.title = bridgeStatus.tunnelLost
      ? "Адреса тунелю змінилась. Скопіюйте нову адресу GM Bridge WSS з вікна start.bat (або з файлу dnd/bridge_url.txt) у налаштування."
      : "Налаштування API-мосту для AI";
  }

  const drawer = document.getElementById("settings-drawer");
  if (drawer) {
    drawer.style.display = isGM && uiState.showSettings ? "block" : "none";
    const usage = document.getElementById("room-usage");
    const details = document.getElementById("room-usage-details");
    if (usage) {
      if (snap.obrAvailable) {
        const bd = store.roomUsageBreakdown();
        usage.textContent = `Кімната: ${(bd.totalBytes / 1000).toFixed(1)} з 16 кБ`;
        if (details) {
          const rows = [];
          const fmt = (b) => `${(b / 1000).toFixed(1)} кБ`;
          const charsTotal = bd.characters.reduce((acc, x) => acc + x.bytes, 0);
          rows.push(`Герої (${bd.characters.length}): ${fmt(charsTotal)}`);
          if (bd.handoutsBytes) rows.push(`Хендаути: ${fmt(bd.handoutsBytes)}`);
          if (bd.combatBytes) rows.push(`Трекер бою: ${fmt(bd.combatBytes)}`);
          if (bd.rollsBytes) rows.push(`Історія кидків: ${fmt(bd.rollsBytes)}`);
          if (bd.otherOwnBytes) rows.push(`Службові ключі: ${fmt(bd.otherOwnBytes)}`);
          if (bd.foreignExtensionsBytes) rows.push(`Інші розширення: ${fmt(bd.foreignExtensionsBytes)}`);
          details.innerHTML = rows.map((r) => `<span>${esc(r)}</span>`).join("");
        }
      } else {
        usage.textContent = "";
        if (details) details.innerHTML = "";
      }
    }
  }

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === uiState.activeTab);
  });
}

/** Redraw at once after the user's own action. Data changes use renderer.request() instead. */
function render() {
  renderer?.renderNow();
}

function screenId() {
  const { activeTab, selectedCharId, selectedNpcId, toolsSubTab, editingHandoutId } = uiState;
  return JSON.stringify([activeTab, selectedCharId, selectedNpcId, toolsSubTab, editingHandoutId]);
}

function draw() {
  const snap = store.getSnapshot();
  renderHeader(snap);
  const main = document.getElementById("main-content");

  const callbacks = {
    rerender: () => {
      if (HERO_VIEW) saveHeroCharId(HERO_SLOT, uiState.selectedCharId || "");
      render();
    },
    switchTab: (tab) => {
      uiState.activeTab = tab;
      render();
    },
    openHandoutModal,
    openHeroWindow,
  };

  if (uiState.activeTab === "characters") {
    renderCharactersTab(main, snap, uiState, callbacks);
  } else if (uiState.activeTab === "npcs" && snap.role === "GM") {
    renderNpcsTab(main, snap, uiState, callbacks);
  } else if (uiState.activeTab === "combat") {
    renderCombatTab(main, snap, {
      uiState,
      rerender: render,
      onOpenSheet: (kind, id) => {
        if (kind === "pc") {
          uiState.activeTab = "characters";
          uiState.selectedCharId = id;
        } else if (snap.role === "GM") {
          uiState.activeTab = "npcs";
          uiState.selectedNpcId = id;
        }
        render();
      },
    });
  } else if (uiState.activeTab === "tools") {
    renderToolsTab(main, snap, uiState, callbacks);
  } else {
    renderDiceTab(main, snap);
  }
  requestAnimationFrame(() => fitAllTextareas(main));
}

function extRelUrl(rel) {
  const u = new URL(rel, window.location.href);
  return `${u.pathname}${u.search}`;
}

async function openHandoutModal(handout) {
  if (!handout) return;
  if (OBR.isAvailable && OBR.modal?.open) {
    try {
      // The window reads the text from here: hidden handouts are not in the room, shared ones may be on the way
      localStorage.setItem(HANDOUT_VIEW_KEY, JSON.stringify(handout));
    } catch {
      // the window will look for the handout in the room
    }
    try {
      await OBR.modal.open({
        id: `${NS}/handout-modal`,
        url: extRelUrl(`./handout.html?id=${encodeURIComponent(handout.id)}`),
        height: 540,
        width: 460,
      });
    } catch (err) {
      console.warn("Modal open error:", err);
    }
  } else {
    alert(`${handout.title}\n\n${handout.body || ""}`);
  }
}

function findSheetForToken(item, snap) {
  if (!item || !snap) return null;
  const chars = snap.characters || {};
  const npcs = snap.npcs || {};
  const isGm = snap.role === "GM";

  const metaId = item.metadata?.[`${NS}/sheetId`];
  if (metaId) {
    if (chars[metaId]) return { kind: "character", id: metaId };
    if (isGm && npcs[metaId]) return { kind: "npc", id: metaId };
  }

  for (const [id, ch] of Object.entries(chars)) {
    if (ch?.tokenId === item.id) return { kind: "character", id };
  }
  if (isGm) {
    for (const [id, npc] of Object.entries(npcs)) {
      if (npc?.tokenId === item.id) return { kind: "npc", id };
    }
  }

  const combatEntries = snap.combat?.entries || [];
  const combatMatch = combatEntries.find((e) => e?.tokenId === item.id && e?.refId);
  if (combatMatch) {
    if (chars[combatMatch.refId]) return { kind: "character", id: combatMatch.refId };
    if (isGm && npcs[combatMatch.refId]) return { kind: "npc", id: combatMatch.refId };
  }

  const normName = String(item.name || "").trim().toLowerCase();
  if (normName) {
    for (const [id, ch] of Object.entries(chars)) {
      if (String(ch?.name || "").trim().toLowerCase() === normName) {
        return { kind: "character", id };
      }
    }
    if (isGm) {
      for (const [id, npc] of Object.entries(npcs)) {
        if (String(npc?.name || "").trim().toLowerCase() === normName) {
          return { kind: "npc", id };
        }
      }
    }
  }

  return null;
}

async function openSheetForToken(item, { openPopover = true } = {}) {
  const match = findSheetForToken(item, store.getSnapshot());
  if (!match) return false;

  if (match.kind === "character") {
    uiState.activeTab = "characters";
    uiState.selectedCharId = match.id;
  } else if (match.kind === "npc") {
    uiState.activeTab = "npcs";
    uiState.selectedNpcId = match.id;
  }
  render();

  if (openPopover && OBR.action?.open) {
    try {
      await OBR.action.open();
    } catch {
      // ignore if already open
    }
  }
  return true;
}

async function setupContextMenu() {
  if (!OBR.isAvailable || !OBR.contextMenu?.create) return;
  try {
    await OBR.contextMenu.create({
      id: `${NS}/token-sheet`,
      icons: [
        {
          icon: extRelUrl("./icon.svg"),
          label: "Лист D&D 5e",
          filter: {
            every: [{ key: "type", value: "IMAGE" }],
            some: [
              { key: "layer", value: "CHARACTER" },
              { key: "layer", value: "PROP" },
            ],
          },
        },
      ],
      async onClick(context) {
        const first = context.items?.[0];
        if (!first) return;
        await openSheetForToken(first, { openPopover: true });
      },
    });
  } catch (err) {
    console.warn("Context menu registration skipped:", err);
  }
}

async function setupTokenDoubleClickTool() {
  if (!OBR.isAvailable || !OBR.tool?.createMode) return;
  try {
    await OBR.tool.createMode({
      id: `${NS}/double-click-sheet`,
      shortcut: "O",
      icons: [
        {
          icon: extRelUrl("./icon.svg"),
          label: "D&D 5e: подвійний клік -> лист",
          filter: {
            activeTools: ["rodeo.owlbear.tool/move"],
          },
        },
      ],
      async onToolDoubleClick(_context, event) {
        const target = event?.target;
        if (!target || target.type !== "IMAGE") return true;
        if (target.layer !== "CHARACTER" && target.layer !== "PROP") return true;
        const opened = await openSheetForToken(target, { openPopover: true });
        return !opened;
      },
    });
  } catch (err) {
    console.warn("Double-click tool mode registration skipped:", err);
  }
}

let lastAutoSelectedTokenId = null;
function setupTokenSelectionSync() {
  if (!OBR.isAvailable || !OBR.player?.onChange || !OBR.scene?.items?.getItems) return;
  OBR.player.onChange(async (player) => {
    const sel = Array.isArray(player?.selection) ? player.selection : [];
    const prevSel = uiState.selectedTokenIds || [];
    const selChanged = sel.length !== prevSel.length || sel.some((id, idx) => id !== prevSel[idx]);
    uiState.selectedTokenIds = [...sel];

    if (selChanged && uiState.activeTab === "combat") {
      renderer.request();
    }

    if (sel.length !== 1) {
      lastAutoSelectedTokenId = null;
      return;
    }
    const tokenId = sel[0];
    if (!tokenId || tokenId === lastAutoSelectedTokenId) return;
    lastAutoSelectedTokenId = tokenId;

    if (uiState.activeTab !== "characters" && uiState.activeTab !== "npcs") return;

    try {
      const items = await OBR.scene.items.getItems([tokenId]);
      const item = items?.[0];
      if (!item || item.type !== "IMAGE") return;
      if (item.layer !== "CHARACTER" && item.layer !== "PROP") return;
      await openSheetForToken(item, { openPopover: false });
    } catch {
      // ignore if scene is not ready
    }
  });
}

async function boot() {
  window.addEventListener("unhandledrejection", (e) => {
    e.preventDefault();
    showError(e.reason);
  });
  renderer = new SafeRenderer(document.getElementById("main-content"), draw, screenId);
  const mainEl = document.getElementById("main-content");
  mainEl.addEventListener("input", (e) => {
    if (e.target.matches?.("textarea[data-autogrow]")) fitTextarea(e.target);
  });
  // A section opened by a click: its texts get their height now that they are visible
  mainEl.addEventListener("toggle", (e) => fitAllTextareas(e.target), true);
  if (DICE_VIEW) return bootDiceWindow();
  if (HERO_VIEW) return bootHeroWindow();

  document.querySelectorAll(".tab-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      uiState.activeTab = btn.dataset.tab;
      render();
    });
  });

  document.getElementById("settings-close-btn")?.addEventListener("click", () => {
    uiState.showSettings = false;
    renderHeader(store.getSnapshot());
  });

  document.getElementById("bridge-pill")?.addEventListener("click", () => {
    uiState.showSettings = !uiState.showSettings;
    const urlInput = document.getElementById("bridge-url-input");
    if (urlInput) urlInput.value = bridge.url;
    if (uiState.showSettings) loadAiConfigIntoDrawer();
    renderHeader(store.getSnapshot());
  });

  const AI_DEFAULT_MODELS = {
    gemini_live: "gemini-4-live",
    gemini_rest: "gemini-3.5-flash-lite",
    openai_compat: "llama-3.3-70b-versatile",
  };

  function syncAiDrawerFields() {
    const prov = document.getElementById("ai-provider-select")?.value || "gemini_live";
    const baseInp = document.getElementById("ai-baseurl-input");
    const modelInp = document.getElementById("ai-model-input");
    if (baseInp) baseInp.style.display = prov === "openai_compat" ? "block" : "none";
    if (modelInp) modelInp.placeholder = AI_DEFAULT_MODELS[prov] || "gemini-4-live";
  }

  async function loadAiConfigIntoDrawer() {
    if (!store.isGM) return;
    const hint = document.getElementById("ai-status-hint");
    try {
      const resp = await bridge.fetch("/api/ai/config");
      const res = await resp.json();
      if (!resp.ok || !res.ok) throw new Error(res.error || `HTTP ${resp.status}`);
      const c = res.data || {};
      const provSel = document.getElementById("ai-provider-select");
      const modelInp = document.getElementById("ai-model-input");
      const baseInp = document.getElementById("ai-baseurl-input");
      const keyInp = document.getElementById("ai-key-input");
      const advSel = document.getElementById("ai-adv-select");

      if (provSel) provSel.value = c.provider || "gemini_live";
      if (modelInp) modelInp.value = c.model || "";
      if (baseInp) baseInp.value = c.baseUrl || "";
      if (keyInp) {
        keyInp.value = "";
        keyInp.placeholder = c.hasKey ? `Збережено: ${c.keyPreview}` : "API ключ (зберігається лише на ПК)";
      }
      if (advSel) {
        const advs = c.adventures || [];
        advSel.innerHTML = `<option value="">Без пригоди</option>${advs
          .map((a) => `<option value="${esc(a)}">${esc(a)}</option>`)
          .join("")}`;
        advSel.value = c.adventureContext || "";
      }
      const ecoCb = document.getElementById("ai-eco-cb");
      if (ecoCb) ecoCb.checked = c.ecoMode !== false;
      syncAiDrawerFields();
      if (hint) {
        hint.textContent = c.hasKey
          ? `Активно: ${c.model} (${c.keyPreview})`
          : "Вставте API-ключ і натисніть «Зберегти ШІ».";
      }
    } catch {
      if (hint) hint.textContent = "Сервер ШІ офлайн (запустіть start.bat).";
    }
  }

  document.getElementById("ai-provider-select")?.addEventListener("change", (e) => {
    const prov = e.target.value;
    const modelInp = document.getElementById("ai-model-input");
    if (modelInp && Object.values(AI_DEFAULT_MODELS).includes(modelInp.value.trim())) {
      modelInp.value = AI_DEFAULT_MODELS[prov] || "";
    }
    syncAiDrawerFields();
  });

  function readAiDrawerPayload() {
    return {
      provider: document.getElementById("ai-provider-select")?.value || "gemini_live",
      model: document.getElementById("ai-model-input")?.value.trim() || "",
      baseUrl: document.getElementById("ai-baseurl-input")?.value.trim() || "",
      apiKey: document.getElementById("ai-key-input")?.value.trim() || "",
      adventureContext: document.getElementById("ai-adv-select")?.value || "",
      ecoMode: Boolean(document.getElementById("ai-eco-cb")?.checked ?? true),
    };
  }

  document.getElementById("ai-save-btn")?.addEventListener("click", async () => {
    const hint = document.getElementById("ai-status-hint");
    try {
      const resp = await bridge.fetch("/api/ai/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(readAiDrawerPayload()),
      });
      const res = await resp.json();
      if (!resp.ok || !res.ok) throw new Error(res.error || `HTTP ${resp.status}`);
      await loadAiConfigIntoDrawer();
      if (hint) hint.textContent = `Збережено: ${res.data.model} (${res.data.keyPreview || "без ключа"})`;
    } catch (err) {
      if (hint) hint.textContent = `Помилка: ${err?.message || err}`;
    }
  });

  document.getElementById("ai-test-btn")?.addEventListener("click", async () => {
    const hint = document.getElementById("ai-status-hint");
    const btn = document.getElementById("ai-test-btn");
    if (hint) hint.textContent = "Перевіряю з'єднання з ШІ...";
    if (btn) btn.disabled = true;
    try {
      const resp = await bridge.fetch("/api/ai/test", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(readAiDrawerPayload()),
      });
      const res = await resp.json();
      if (!resp.ok || !res.ok) throw new Error(res.error || `HTTP ${resp.status}`);
      if (hint) hint.textContent = `✅ ${res.model} (${res.latencyMs} мс): «${res.reply}»`;
    } catch (err) {
      if (hint) hint.textContent = `❌ ${err?.message || err}`;
    } finally {
      if (btn) btn.disabled = false;
    }
  });

  document.getElementById("bridge-save-btn")?.addEventListener("click", () => {
    const val = document.getElementById("bridge-url-input")?.value;
    bridge.setUrl(val);
    uiState.showSettings = false;
    renderHeader(store.getSnapshot());
  });

  document.getElementById("bridge-reconnect-btn")?.addEventListener("click", () => {
    bridge.reconnect();
  });

  document.getElementById("backup-export-btn")?.addEventListener("click", () => {
    const data = store.exportBackup();
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `dnd-5e-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  });

  const backupInput = document.getElementById("backup-file-input");
  document.getElementById("backup-import-btn")?.addEventListener("click", () => {
    if (backupInput) {
      backupInput.value = "";
      backupInput.click();
    }
  });

  backupInput?.addEventListener("change", async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const { charCount, npcCount } = await store.importBackup(parsed);
      const msg = `Імпортовано: персонажів ${charCount}, NPC ${npcCount}.`;
      if (OBR.isAvailable) {
        await OBR.notification.show(msg, "SUCCESS");
      } else {
        alert(msg);
      }
      render();
    } catch (err) {
      const errMsg = `Помилка імпорту: ${err?.message || err}`;
      if (OBR.isAvailable) {
        await OBR.notification.show(errMsg, "ERROR");
      } else {
        alert(errMsg);
      }
    }
  });

  document.getElementById("restore-local-state-btn")?.addEventListener("click", async () => {
    if (!confirm("Відновити персонажів, NPC та бій із файлу state.json на ПК?")) return;
    try {
      const resp = await bridge.fetch("/api/state-file/restore", { method: "POST" });
      const res = await resp.json();
      if (!resp.ok || !res.ok) {
        throw new Error(res.error || `HTTP ${resp.status}`);
      }
      const { charCount = 0, npcCount = 0 } = res.data || {};
      const msg = `Відновлено зі state.json: персонажів ${charCount}, NPC ${npcCount}.`;
      if (OBR.isAvailable) {
        await OBR.notification.show(msg, "SUCCESS");
      } else {
        alert(msg);
      }
      render();
    } catch (err) {
      const errMsg = `Помилка відновлення: ${err?.message || err}`;
      if (OBR.isAvailable) {
        await OBR.notification.show(errMsg, "ERROR");
      } else {
        alert(errMsg);
      }
    }
  });

  document.getElementById("reset-room-btn")?.addEventListener("click", async () => {
    if (!confirm("Очистити всіх героїв, NPC, бій, хендаути, нотатки ГМ та історію кидків у цій кімнаті?")) return;
    try {
      await store.resetRoom();
      uiState.selectedCharId = null;
      uiState.selectedNpcId = null;
      uiState.editingHandoutId = null;
      const msg = "Кімнату очищено.";
      if (OBR.isAvailable) {
        await OBR.notification.show(msg, "SUCCESS");
      } else {
        alert(msg);
      }
      render();
    } catch (err) {
      const errMsg = `Помилка очищення: ${err?.message || err}`;
      if (OBR.isAvailable) {
        await OBR.notification.show(errMsg, "ERROR");
      } else {
        alert(errMsg);
      }
    }
  });

  store.subscribe(() => {
    if (store.isGM) bridge.start();
    else bridge.stop();
    renderer.request();
  });
  store.onHpChange((change) => syncBarsAfterHpChange(change));
  store.onRollBroadcast((roll) => showRollToast(roll));
  store.onHandoutBroadcast((handout) => openHandoutModal(handout));
  bridge.onStatus((st) => {
    bridgeStatus = st;
    renderHeader(store.getSnapshot());
  });

  const barsCb = document.getElementById("toggle-token-bars-cb");
  if (barsCb) {
    barsCb.checked = isTokenBarsEnabled();
    barsCb.addEventListener("change", (e) => {
      setTokenBarsEnabled(e.target.checked);
    });
  }

  const hideNpcBarsCb = document.getElementById("toggle-hide-npc-bars-cb");
  if (hideNpcBarsCb) {
    hideNpcBarsCb.checked = isHideNpcBarsEnabled();
    hideNpcBarsCb.addEventListener("change", (e) => {
      setHideNpcBarsEnabled(e.target.checked);
    });
  }

  await store.init();
  setupWindowResize().catch((err) => console.warn("Window resize skipped:", err));
  if (OBR.isAvailable) {
    const repair = () => store.isGM && repairBrokenTokenImages(store.publicAssetBase);
    repair();
    OBR.scene.onReadyChange((ready) => ready && repair());
  }
  await setupContextMenu();
  await setupTokenDoubleClickTool();
  setupTokenSelectionSync();

  autoCombat.init(uiState, render);
  document.getElementById("auto-combat-pill")?.addEventListener("click", () => autoCombat.cycleMode());
  autoCombat.onChange(() => {
    renderHeader(store.getSnapshot());
    if (uiState.activeTab === "combat") renderer.request();
  });

  render();
}

/** The separate dice window: the same rolls and history, without the bridge, menus or auto-combat. */
async function bootDiceWindow() {
  document.title = "Кубики — D&D 5e";
  const chrome = setupDiceWindowChrome();
  store.passive = true;
  store.subscribe(() => renderer.request());
  store.onRollBroadcast((roll) => showRollToast(roll));
  await store.init();
  setupWindowResize({
    popoverId: DICE_WINDOW_ID,
    config: DICE_SIZE_CONFIG,
    corner: chrome?.corner,
    button: chrome?.sizeBtn,
  }).catch((err) => console.warn("Dice window resize skipped:", err));
  render();
}

/** One of the two separate hero sheet windows: full sheet editing and rolls, without the bridge, menus or auto-combat. */
async function bootHeroWindow() {
  document.title = `Герой ${HERO_SLOT} — D&D 5e`;
  const chrome = setupHeroWindowChrome(HERO_SLOT);
  const initialCharId = INITIAL_HERO_CHAR_ID || loadHeroCharId(HERO_SLOT);
  if (INITIAL_HERO_CHAR_ID) saveHeroCharId(HERO_SLOT, INITIAL_HERO_CHAR_ID);
  uiState.activeTab = "characters";
  uiState.selectedCharId = initialCharId || null;

  store.passive = true;
  store.subscribe(() => renderer.request());
  store.onHpChange((change) => syncBarsAfterHpChange(change));
  store.onRollBroadcast((roll) => showRollToast(roll));
  await store.init();
  setupWindowResize({
    popoverId: heroWindowId(HERO_SLOT),
    config: heroSizeConfig(HERO_SLOT),
    corner: chrome?.corner,
    button: chrome?.sizeBtn,
  }).catch((err) => console.warn("Hero window resize skipped:", err));
  render();
}

boot();
