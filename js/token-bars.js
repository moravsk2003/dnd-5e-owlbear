import OBR, { buildLine, buildShape } from "./obr-sdk.js";
import { NS } from "./store.js";

const BARS_PREF_KEY = "ua_dnd_hub_token_bars_v1";
const HIDE_NPC_BARS_KEY = "ua_dnd_hub_hide_npc_bars_v1";

export function isTokenBarsEnabled() {
  try {
    const val = localStorage.getItem(BARS_PREF_KEY);
    return val === null ? true : val === "true";
  } catch {
    return true;
  }
}

export function setTokenBarsEnabled(enabled) {
  try {
    localStorage.setItem(BARS_PREF_KEY, enabled ? "true" : "false");
  } catch {
    // ignore
  }
}

export function isHideNpcBarsEnabled() {
  try {
    const val = localStorage.getItem(HIDE_NPC_BARS_KEY);
    return val === null ? true : val === "true";
  } catch {
    return true;
  }
}

export function setHideNpcBarsEnabled(enabled) {
  try {
    localStorage.setItem(HIDE_NPC_BARS_KEY, enabled ? "true" : "false");
  } catch {
    // ignore
  }
}

export async function syncTokenDeathCross(tokenId, { dead = false, visible } = {}) {
  if (!OBR.isAvailable || !tokenId) return;
  try {
    if (!(await OBR.scene.isReady())) return;
    const existing = await OBR.scene.items.getItems(
      (it) => it.metadata?.[`${NS}/deathCrossFor`] === tokenId
    );

    if (!dead) {
      if (existing.length > 0) {
        await OBR.scene.items.deleteItems(existing.map((it) => it.id));
      }
      return;
    }

    const [token] = await OBR.scene.items.getItems([tokenId]);
    if (!token) return;

    const dpi = await OBR.scene.grid.getDpi();
    const crossVisible = visible !== undefined ? Boolean(visible) : Boolean(token.visible);
    const baseZ = (Number(token.zIndex) || Date.now()) + 20;

    if (existing.length === 2) {
      await OBR.scene.items.updateItems(
        existing.map((it) => it.id),
        (items) => {
          items.forEach((it, idx) => {
            it.visible = crossVisible;
            it.disableAutoZIndex = true;
            it.zIndex = baseZ + idx;
          });
        }
      );
      return;
    }

    if (existing.length > 0) {
      await OBR.scene.items.deleteItems(existing.map((it) => it.id));
    }

    const r = Math.round(dpi * 0.34);
    const strokeW = Math.max(8, Math.round(dpi * 0.09));
    const makeDiag = (part, sx, sy, ex, ey, z) =>
      buildLine()
        .position({ x: token.position.x, y: token.position.y })
        .startPosition({ x: sx, y: sy })
        .endPosition({ x: ex, y: ey })
        .strokeColor("#e53935")
        .strokeOpacity(0.92)
        .strokeWidth(strokeW)
        .layer("ATTACHMENT")
        .attachedTo(tokenId)
        .zIndex(z)
        .disableAutoZIndex(true)
        .locked(true)
        .disableHit(true)
        .disableAttachmentBehavior(["ROTATION"])
        .visible(crossVisible)
        .name(`${token.name || "Токен"} ✕`)
        .metadata({ [`${NS}/deathCrossFor`]: tokenId, [`${NS}/deathCrossPart`]: part })
        .build();

    await OBR.scene.items.addItems([
      makeDiag("d1", -r, -r, r, r, baseZ),
      makeDiag("d2", r, -r, -r, r, baseZ + 1),
    ]);
  } catch (err) {
    console.warn("syncTokenDeathCross skipped:", err);
  }
}

