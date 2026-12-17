// Long sheet texts (spells, features, traits) shown as separate cards,
// each of which can be shown to the whole room on its own.
import { store } from "./store.js";

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

const HEADING = /^\s*(?:={2,}\s*(.+?)\s*={2,}|#{1,3}\s+(.+?))\s*$/;
// A new item starts with a bullet or a number at the very start of the line;
// indented lines ("  - ...") belong to the item above.
const ITEM_START = /^(?:[•*\-–—]|\d+[.)])\s+/;

/** Title of a card: the name before the colon, or its first line. */
function cardTitle(firstLine) {
  const line = firstLine.replace(ITEM_START, "").trim();
  const colon = line.indexOf(":");
  if (colon > 0 && colon <= 70) return { title: line.slice(0, colon).trim(), rest: line.slice(colon + 1).trim() };
  if (line.length <= 70) return { title: line, rest: "" };
  return { title: `${line.slice(0, 60).trim()}…`, rest: line };
}

/**
 * Splits a text into cards: "=== Heading ===" names a group, a blank line or a
 * bullet line starts a new card.
 */
export function splitIntoCards(text) {
  const cards = [];
  let group = "";
  let lines = [];
  const flush = () => {
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (lines.length) {
      const { title, rest } = cardTitle(lines[0]);
      const body = [rest, ...lines.slice(1).map((l) => l.replace(/^\s{1,4}/, ""))].filter((l, i) => i > 0 || l).join("\n").trim();
      const full = [lines[0].replace(ITEM_START, "").trim(), ...lines.slice(1).map((l) => l.trimEnd())].join("\n").trim();
      cards.push({ group, title, body, full });
    }
    lines = [];
  };
  for (const raw of String(text || "").replace(/\r/g, "").split("\n")) {
    const heading = raw.match(HEADING);
    if (heading) {
      flush();
      group = (heading[1] || heading[2] || "").trim();
      continue;
    }
    if (!raw.trim()) {
      flush();
      continue;
    }
    if (ITEM_START.test(raw) && lines.length) flush();
    lines.push(raw);
  }
  flush();
  return cards;
}

function viewOf(uiState, key, text) {
  const views = uiState.textViews || {};
  if (views[key]) return views[key];
  return splitIntoCards(text).length ? "cards" : "edit";
}

/**
 * A long text with a "cards / text" switch.
 * @param key unique per sheet and field, e.g. "pc:<id>:spells"
 * @param field the sheet field (data-k) the text is saved to
 */
export function renderTextBlock({ key, field, text, uiState, placeholder = "", rows = 3, canShare = true }) {
  const view = viewOf(uiState, key, text);
  const cards = splitIntoCards(text);
  const switcher = `
    <div class="tc-switch">
      <button class="btn btn-xxs ${view === "cards" ? "btn-gold" : ""}" data-tc-view="cards" data-tc-key="${esc(key)}" title="Показати як окремі картки">📇 Картки</button>
      <button class="btn btn-xxs ${view === "edit" ? "btn-gold" : ""}" data-tc-view="edit" data-tc-key="${esc(key)}" title="Редагувати весь текст">✏️ Текст</button>
    </div>
  `;
  if (view === "edit") {
    return `
      <div class="tc-block" data-tc-block="${esc(key)}">
        ${switcher}
        <textarea class="textarea text-long" rows="${rows}" data-autogrow data-k="${esc(field)}" placeholder="${esc(placeholder)}">${esc(text)}</textarea>
        <div class="tc-hint">Кожен пункт з «•» або абзац через порожній рядок стане окремою карткою. «=== Назва ===» робить заголовок групи.</div>
      </div>
    `;
  }
  let lastGroup = null;
  const items = cards
    .map((card, i) => {
      const groupHead = card.group !== lastGroup && card.group ? `<div class="tc-group">${esc(card.group)}</div>` : "";
      lastGroup = card.group;
      return `
        ${groupHead}
        <div class="tc-card">
          <div class="tc-card-head">
            <span class="tc-title">${esc(card.title)}</span>
            ${
              canShare
                ? `<button class="btn btn-xxs tc-share" data-tc-share="${i}" data-tc-key="${esc(key)}" title="Показати цю картку всім у кімнаті (з'явиться в історії кидків)">📢</button>`
                : ""
            }
          </div>
          ${card.body ? `<div class="tc-body">${esc(card.body)}</div>` : ""}
        </div>
      `;
    })
    .join("");
  return `
    <div class="tc-block" data-tc-block="${esc(key)}">
      ${switcher}
      ${items || `<div class="tc-empty">Порожньо. Натисніть «✏️ Текст», щоб написати.</div>`}
    </div>
  `;
}

/**
 * Wires the switches and share buttons of every text block in a sheet.
 * @param getText (field) => current saved text
 * @param save (patch) => Promise, saves the sheet
 * @param from who is showing the card (sheet name)
 */
export function wireTextBlocks(container, { uiState, rerender, getText, save, from }) {
  container.querySelectorAll("[data-tc-view]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const key = btn.dataset.tcKey;
      // Text typed but not saved yet (the field still has focus): save it before switching
      const ta = container.querySelector(`[data-tc-block="${CSS.escape(key)}"] textarea[data-k]`);
      if (ta && ta.value !== getText(ta.dataset.k)) await save({ [ta.dataset.k]: ta.value });
      uiState.textViews = { ...(uiState.textViews || {}), [key]: btn.dataset.tcView };
      rerender();
    });
  });
  container.querySelectorAll("[data-tc-share]").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const key = btn.dataset.tcKey;
      const field = key.split(":").pop();
      const card = splitIntoCards(getText(field))[Number(btn.dataset.tcShare)];
      if (!card) return;
      btn.disabled = true;
      try {
        await store.shareCard({ from: from(), title: card.title, text: card.full });
        btn.textContent = "✓";
      } finally {
        setTimeout(() => {
          btn.disabled = false;
          btn.textContent = "📢";
        }, 1500);
      }
    });
  });
}
