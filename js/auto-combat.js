import OBR from "./obr-sdk.js";
import { rollFormula } from "./dice.js";
import { store, NS, abilityMod, fmtMod } from "./store.js";
import { bridge } from "./bridge.js";
import { syncEntryBar } from "./token-bars.js";

const PROXIMITY_DEBOUNCE_MS = 700;
const PRE_TURN_DELAY_MS = 1500;
const POST_TURN_DELAY_MS = 1900;
const SKIP_TURN_DELAY_MS = 1150;
const CLEAR_COOLDOWN_MS = 4000;

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isAlive(entry) {
  const conds = entry?.conditions || [];
  return (Number(entry?.hp) || 0) > 0 && !conds.includes("Без свідомості");
}

/** A hero at 0 HP is dying, not dead: on their turn they roll death saves. Dead after three failures. */
function isPcDead(entry, snap) {
  const c = entry?.refId ? snap.characters?.[entry.refId] : null;
  if (!c) return (Number(entry?.hp) || 0) <= 0;
  return (Number(c.deathSaves?.fail) || 0) >= 3;
}

/** Still counts for "is the fight over": a dying hero has not lost yet. */
function stillFighting(entry, snap) {
  return entry.kind === "pc" ? !isPcDead(entry, snap) : isAlive(entry);
}

const INCAPACITATING_CONDITIONS = new Set([
  "Без свідомості",
  "Паралізований",
  "Приголомшений",
  "Недієздатний",
  "Окам'янілий",
]);

function isIncapacitated(entry) {
  const conds = entry?.conditions || [];
  return !isAlive(entry) || conds.some((c) => INCAPACITATING_CONDITIONS.has(c));
}

export function getAiHits(aiData) {
  if (!aiData) return [];
  if (Array.isArray(aiData.attacks) && aiData.attacks.length > 0) {
    return aiData.attacks
      .filter((a) => a && a.hit && (a.effectiveDamage !== undefined || a.damageRoll))
      .map((a) => ({
        damage: Math.max(0, Number(a.effectiveDamage ?? a.damageRoll?.total) || 0),
        isCrit: Boolean(a.isCrit || a.autoCrit || a.attackRoll?.isCrit),
      }));
  }
  if (aiData.hit && (aiData.effectiveDamage !== undefined || aiData.damageRoll)) {
    return [
      {
        damage: Math.max(0, Number(aiData.effectiveDamage ?? aiData.damageRoll?.total) || 0),
        isCrit: Boolean(aiData.autoCrit || aiData.attackRoll?.isCrit),
      },
    ];
  }
  return [];
}

export async function applyAiDamage(aiData) {
  if (!aiData || aiData.applied || (!aiData.targetEntryId && !aiData.targetCharId)) return false;
  const hits = getAiHits(aiData);
  if (hits.length === 0) return false;
  for (const h of hits) {
    if (h.damage <= 0) continue;
    if (aiData.targetEntryId) {
      await store.changeEntryHp(aiData.targetEntryId, { delta: -h.damage, isCrit: h.isCrit });
    } else if (aiData.targetCharId) {
      await store.changeCharacterHp(aiData.targetCharId, -h.damage, { isCrit: h.isCrit });
    }
  }
  aiData.applied = true;
  return true;
}

function uniqueNpcName(baseName, takenNames) {
  if (!takenNames.has(baseName)) {
    takenNames.add(baseName);
    return baseName;
  }
  let n = 2;
  while (takenNames.has(`${baseName} ${n}`)) n += 1;
  const res = `${baseName} ${n}`;
  takenNames.add(res);
  return res;
}

class AutoCombatController {
  constructor() {
    this.mode = "off"; // "off" | "combat" | "full"
    this.runningTurn = false;
    this.scanning = false;
    this.statusText = "Вимкнено";
    this.consecutiveErrors = 0;
    this.clearCooldownUntil = 0;
    this.listeners = new Set();
    this.uiState = null;
    this.rerender = () => {};
    this._scanTimer = null;
    this._retryTimer = null;
    this._initialized = false;
  }

  get enabled() {
    return this.mode !== "off";
  }

