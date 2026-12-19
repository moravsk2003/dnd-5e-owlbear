import OBR from "./obr-sdk.js";
import { rollFormula } from "./dice.js";
import {
  ICON_HEART,
  ICON_SHIELD,
  ICON_EYE,
  ICON_EYE_OFF,
  ICON_TRASH,
  ICON_SHEET,
} from "./icons.js";
import { findFreeSheetToken, syncEntryBar, syncAllCombatTokenBars } from "./token-bars.js";
import { store, NS, abilityMod, fmtMod, CONDITIONS } from "./store.js";
import { bridge } from "./bridge.js";
import { autoCombat, applyAiDamage, getAiHits } from "./auto-combat.js";
import { hpClass } from "./sheets.js";

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function initiativeFormula(sheet) {
  return `1d20${fmtMod(abilityMod(sheet?.abilities?.dex ?? 10) + (Number(sheet?.initiativeBonus) || 0))}`;
}

/** "Гоблін", "Гоблін 2", "Гоблін 3"... */
function uniqueNpcName(name, entries) {
  const taken = new Set(entries.map((e) => e.name));
  if (!taken.has(name)) return name;
  let n = 2;
  while (taken.has(`${name} ${n}`)) n += 1;
  return `${name} ${n}`;
}

/** Adds a monster and shows its HP on its own token. */
async function addNpcToCombat(entry) {
  const { entries } = await store.addToCombat([entry]);
  if (entry.tokenId) await syncEntryBar(entries.find((e) => e.tokenId === entry.tokenId));
}

export async function addSheetToCombat(kind, sheet, options = {}) {
  const { combat } = store.getSnapshot();
  const name = kind === "npc" ? uniqueNpcName(sheet.name || "Учасник", combat.entries) : sheet.name;

  let { initiative } = options;
  if (initiative === undefined) {
    const roll = rollFormula(initiativeFormula(sheet), {
      label: `Ініціатива: ${name}`,
      roller: name,
      secret: kind === "npc" && Boolean(options.hidden),
    });
    initiative = roll.total;
    await store.recordRoll(roll);
  }

  if (!store.isGM) {
    await store.requestCombatJoin(sheet.id, initiative);
    return;
  }

  const tokenId = await findFreeSheetToken(sheet, combat.entries);
  if (kind === "pc") {
    await store.putCharacterInCombat(sheet.id, initiative, tokenId);
    return;
  }

  // The first one continues with the HP of the sheet, its copies start healthy
  const isCopy = combat.entries.some((e) => e.refId === sheet.id);
  const maxHp = Number(sheet.maxHp ?? sheet.hp ?? 10);
  const hp = isCopy || Number(sheet.hp) <= 0 ? maxHp : Number(sheet.hp ?? maxHp);
  await addNpcToCombat({
    kind,
    refId: sheet.id,
    name,
    initiative,
    hp,
    maxHp,
    ac: sheet.ac,
    faction: sheet.faction || "monsters",
    hidden: options.hidden,
    tokenId,
  });
}