export async function syncTokenHpBar(tokenId, { hp = 0, maxHp = 10, kind = "npc", visible } = {}) {
  if (!OBR.isAvailable || !tokenId) return;
  await syncTokenDeathCross(tokenId, { dead: (Number(hp) || 0) <= 0, visible });
  if (!isTokenBarsEnabled()) return;
  try {
    const ready = await OBR.scene.isReady();
    if (!ready) return;

    const [token] = await OBR.scene.items.getItems([tokenId]);
    if (!token) return;

    const dpi = await OBR.scene.grid.getDpi();
    const barW = Math.round(dpi * 0.88);
    const barH = Math.max(10, Math.round(dpi * 0.09));
    const safeMax = Math.max(1, Number(maxHp) || 1);
    const safeHp = Math.max(0, Number(hp) || 0);
    const ratio = Math.max(0, Math.min(1, safeHp / safeMax));
    const fillW = ratio <= 0 ? 0 : Math.max(4, Math.round(barW * ratio));
    const fillColor = ratio <= 0.25 ? "#e5534b" : ratio <= 0.6 ? "#e2a43b" : "#4ac26b";
    const barVisible =
      kind === "npc" && isHideNpcBarsEnabled()
        ? false
        : visible !== undefined
          ? Boolean(visible)
          : Boolean(token.visible);
    const baseZ = (Number(token.zIndex) || Date.now()) + 1;

    const existing = await OBR.scene.items.getItems(
      (it) => it.metadata?.[`${NS}/hpBarFor`] === tokenId
    );
    const bgItem = existing.find((it) => it.metadata?.[`${NS}/hpBarPart`] === "bg");
    const fgItem = existing.find((it) => it.metadata?.[`${NS}/hpBarPart`] === "fg");

    if (bgItem && fgItem) {
      await OBR.scene.items.updateItems([bgItem.id, fgItem.id], (items) => {
        for (const it of items) {
          const isFg = it.metadata?.[`${NS}/hpBarPart`] === "fg";
          it.visible = barVisible;
          it.disableAutoZIndex = true;
          it.zIndex = isFg ? baseZ + 10 : baseZ;
          if (isFg) {
            it.width = fillW;
            if (it.style) {
              it.style.fillColor = fillColor;
              it.style.fillOpacity = fillW > 0 ? 0.95 : 0;
            }
          }
        }
      });
      return;
    }

    if (existing.length > 0) {
      await OBR.scene.items.deleteItems(existing.map((it) => it.id));
    }

    const posX = token.position.x - barW / 2;
    const posY = token.position.y + dpi * 0.44;

    const bgShape = buildShape()
      .shapeType("RECTANGLE")
      .width(barW)
      .height(barH)
      .position({ x: posX, y: posY })
      .fillColor("#14151c")
      .fillOpacity(0.88)
      .strokeColor("#0b0c10")
      .strokeWidth(2)
      .layer("ATTACHMENT")
      .attachedTo(tokenId)
      .zIndex(baseZ)
      .disableAutoZIndex(true)
      .locked(true)
      .disableHit(true)
      .disableAttachmentBehavior(["ROTATION"])
      .visible(barVisible)
      .name(`${token.name || "Токен"} HP фон`)
      .metadata({ [`${NS}/hpBarFor`]: tokenId, [`${NS}/hpBarPart`]: "bg" })
      .build();

    const fgShape = buildShape()
      .shapeType("RECTANGLE")
      .width(fillW)
      .height(barH)
      .position({ x: posX, y: posY })
      .fillColor(fillColor)
      .fillOpacity(fillW > 0 ? 0.95 : 0)
      .strokeColor("transparent")
      .strokeOpacity(0)
      .strokeWidth(0)
      .layer("ATTACHMENT")
      .attachedTo(tokenId)
      .zIndex(baseZ + 10)
      .disableAutoZIndex(true)
      .locked(true)
      .disableHit(true)
      .disableAttachmentBehavior(["ROTATION"])
      .visible(barVisible)
      .name(`${token.name || "Токен"} HP`)
      .metadata({ [`${NS}/hpBarFor`]: tokenId, [`${NS}/hpBarPart`]: "fg" })
      .build();

    await OBR.scene.items.addItems([bgShape, fgShape]);
  } catch (err) {
    console.warn("syncTokenHpBar skipped:", err);
  }
}