  onChange(cb) {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  _emit() {
    this.listeners.forEach((cb) => cb());
  }

  _setStatus(text) {
    if (this.statusText === text) return;
    this.statusText = text;
    this._emit();
  }

  init(uiState, rerender) {
    this.uiState = uiState;
    this.rerender = rerender || (() => {});
    if (this._initialized) return;
    this._initialized = true;

    store.subscribe(() => {
      if (!this.enabled || !store.isGM) return;
      this._maybeRunAiTurn();
    });

    if (OBR.isAvailable && OBR.scene?.items?.onChange) {
      OBR.scene.items.onChange(() => {
        if (this.mode !== "full" || !store.isGM) return;
        clearTimeout(this._scanTimer);
        this._scanTimer = setTimeout(() => this._checkProximity(), PROXIMITY_DEBOUNCE_MS);
      });
    }

    if (OBR.isAvailable && OBR.scene?.onReadyChange) {
      OBR.scene.onReadyChange((ready) => {
        if (ready && this.mode === "full" && store.isGM) {
          clearTimeout(this._scanTimer);
          this._scanTimer = setTimeout(() => this._checkProximity(), PROXIMITY_DEBOUNCE_MS);
        }
      });
    }
  }

  setMode(nextMode) {
    const allowed = new Set(["off", "combat", "full"]);
    const target = allowed.has(nextMode) ? nextMode : "off";
    if (this.mode === target) return;
    this.mode = target;
    this.consecutiveErrors = 0;
    clearTimeout(this._retryTimer);
    this._retryTimer = null;
    if (target !== "full") {
      clearTimeout(this._scanTimer);
    }
    if (target === "off") {
      if (this.uiState) this.uiState.aiBusyEntryId = null;
      this._setStatus("Вимкнено");
      return;
    }
    if (target === "combat") {
      this._setStatus("Тільки в бою: очікую активного бою");
      this._emit();
      this._maybeRunAiTurn();
      return;
    }
    this._setStatus("Повний режим: спостерігаю за картою");
    this._emit();
    this._checkProximity();
    this._maybeRunAiTurn();
  }

  cycleMode() {
    if (this.mode === "off") this.setMode("combat");
    else if (this.mode === "combat") this.setMode("full");
    else this.setMode("off");
  }

  setEnabled(next) {
    this.setMode(next ? "combat" : "off");
  }

  toggle() {
    this.cycleMode();
  }

  noteCombatCleared() {
    clearTimeout(this._retryTimer);
    this._retryTimer = null;
    this.clearCooldownUntil = Date.now() + CLEAR_COOLDOWN_MS;
  }

  async _notify(message, variant = "INFO") {
    if (OBR.isAvailable && OBR.notification?.show) {
      try {
        await OBR.notification.show(message, variant);
      } catch {
        // ignore
      }
    }
  }

  async _checkProximity() {
    if (this.mode !== "full" || !store.isGM || !OBR.isAvailable || this.scanning) return;
    if (Date.now() < this.clearCooldownUntil) return;

    const snap = store.getSnapshot();
    const factions = snap.factions || {};
    if (!factions.autoAggro) return;

    this.scanning = true;
    try {
      if (!(await OBR.scene.isReady())) return;
      const [dpi, items] = await Promise.all([
        OBR.scene.grid.getDpi(),
        OBR.scene.items.getItems(
          (it) => it.type === "IMAGE" && (it.layer === "CHARACTER" || it.layer === "PROP") && it.visible
        ),
      ]);
      if (!dpi || items.length < 2) return;

      const latest = store.getSnapshot();
      const radius = Math.max(1, Number(latest.factions?.aggroRadius) || 6);
      const entriesByToken = new Map();
      const entriesBySheet = new Map();
      for (const e of latest.combat.entries || []) {
        if (e.tokenId) entriesByToken.set(e.tokenId, e);
        if (e.kind === "pc" && e.refId) entriesBySheet.set(e.refId, e);
      }

      const nodes = [];
      for (const item of items) {
        const sheetId = item.metadata?.[`${NS}/sheetId`];
        const pc = sheetId ? latest.characters[sheetId] : null;
        const npc = sheetId ? latest.npcs[sheetId] : null;
        const entry = entriesByToken.get(item.id) || (pc ? entriesBySheet.get(pc.id) : null);
        if (!pc && !npc && !entry) continue;

        const kind = pc ? "pc" : entry?.kind || "npc";
        const sheet = pc || npc;
        const faction = sheet?.faction || entry?.faction || (kind === "pc" ? "party" : "monsters");
        const hp = Number(entry ? entry.hp : sheet?.hp ?? 10);
        const conds = entry?.conditions || [];
        if (hp <= 0 || conds.includes("Без свідомості")) continue;

        nodes.push({
          item,
          kind,
          sheet,
          entry,
          faction,
          gx: Math.floor((Number(item.position?.x) || 0) / dpi),
          gy: Math.floor((Number(item.position?.y) || 0) / dpi),
        });
      }

      if (nodes.length < 2) return;

      const triggeredNodes = new Set();
      const aggroFactions = new Set();
      for (let i = 0; i < nodes.length; i += 1) {
        for (let j = i + 1; j < nodes.length; j += 1) {
          const a = nodes[i];
          const b = nodes[j];
          if (!store.areFactionsHostile(a.faction, b.faction)) continue;
          const dist = Math.max(Math.abs(a.gx - b.gx), Math.abs(a.gy - b.gy));
          if (dist <= radius) {
            triggeredNodes.add(a);
            triggeredNodes.add(b);
            aggroFactions.add(a.faction);
            aggroFactions.add(b.faction);
          }
        }
      }

      if (triggeredNodes.size === 0) return;

      const pullRadius = radius + 3;
      const toJoin = [];
      for (const n of nodes) {
        if (n.entry) continue; // already in combat
        if (!aggroFactions.has(n.faction)) continue;
        const nearTrigger = [...triggeredNodes].some(
          (t) => Math.max(Math.abs(n.gx - t.gx), Math.abs(n.gy - t.gy)) <= pullRadius
        );
        if (nearTrigger) toJoin.push(n);
      }

      let changed = false;
      const takenNames = new Set((latest.combat.entries || []).map((e) => e.name));
      const newNpcEntries = [];

      for (const n of toJoin) {
        const dexMod = abilityMod(n.sheet?.abilities?.dex ?? 10);
        const initBonus = dexMod + (Number(n.sheet?.initiativeBonus) || 0);
        const roll = rollFormula(`1d20${fmtMod(initBonus)}`, {
          label: `Ініціатива: ${n.sheet?.name || n.item.name}`,
          roller: n.sheet?.name || n.item.name,
          secret: false,
        });
        await store.recordRoll(roll);

        if (n.kind === "pc" && n.sheet) {
          await store.putCharacterInCombat(n.sheet.id, roll.total, n.item.id);
          changed = true;
        } else {
          const baseName = n.sheet?.name || n.item.name || "NPC";
          const name = uniqueNpcName(baseName, takenNames);
          const maxHp = Number(n.sheet?.maxHp ?? n.sheet?.hp ?? 10);
          newNpcEntries.push({
            kind: "npc",
            refId: n.sheet?.id || null,
            name,
            initiative: roll.total,
            hp: maxHp,
            maxHp,
            ac: Number(n.sheet?.ac ?? 12),
            faction: n.faction,
            hidden: false,
            tokenId: n.item.id,
          });
        }
      }

      if (newNpcEntries.length > 0) {
        const updated = await store.addToCombat(newNpcEntries);
        for (const payload of newNpcEntries) {
          const created = updated.entries.find((e) => e.tokenId === payload.tokenId);
          if (created) await syncEntryBar(created);
        }
        changed = true;
      }

      const afterJoin = store.getSnapshot().combat;
      if (afterJoin.entries.length >= 2 && !afterJoin.active) {
        await store.mutateCombat((c) => ({
          ...c,
          active: true,
          activeId: c.activeId || c.entries[0]?.id || null,
        }));
        await this._notify("⚔ Ворожі групи зблизились! Почався бій!", "WARNING");
      } else if (changed) {
        await this._notify("⚔ Нові учасники приєдналися до бою!", "INFO");
      }
    } catch (err) {
      console.warn("Proximity aggro error:", err);
    } finally {
      this.scanning = false;
    }
  }

  async _maybeRunAiTurn() {
    if (!this.enabled || !store.isGM || this.runningTurn) return;
    clearTimeout(this._retryTimer);
    this._retryTimer = null;
    const snap = store.getSnapshot();
    const { combat, factions } = snap;
    if (this.mode === "full" && !factions?.autoTurns) {
      this._setStatus("Авто-аґро увімкнено (авто-ходи вимк.)");
      return;
    }
    if (!combat?.active || !combat.entries?.length) {
      this._setStatus(
        this.mode === "combat"
          ? "Тільки в бою: очікую початку бою"
          : "Очікую бою або зближення груп"
      );
      return;
    }

    const alive = combat.entries.filter((e) => stillFighting(e, snap));
    if (combat.entries.length >= 2) {
      let hasHostilePair = false;
      for (let i = 0; i < alive.length && !hasHostilePair; i += 1) {
        for (let j = i + 1; j < alive.length; j += 1) {
          if (store.areFactionsHostile(alive[i].faction, alive[j].faction)) {
            hasHostilePair = true;
            break;
          }
        }
      }
      if (!hasHostilePair) {
        this.runningTurn = true;
        try {
          await store.mutateCombat((c) => ({ ...c, active: false }));
          this._setStatus("Бій завершено");
          const partyStands = alive.some((e) => e.kind === "pc");
          await this._notify(
            partyStands ? "🏆 Бій завершено: ворогів не залишилось!" : "💀 Бій завершено: партія полягла.",
            partyStands ? "SUCCESS" : "ERROR"
          );
        } finally {
          this.runningTurn = false;
        }
        return;
      }
    }

    const active = combat.entries.find((e) => e.id === combat.activeId) || combat.entries[0];
    if (!active) return;

    // Heroes are played by people: even a dying hero takes the turn to roll death saves
    if (active.kind === "pc" && !isPcDead(active, snap)) {
      this._setStatus(
        (Number(active.hp) || 0) <= 0
          ? `Рятівний кидок від смерті: ${active.name}`
          : `Чекаю хід гравця: ${active.name}`
      );
      return;
    }

    if (active.kind === "pc" || isIncapacitated(active)) {
      this.runningTurn = true;
      this._setStatus(`Пропуск ходу: ${active.name}`);
      try {
        await sleep(SKIP_TURN_DELAY_MS);
        const cur = store.getSnapshot().combat;
        if (this.enabled && cur.active && cur.activeId === active.id) {
          await store.stepTurn(1);
        }
      } finally {
        this.runningTurn = false;
        if (this.enabled) queueMicrotask(() => this._maybeRunAiTurn());
      }
      return;
    }

    // Alive NPC turn driven by LLM
    this.runningTurn = true;
    let shouldContinue = false;
    let shouldRetry = false;
    this._setStatus(`🤖 Хід ШІ: ${active.name}`);
    if (this.uiState) this.uiState.aiBusyEntryId = active.id;
    this.rerender();

    try {
      await sleep(PRE_TURN_DELAY_MS);
      const midCombat = store.getSnapshot().combat;
      if (!this.enabled || !midCombat.active || midCombat.activeId !== active.id) return;

      const resp = await bridge.fetch("/api/ai/npc-turn", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ entryId: active.id }),
      });
      const res = await resp.json();
      if (!resp.ok || !res.ok) throw new Error(res.error || `HTTP ${resp.status}`);