function renderAutoCombatCard(snap, uiState) {
  const f = snap.factions || {};
  const groups = f.groups || [];
  const cfgOpen = Boolean(uiState.openSections?.autoCombatCfg);
  const nonNeutral = groups.filter((g) => g.id !== "neutral");
  const pairs = [];
  for (let i = 0; i < nonNeutral.length; i += 1) {
    for (let j = i + 1; j < nonNeutral.length; j += 1) {
      pairs.push([nonNeutral[i], nonNeutral[j], store.areFactionsHostile(nonNeutral[i].id, nonNeutral[j].id)]);
    }
  }

  return `
    <div class="card compact-card auto-combat-card">
      <div class="auto-combat-top">
        <div class="auto-mode-group">
          <button class="btn btn-xs ${autoCombat.mode === "off" ? "btn-primary" : ""}" data-auto-mode="off" title="Вимкнути авто-ходи й авто-аґро">⚪ Вимк</button>
          <button class="btn btn-xs ${autoCombat.mode === "combat" ? "btn-gold" : ""}" data-auto-mode="combat" title="Авто-ходи ШІ лише для тих, хто вже в бою — без авто-аґро з карти">⚔ Тільки в бою</button>
          <button class="btn btn-xs ${autoCombat.mode === "full" ? "btn-success" : ""}" data-auto-mode="full" title="Авто-аґро при зближенні + авто-ходи ШІ">🟢 Авто-бій + Аґро</button>
        </div>
        <span class="muted auto-status-text">${esc(autoCombat.statusText)}</span>
      </div>
      <details class="accordion-inline" data-section="autoCombatCfg" ${cfgOpen ? "open" : ""}>
        <summary>⚙ Групи, ворожнеча та правила авто-бою</summary>
        <div class="auto-cfg-body">
          <div class="form-row wrap" style="gap:8px;">
            <label class="toggle-inline"><input type="checkbox" data-fac-opt="autoAggro" ${f.autoAggro ? "checked" : ""} /><span>Авто-аґро при зближенні</span></label>
            <label class="toggle-inline"><span>Радіус (кл.):</span><input class="input input-xxs center" type="number" min="1" max="30" data-fac-radius="1" value="${f.aggroRadius || 6}" /></label>
          </div>
          <div class="form-row wrap" style="gap:8px; margin-top:4px;">
            <label class="toggle-inline"><input type="checkbox" data-fac-opt="autoTurns" ${f.autoTurns ? "checked" : ""} /><span>Авто-ходи ШІ NPC</span></label>
            <label class="toggle-inline"><input type="checkbox" data-fac-opt="autoDamage" ${f.autoDamage ? "checked" : ""} /><span>Авто-шкода</span></label>
          </div>
          <div class="settings-divider"></div>
          <div class="muted" style="font-size:11px; margin-bottom:4px;">Групи (фракції):</div>
          <div class="faction-list">
            ${groups
              .map((g) => {
                const locked = ["party", "monsters", "neutral"].includes(g.id);
                return `
                  <span class="faction-chip" style="border-color:${esc(g.color)}">
                    <span class="faction-dot" style="background:${esc(g.color)}"></span>
                    <span>${esc(g.name)}</span>
                    ${!locked ? `<button class="cond-x" data-del-fac="${esc(g.id)}" title="Видалити групу">×</button>` : ""}
                  </span>
                `;
              })
              .join("")}
          </div>
          <div class="form-row" style="margin-top:6px;">
            <input id="new-fac-name" class="input input-sm" data-keep="1" placeholder="Нова група (напр. Варта)..." style="flex:1" />
            <input id="new-fac-color" type="color" value="#a855f7" style="width:32px; height:26px; border:none; background:none; cursor:pointer;" />
            <button class="btn btn-xs" data-act="add-faction">+ Група</button>
          </div>
          ${
            pairs.length > 0
              ? `<div class="muted" style="font-size:11px; margin:6px 0 4px;">Хто з ким воює (клік перемикає):</div>
                 <div class="hostility-grid">
                   ${pairs
                     .map(
                       ([a, b, hostile]) => `
                     <button class="hostility-chip ${hostile ? "is-hostile" : ""}" data-hostile-a="${esc(a.id)}" data-hostile-b="${esc(b.id)}">
                       <span class="faction-dot" style="background:${esc(a.color)}"></span>
                       <span>${esc(a.name)}</span>
                       <span>${hostile ? "⚔" : "🤝"}</span>
                       <span class="faction-dot" style="background:${esc(b.color)}"></span>
                       <span>${esc(b.name)}</span>
                     </button>
                   `
                     )
                     .join("")}
                 </div>`
              : ""
          }
        </div>
      </details>
    </div>
  `;
}