/** All tokens of the open scene that belong to the sheet. */
async function getSheetTokens(sheet) {
  return OBR.scene.items.getItems(
    (it) => it.metadata?.[`${NS}/sheetId`] === sheet.id || (sheet.tokenId && it.id === sheet.tokenId)
  );
}

/** A free token of the sheet: prefers currently selected, then visible nearest to the combat center. */
export async function findFreeSheetToken(sheet, entries = []) {
  if (!OBR.isAvailable) return null;
  try {
    if (!(await OBR.scene.isReady())) return null;
    const used = new Set(
      entries
        .filter((e) => e.tokenId && (e.refId !== sheet.id || e.kind !== "pc"))
        .map((e) => e.tokenId)
    );
    const free = (await getSheetTokens(sheet)).filter((it) => !used.has(it.id));
    if (free.length === 0) return null;
    if (free.length === 1) return free[0].id;

    // Priority 1: currently selected free token matching this sheet
    try {
      const sel = await OBR.player.getSelection();
      if (Array.isArray(sel) && sel.length > 0) {
        const picked = free.find((it) => sel.includes(it.id));
        if (picked) return picked.id;
      }
    } catch {
      // ignore
    }

    // Priority 2: visible tokens nearest to the centroid of already-bound combat participants
    let centroid = null;
    const usedIds = [...used];
    if (usedIds.length > 0) {
      try {
        const activeItems = await OBR.scene.items.getItems(usedIds);
        const pts = activeItems.filter((it) => it?.position);
        if (pts.length > 0) {
          centroid = {
            x: pts.reduce((s, it) => s + (Number(it.position.x) || 0), 0) / pts.length,
            y: pts.reduce((s, it) => s + (Number(it.position.y) || 0), 0) / pts.length,
          };
        }
      } catch {
        // ignore
      }
    }

    free.sort((a, b) => {
      const visA = a.visible === false ? 1 : 0;
      const visB = b.visible === false ? 1 : 0;
      if (visA !== visB) return visA - visB;
      if (!centroid) return 0;
      const da = Math.hypot((Number(a.position?.x) || 0) - centroid.x, (Number(a.position?.y) || 0) - centroid.y);
      const db = Math.hypot((Number(b.position?.x) || 0) - centroid.x, (Number(b.position?.y) || 0) - centroid.y);
      return da - db;
    });

    return free[0].id;
  } catch {
    return null;
  }
}

/** Updates the bars on the tokens of a sheet. Several tokens of one NPC are different monsters: skip them. */
async function syncSheetBars(kind, sheet, visible) {
  if (!OBR.isAvailable) return;
  try {
    if (!(await OBR.scene.isReady())) return;
    const tokens = await getSheetTokens(sheet);
    if (kind === "npc" && tokens.length > 1) return;
    for (const token of tokens) {
      await syncTokenHpBar(token.id, { hp: sheet.hp, maxHp: sheet.maxHp, kind, visible });
    }
  } catch (err) {
    console.warn("syncSheetBars skipped:", err);
  }
}

export async function syncEntryBar(entry) {
  if (!entry) return;
  if (entry.kind === "pc" && entry.refId) {
    // By sheet, not by token id: the hero's token may have been placed again
    await syncSheetBars("pc", { id: entry.refId, tokenId: entry.tokenId, hp: entry.hp, maxHp: entry.maxHp });
  } else if (entry.tokenId) {
    await syncTokenHpBar(entry.tokenId, {
      hp: entry.hp,
      maxHp: entry.maxHp,
      kind: entry.kind,
      visible: !entry.hidden,
    });
  }
}

export async function syncBarsAfterHpChange({ kind, sheet, entry }) {
  if (entry?.tokenId || !sheet) await syncEntryBar(entry);
  else await syncSheetBars(kind, sheet);
}

export async function syncAllCombatTokenBars(entries = []) {
  for (const entry of entries) await syncEntryBar(entry);
}