      const aiData = res.data;
      if (this.uiState) this.uiState.lastAiTurn = aiData;
      this.consecutiveErrors = 0;

      if (factions.autoDamage) {
        await applyAiDamage(aiData);
      }

      if (this.uiState) this.uiState.aiBusyEntryId = null;
      this.rerender();

      await sleep(POST_TURN_DELAY_MS);
      const afterCombat = store.getSnapshot().combat;
      if (this.enabled && afterCombat.active && afterCombat.activeId === active.id) {
        await store.stepTurn(1);
        shouldContinue = true;
      }
    } catch (err) {
      console.error("AutoCombat turn failed:", err);
      this.consecutiveErrors += 1;
      if (this.consecutiveErrors >= 2) {
        this.setEnabled(false);
        await this._notify(`Авто-бій зупинено через помилку: ${err?.message || err}`, "ERROR");
      } else {
        this._setStatus(`Помилка ходу — повтор через 2с (${err?.message || err})`);
        shouldRetry = true;
      }
    } finally {
      if (this.uiState && this.uiState.aiBusyEntryId === active.id) {
        this.uiState.aiBusyEntryId = null;
      }
      this.runningTurn = false;
      this.rerender();
      if (this.enabled && shouldContinue) {
        queueMicrotask(() => this._maybeRunAiTurn());
      } else if (this.enabled && shouldRetry) {
        clearTimeout(this._retryTimer);
        this._retryTimer = setTimeout(() => this._maybeRunAiTurn(), 2000);
      }
    }
  }
}

export const autoCombat = new AutoCombatController();