function renderAiAttackLine(actionName, targetName, targetAc, hitData) {
  const atk = hitData.attackRoll;
  if (!atk) return "";
  const isAutoCrit = Boolean(hitData.autoCrit);
  const isCrit = Boolean(hitData.isCrit || isAutoCrit || atk.isCrit);
  const modeBadge =
    hitData.rollMode === "adv"
      ? `<span class="badge">Перевага</span>`
      : hitData.rollMode === "dis"
        ? `<span class="badge">Перешкода</span>`
        : "";
  const verdict = isAutoCrit
    ? `<span class="badge badge-green">АВТО-КРИТ!</span>`
    : isCrit
      ? `<span class="badge badge-green">КРИТ!</span>`
      : atk.isFumble
        ? `<span class="badge badge-danger">Провал 1</span>`
        : hitData.hit === true
          ? `<span class="badge badge-green">Влучив</span>`
          : hitData.hit === false
            ? `<span class="badge badge-danger">Промах</span>`
            : "";
  const effDmg =
    hitData.effectiveDamage !== undefined
      ? Math.max(0, Number(hitData.effectiveDamage) || 0)
      : hitData.damageRoll
        ? Math.max(0, Number(hitData.damageRoll.total) || 0)
        : null;
  const defTag = hitData.defenseTag ? ` <span class="tag">${esc(hitData.defenseTag)}</span>` : "";
  const dmgPart = effDmg !== null && hitData.hit ? ` • шкода <b>${effDmg}</b>${defTag}` : "";
  return `<div class="ai-roll-line"><strong>${esc(actionName || "Атака")}</strong> → ${esc(targetName || "Ціль")}${targetAc ? ` (КБ ${targetAc})` : ""}: кидок <b>${atk.total}</b> ${modeBadge} ${verdict}${dmgPart}</div>`;
}

function renderLastAiTurnCard(ai) {
  if (!ai) return "";
  const moveStr = ai.moved
    ? `<span>Пересунувся: (${ai.moved.from[0]}, ${ai.moved.from[1]}) → (${ai.moved.to[0]}, ${ai.moved.to[1]})</span>`
    : "";
  let rollLines = "";
  if (Array.isArray(ai.attacks) && ai.attacks.length > 0) {
    rollLines = ai.attacks
      .map((a, idx) =>
        renderAiAttackLine(
          ai.attacks.length > 1 ? `${ai.actionName || "Атака"} #${idx + 1}` : ai.actionName,
          ai.targetName,
          ai.targetAc,
          a
        )
      )
      .join("");
  } else if (ai.attackRoll) {
    rollLines = renderAiAttackLine(ai.actionName, ai.targetName, ai.targetAc, ai);
  }
  const hits = getAiHits(ai);
  const totalDmg = hits.reduce((sum, h) => sum + h.damage, 0);
  const canApply = Boolean(hits.length > 0 && totalDmg > 0 && !ai.applied && (ai.targetEntryId || ai.targetCharId));
  const applyBtn = canApply
    ? `<button class="btn btn-xs btn-danger" data-act="ai-apply-dmg">Застосувати −${totalDmg} ХП до ${esc(ai.targetName)}</button>`
    : ai.applied
      ? `<span class="tag">Шкоду застосовано</span>`
      : "";

  return `
    <div class="card ai-result-card">
      <div class="ai-result-head">
        <strong>🤖 Хід: ${esc(ai.npcName)}</strong>
        <button class="btn btn-xxs" data-act="ai-dismiss" title="Закрити">×</button>
      </div>
      ${ai.speech ? `<div class="ai-speech">«${esc(ai.speech)}»</div>` : ""}
      ${ai.tactic ? `<div class="muted" style="font-size:11px">${esc(ai.tactic)}</div>` : ""}
      ${moveStr ? `<div class="muted" style="font-size:11px">${moveStr}</div>` : ""}
      ${rollLines}
      ${applyBtn ? `<div class="btn-row" style="margin-top:6px">${applyBtn}</div>` : ""}
    </div>
  `;
}

export function renderCombatTab(container, snap, { onOpenSheet, uiState = {}, rerender = () => {} }) {
  const { combat } = snap;
  // A fight started by another GM can only be watched or cleared
  const isGM = snap.role === "GM" && !combat.foreign;

  const pcs = Object.values(snap.characters || {});
  const npcs = Object.values(snap.npcs || {});

  container.innerHTML = `
    <div class="section-bar">
      <div class="combat-round">
        <span class="badge badge-gold">Раунд ${combat.round || 1}</span>
        ${combat.active ? `<span class="badge badge-green">Йде бій</span>` : `<span class="badge">Пауза</span>`}
      </div>
      ${
        isGM
          ? `<div class="btn-row">
              <button class="btn btn-sm" data-act="sync-bars" title="Оновити смужки ХП на токенах">${ICON_HEART}</button>
              <button class="btn btn-sm" data-act="prev" title="Попередній хід">◀</button>
              <button class="btn btn-sm btn-primary" data-act="next">${combat.active ? "Далі ▶" : "Старт ▶"}</button>
              <button class="btn btn-sm btn-danger" data-act="clear" title="Очистити бій">${ICON_TRASH}</button>
            </div>`
          : combat.foreign
            ? `<div class="btn-row">
                <span class="muted">Бій веде інший ГМ</span>
                <button class="btn btn-sm btn-danger" data-act="clear" title="Очистити бій і почати свій">${ICON_TRASH}</button>
              </div>`
            : ""
      }
    </div>

    ${isGM ? renderAutoCombatCard(snap, uiState) : ""}

    ${
      isGM
        ? `<div class="card compact-card">
            <div class="cmb-add-grid">
              <label class="field"><span>Учасник</span><input id="cmb-name" class="input" data-keep="1" placeholder="Ім'я..." /></label>
              <label class="field"><span>Ініц.</span><input id="cmb-init" class="input center" data-keep="1" type="number" placeholder="d20" title="Залиште порожнім для авто-d20" /></label>
              <label class="field"><span>ХП</span><input id="cmb-hp" class="input center" data-keep="1" type="number" value="10" /></label>
              <label class="field"><span>КБ</span><input id="cmb-ac" class="input center" data-keep="1" type="number" value="12" /></label>
              <button class="btn btn-sm btn-primary cmb-add-btn" data-act="add-manual" title="Додати в бій">+</button>
            </div>
            <div class="btn-row wrap" style="margin-top:6px;">
              ${
                pcs.length
                  ? `<select id="cmb-pc-select" class="select select-sm">
                      <option value="">+ Персонажа...</option>
                      ${pcs.map((c) => `<option value="${esc(c.id)}">${esc(c.name)}</option>`).join("")}
                    </select>`
                  : ""
              }
              ${
                npcs.length
                  ? `<select id="cmb-npc-select" class="select select-sm">
                      <option value="">+ NPC / Монстра...</option>
                      ${npcs.map((n) => `<option value="${esc(n.id)}">${esc(n.name)}</option>`).join("")}
                    </select>`
                  : ""
              }
              ${
                snap.obrAvailable
                  ? `<button class="btn btn-sm" data-act="add-selected-tokens" title="Додати вибрані токени з карти">+ З токена</button>`
                  : ""
              }
            </div>
          </div>`
        : ""
    }

    ${isGM ? renderLastAiTurnCard(uiState.lastAiTurn) : ""}

    <div class="combat-list">
      ${
        combat.entries.length === 0
          ? `<div class="empty-state">Трекер бою порожній. ${
              isGM ? "Додайте персонажів або NPC вище, щоб почати бій." : "Очікуємо початку бою від ГМ."
            }</div>`
          : combat.entries
              .map((entry) => {
                const isActive = combat.active && combat.activeId === entry.id;
                const hpPct = entry.maxHp > 0 ? Math.max(0, Math.min(100, (entry.hp / entry.maxHp) * 100)) : 0;
                const showExactHp = isGM || entry.kind === "pc";
                const hpStatus =
                  hpPct <= 0 ? "Повалений" : hpPct <= 35 ? "Критично поранений" : hpPct <= 70 ? "Поранений" : "Здоровий";
                const isDead = (Number(entry.hp) || 0) <= 0;
                const fac = store.getFaction(entry.faction);
                const groups = snap.factions?.groups || [];
                const isTokenSelected = Boolean(entry.tokenId && (uiState.selectedTokenIds || []).includes(entry.tokenId));

                return `
                  <div class="combat-entry ${isActive ? "is-active" : ""} ${isTokenSelected ? "is-token-selected" : ""} ${entry.hidden ? "is-hidden" : ""} ${isDead ? "is-dead" : ""}" data-entry-id="${esc(entry.id)}">
                    <div class="combat-entry-top">
                      ${
                        isGM
                          ? `<input class="init-input" type="number" data-field="initiative" value="${entry.initiative}" title="Ініціатива" />`
                          : `<div class="init-pill">${entry.initiative}</div>`
                      }
                      <div class="combat-entry-main">
                        <div class="combat-entry-name">
                          ${isDead ? `<span class="dead-cross" title="0 ХП (помер / повалений)">✕</span>` : ""}
                          <span class="cmb-title-text" title="${esc(entry.name)}">${esc(entry.name)}</span>
                        </div>
                        <div class="combat-entry-meta">
                          ${
                            isGM
                              ? `<select class="faction-select" data-field="faction" title="Група (фракція)" style="border-color:${esc(fac.color)}">
                                  ${groups
                                    .map(
                                      (g) =>
                                        `<option value="${esc(g.id)}" ${fac.id === g.id ? "selected" : ""}>${esc(g.name)}</option>`
                                    )
                                    .join("")}
                                </select>`
                              : ""
                          }
                          ${entry.hidden ? `<span class="tag tag-muted">Приховано</span>` : ""}
                          ${entry.refId && (isGM || entry.kind === "pc") ? `<button class="sheet-pill-btn" data-act="open-ref" data-kind="${esc(entry.kind)}" data-ref="${esc(entry.refId)}" title="Відкрити лист">${ICON_SHEET} Лист</button>` : ""}
                          ${
                            isGM && snap.obrAvailable
                              ? entry.tokenId
                                ? `<button class="sheet-pill-btn" data-act="focus-token" title="Виділити й показати токен на карті">🎯</button>
                                   <button class="sheet-pill-btn" data-act="bind-token" title="Переприв’язати до вибраного токена на карті">🔗</button>`
                                : `<button class="sheet-pill-btn warn-pill" data-act="bind-token" title="Виділіть токен на карті та натисніть, щоб прив’язати">🔗 Без токена</button>`
                              : ""
                          }
                        </div>
                        <div class="hp-bar-wrap">
                          <div class="hp-bar-fill ${hpPct <= 25 ? "hp-low" : hpPct <= 60 ? "hp-mid" : ""}" style="width:${hpPct}%"></div>
                        </div>
                      </div>
                      <div class="combat-entry-stats">
                        ${
                          showExactHp
                            ? `<span class="stat-pill hp-pill ${hpClass(entry.hp, entry.maxHp)}">${ICON_HEART} ${entry.hp}/${entry.maxHp}</span>`
                            : `<span class="stat-pill">${hpStatus}</span>`
                        }
                        ${showExactHp ? `<span class="stat-pill ac-pill">${ICON_SHIELD} ${entry.ac}</span>` : ""}
                      </div>
                    </div>

                    ${
                      (entry.conditions || []).length > 0
                        ? `<div class="cond-row">
                            ${entry.conditions
                              .map(
                                (c) =>
                                  `<span class="cond-pill">${esc(c)}${
                                    isGM ? `<button class="cond-x" data-act="rm-cond" data-cond="${esc(c)}">×</button>` : ""
                                  }</span>`
                              )
                              .join("")}
                          </div>`
                        : ""
                    }

                    ${
                      isGM
                        ? `<div class="combat-entry-actions">
                            <div class="hp-quick">
                              <button class="btn btn-xs btn-danger" data-act="hp-delta" data-delta="-5">-5</button>
                              <button class="btn btn-xs btn-danger" data-act="hp-delta" data-delta="-1">-1</button>
                              <input class="input input-xxs center" type="number" data-keep="1" data-role="hp-custom" placeholder="±ХП" title="Введіть число (напр. -7 або 5) і натисніть Enter" />
                              <button class="btn btn-xs btn-success" data-act="hp-delta" data-delta="1">+1</button>
                              <button class="btn btn-xs btn-success" data-act="hp-delta" data-delta="5">+5</button>
                            </div>
                            <select class="select select-xs" data-act="add-cond">
                              <option value="">+ Стан</option>
                              ${CONDITIONS.map((c) => `<option value="${esc(c)}">${esc(c)}</option>`).join("")}
                            </select>
                            ${
                              entry.kind === "npc"
                                ? `<button class="btn btn-xs ${isActive ? "btn-gold" : ""}" data-act="ai-turn" ${
                                    uiState.aiBusyEntryId === entry.id ? "disabled" : ""
                                  } title="Зробити тактичний хід NPC через ШІ">${
                                    uiState.aiBusyEntryId === entry.id ? "🤖..." : "🤖 ШІ"
                                  }</button>`
                                : ""
                            }
                            <button class="btn btn-xs" data-act="toggle-hide" title="${entry.hidden ? "Показати гравцям" : "Приховати від гравців"}">${entry.hidden ? ICON_EYE_OFF : ICON_EYE}</button>
                            <button class="btn btn-xs btn-danger" data-act="remove-entry" title="Видалити з бою">${ICON_TRASH}</button>
                          </div>`
                        : ""
                    }
                  </div>
                `;
              })
              .join("")
      }
    </div>
  `;

  const on = (selector, event, handler) => container.querySelector(selector)?.addEventListener(event, handler);

  on('[data-act="sync-bars"]', "click", async () => {
    await syncAllCombatTokenBars(combat.entries);
    if (OBR.isAvailable) {
      await OBR.notification.show("Смужки ХП на токенах оновлено!", "SUCCESS");
    }
  });

  on('[data-act="ai-dismiss"]', "click", () => {
    uiState.lastAiTurn = null;
    rerender();
  });

  on('[data-act="ai-apply-dmg"]', "click", async () => {
    const ai = uiState.lastAiTurn;
    if (!ai || ai.applied) return;
    await applyAiDamage(ai);
    rerender();
  });

  container.querySelectorAll("[data-auto-mode]").forEach((btn) => {
    btn.addEventListener("click", () => autoCombat.setMode(btn.dataset.autoMode));
  });

  on('[data-section="autoCombatCfg"]', "toggle", (e) => {
    if (uiState.openSections) uiState.openSections.autoCombatCfg = e.currentTarget.open;
  });

  container.querySelectorAll("[data-fac-opt]").forEach((cb) => {
    cb.addEventListener("change", () => store.updateFactions({ [cb.dataset.facOpt]: cb.checked }));
  });

  on('[data-fac-radius]', "change", (e) => {
    store.updateFactions({ aggroRadius: parseInt(e.target.value, 10) || 6 });
  });

  on('[data-act="add-faction"]', "click", async () => {
    const nameInp = container.querySelector("#new-fac-name");
    const colorInp = container.querySelector("#new-fac-color");
    const name = nameInp?.value.trim();
    if (!name) return;
    if (nameInp) nameInp.value = "";
    await store.addFactionGroup(name, colorInp?.value || "#a855f7");
  });

  container.querySelectorAll("[data-del-fac]").forEach((btn) => {
    btn.addEventListener("click", () => store.deleteFactionGroup(btn.dataset.delFac));
  });

  container.querySelectorAll("[data-hostile-a]").forEach((btn) => {
    btn.addEventListener("click", () =>
      store.toggleFactionHostility(btn.dataset.hostileA, btn.dataset.hostileB)
    );
  });

  on('[data-act="next"]', "click", () => store.stepTurn(1));
  on('[data-act="prev"]', "click", () => store.stepTurn(-1));
  on('[data-act="clear"]', "click", () => {
    autoCombat.noteCombatCleared();
    return store.clearCombat();
  });

  on('[data-act="add-manual"]', "click", () => {
    const fields = Object.fromEntries(
      ["name", "init", "hp", "ac"].map((key) => [key, container.querySelector(`#cmb-${key}`)])
    );
    const hp = Math.max(1, parseInt(fields.hp.value, 10) || 10);
    const entry = {
      name: fields.name.value.trim() || "Учасник",
      initiative: fields.init.value !== "" ? parseInt(fields.init.value, 10) : rollFormula("1d20").total,
      hp,
      maxHp: hp,
      ac: Math.max(1, parseInt(fields.ac.value, 10) || 10),
      kind: "npc",
    };
    for (const input of Object.values(fields)) input.value = input.defaultValue;
    return store.addToCombat([entry]);
  });

  on("#cmb-pc-select", "change", (e) => {
    const pc = store.getSnapshot().characters[e.target.value];
    if (pc) return addSheetToCombat("pc", pc);
  });

  on("#cmb-npc-select", "change", (e) => {
    const npc = store.getSnapshot().npcs[e.target.value];
    if (npc) return addSheetToCombat("npc", npc);
  });

  on('[data-act="add-selected-tokens"]', "click", async () => {
    if (!OBR.isAvailable) return;
    const sel = await OBR.player.getSelection();
    if (!sel || sel.length === 0) {
      await OBR.notification.show("Спочатку виділіть один або кілька токенів на карті.", "WARNING");
      return;
    }
    for (const item of await OBR.scene.items.getItems(sel)) {
      const { characters, npcs, combat: current } = store.getSnapshot();
      const sheetId = item.metadata?.[`${NS}/sheetId`];
      const normName = String(item.name || "").trim().toLowerCase();
      const pc =
        characters[sheetId] ||
        Object.values(characters).find((c) => c?.tokenId === item.id) ||
        (normName ? Object.values(characters).find((c) => String(c?.name || "").trim().toLowerCase() === normName) : null);
      const npc =
        npcs[sheetId] ||
        Object.values(npcs).find((n) => n?.tokenId === item.id) ||
        (normName ? Object.values(npcs).find((n) => String(n?.name || "").trim().toLowerCase() === normName) : null);

      const initiative = rollFormula(initiativeFormula(pc || npc)).total;
      if (pc) {
        await store.putCharacterInCombat(pc.id, initiative, item.id);
      } else if (!current.entries.some((e) => e.tokenId === item.id)) {
        const unbound = npc ? current.entries.find((e) => e.kind === "npc" && e.refId === npc.id && !e.tokenId) : null;
        if (unbound) {
          const updated = await store.patchEntry(unbound.id, { tokenId: item.id, hidden: !item.visible });
          await syncEntryBar(updated.entries.find((e) => e.id === unbound.id));
        } else {
          const hp = Number(npc?.maxHp ?? 10);
          await addNpcToCombat({
            kind: "npc",
            refId: npc?.id,
            name: uniqueNpcName(npc?.name || item.name || "Токен", current.entries),
            initiative,
            hp,
            maxHp: hp,
            ac: npc?.ac ?? 12,
            faction: npc?.faction || "monsters",
            hidden: !item.visible,
            tokenId: item.id,
          });
        }
      }
    }
  });

  container.querySelectorAll(".combat-entry").forEach((el) => {
    const { entryId } = el.dataset;
    const onEntry = (selector, event, handler) =>
      el.querySelectorAll(selector).forEach((node) => node.addEventListener(event, (e) => handler(node, e)));

    onEntry('[data-field="initiative"]', "change", (input) =>
      store.patchEntry(entryId, { initiative: parseInt(input.value, 10) || 0 })
    );

    onEntry('[data-field="faction"]', "change", (select) =>
      store.setEntryFaction(entryId, select.value)
    );

    onEntry('[data-act="hp-delta"]', "click", (btn) =>
      store.changeEntryHp(entryId, { delta: parseInt(btn.dataset.delta, 10) })
    );

    onEntry('[data-role="hp-custom"]', "keydown", (input, e) => {
      if (e.key !== "Enter") return;
      const delta = parseInt(input.value, 10);
      if (!Number.isFinite(delta)) return;
      input.value = "";
      return store.changeEntryHp(entryId, { delta });
    });

    onEntry('[data-act="add-cond"]', "change", (select) => {
      const cond = select.value;
      if (cond) return store.patchEntry(entryId, (e) => ({ conditions: [...new Set([...e.conditions, cond])] }));
    });

    onEntry('[data-act="rm-cond"]', "click", (btn) =>
      store.patchEntry(entryId, (e) => ({ conditions: e.conditions.filter((c) => c !== btn.dataset.cond) }))
    );

    onEntry('[data-act="toggle-hide"]', "click", async () => {
      const next = await store.patchEntry(entryId, (e) => ({ hidden: !e.hidden }));
      await syncEntryBar(next.entries.find((e) => e.id === entryId));
    });

    onEntry('[data-act="remove-entry"]', "click", () => store.removeFromCombat(entryId));

    onEntry('[data-act="ai-turn"]', "click", async () => {
      uiState.aiBusyEntryId = entryId;
      rerender();
      try {
        const resp = await bridge.fetch("/api/ai/npc-turn", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ entryId }),
        });
        const res = await resp.json();
        if (!resp.ok || !res.ok) throw new Error(res.error || `HTTP ${resp.status}`);
        uiState.lastAiTurn = res.data;
      } catch (err) {
        console.error("Manual AI turn failed:", err);
        if (OBR.isAvailable && OBR.notification?.show) {
          await OBR.notification.show(`Помилка ходу ШІ: ${err?.message || err}`, "ERROR").catch(() => {});
        }
      } finally {
        uiState.aiBusyEntryId = null;
        rerender();
      }
    });

    onEntry('[data-act="open-ref"]', "click", (btn) => onOpenSheet(btn.dataset.kind, btn.dataset.ref));

    onEntry('[data-act="focus-token"]', "click", async () => {
      if (!OBR.isAvailable) return;
      const entry = store.getSnapshot().combat.entries.find((e) => e.id === entryId);
      if (!entry?.tokenId) return;
      try {
        const [token] = await OBR.scene.items.getItems([entry.tokenId]);
        if (!token) {
          await store.patchEntry(entryId, { tokenId: null });
          await OBR.notification.show("Токен не знайдено на сцені — прив’яжіть заново.", "WARNING");
          return;
        }
        await OBR.player.select([token.id]);
        if (OBR.viewport?.animateToBounds && token.position) {
          const dpi = (await OBR.scene.grid.getDpi().catch(() => 150)) || 150;
          const pad = dpi * 3;
          await OBR.viewport.animateToBounds({
            min: { x: token.position.x - pad, y: token.position.y - pad },
            max: { x: token.position.x + pad, y: token.position.y + pad },
          });
        }
      } catch (err) {
        console.warn("Focus token error:", err);
      }
    });

    onEntry('[data-act="bind-token"]', "click", async () => {
      if (!OBR.isAvailable) return;
      const sel = await OBR.player.getSelection();
      if (!Array.isArray(sel) || sel.length !== 1) {
        await OBR.notification.show("Спочатку виділіть один токен на карті, потім натисніть 🔗.", "WARNING");
        return;
      }
      const [token] = await OBR.scene.items.getItems(sel);
      if (!token || token.type !== "IMAGE" || (token.layer !== "CHARACTER" && token.layer !== "PROP")) {
        await OBR.notification.show("Виділений об’єкт не є токеном персонажа або пропом.", "WARNING");
        return;
      }
      const curEntries = store.getSnapshot().combat.entries || [];
      const me = curEntries.find((e) => e.id === entryId);
      if (!me) return;
      for (const other of curEntries) {
        if (other.id !== entryId && other.tokenId === token.id) {
          await store.patchEntry(other.id, { tokenId: null });
        }
      }
      const updated = await store.patchEntry(entryId, { tokenId: token.id });
      if (me.refId && !token.metadata?.[`${NS}/sheetId`]) {
        try {
          await OBR.scene.items.updateItems([token.id], (drafts) => {
            for (const d of drafts) {
              d.metadata = { ...(d.metadata || {}), [`${NS}/sheetId`]: me.refId };
            }
          });
        } catch (err) {
          console.warn("Failed to stamp sheetId on token:", err);
        }
      }
      await syncEntryBar(updated.entries.find((e) => e.id === entryId));
      await OBR.notification.show(`🔗 Токен прив’язано до ${me.name}`, "SUCCESS");
    });
  });
}
