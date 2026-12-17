import OBR from "./obr-sdk.js";

/**
 * Lets everyone change the size of the extension window: the ⤢ button in the
 * header cycles through sizes, the grip in the bottom-right corner resizes freely.
 * Owlbear keeps the window next to its button: an extension may change the
 * window's size, but not its position.
 */

const SIZE_KEY = "ua_dnd_hub_window_size_v1";
const PRESETS = [
  { name: "Звичайне", width: 440, height: 680 }, // as in manifest.json
  { name: "Велике", width: 560, height: 820 },
  { name: "Широке", width: 760, height: 860 },
  { name: "Мале", width: 360, height: 560 },
];
const DEFAULT_SIZE = PRESETS[0];
const MIN = { width: 340, height: 380 };
const MAX = { width: 1400, height: 1600 };

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));

function loadSize() {
  try {
    const raw = JSON.parse(localStorage.getItem(SIZE_KEY) || "null");
    if (raw && Number.isFinite(raw.width) && Number.isFinite(raw.height)) {
      return { width: clamp(raw.width, MIN.width, MAX.width), height: clamp(raw.height, MIN.height, MAX.height) };
    }
  } catch {
    // ignore
  }
  return null;
}

function saveSize(size) {
  try {
    if (size) localStorage.setItem(SIZE_KEY, JSON.stringify({ width: size.width, height: size.height }));
    else localStorage.removeItem(SIZE_KEY);
  } catch {
    // ignore
  }
}

let current = { ...DEFAULT_SIZE };
let warned = false;

async function applySize(size) {
  try {
    await Promise.all([OBR.action.setWidth(size.width), OBR.action.setHeight(size.height)]);
    current = { width: size.width, height: size.height };
    updateButton();
    return true;
  } catch (err) {
    console.warn("Owlbear refused the window size:", err);
    if (!warned) {
      warned = true;
      OBR.notification.show("Owlbear не дозволив змінити розмір вікна.", "WARNING").catch(() => {});
    }
    return false;
  }
}

function presetIndex(size) {
  return PRESETS.findIndex((p) => p.width === size.width && p.height === size.height);
}

function updateButton() {
  const btn = document.getElementById("window-size-btn");
  if (!btn) return;
  const idx = presetIndex(current);
  const label = idx >= 0 ? PRESETS[idx].name : `${current.width}×${current.height}`;
  btn.title = `Розмір вікна: ${label}. Клік: наступний розмір. Або тягніть кутик унизу праворуч.`;
}

export async function setupWindowResize() {
  const grip = document.getElementById("resize-grip");
  const btn = document.getElementById("window-size-btn");
  if (!OBR.isAvailable || !OBR.action?.setWidth) {
    if (grip) grip.style.display = "none";
    if (btn) btn.style.display = "none";
    return;
  }

  const saved = loadSize();
  if (saved) await applySize(saved);
  updateButton();

  btn?.addEventListener("click", async () => {
    const idx = presetIndex(current);
    const next = PRESETS[(idx + 1) % PRESETS.length];
    if (await applySize(next)) {
      saveSize(next);
      OBR.notification.show(`Розмір вікна: ${next.name}`, "INFO").catch(() => {});
    }
  });

  if (!grip) return;
  let drag = null;
  let frame = 0;
  let wanted = null;

  const flush = () => {
    frame = 0;
    if (wanted) applySize(wanted);
  };

  grip.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    try {
      grip.setPointerCapture(e.pointerId);
    } catch {
      // still works while the pointer stays inside the window
    }
    // Screen coordinates: the window grows under the pointer, so its own coordinates shift
    drag = { x: e.screenX, y: e.screenY, width: current.width, height: current.height };
    document.body.classList.add("is-resizing");
  });

  const onMove = (e) => {
    if (!drag) return;
    wanted = {
      width: clamp(drag.width + (e.screenX - drag.x), MIN.width, MAX.width),
      height: clamp(drag.height + (e.screenY - drag.y), MIN.height, MAX.height),
    };
    if (!frame) frame = requestAnimationFrame(flush);
  };
  grip.addEventListener("pointermove", onMove);
  window.addEventListener("pointermove", onMove);

  const stop = () => {
    if (!drag) return;
    drag = null;
    document.body.classList.remove("is-resizing");
    if (wanted) {
      saveSize(wanted);
      applySize(wanted);
      wanted = null;
    }
  };
  grip.addEventListener("pointerup", stop);
  window.addEventListener("pointerup", stop);
  grip.addEventListener("pointercancel", stop);
  grip.addEventListener("lostpointercapture", stop);
  window.addEventListener("blur", stop);

  grip.addEventListener("dblclick", async () => {
    if (await applySize(DEFAULT_SIZE)) saveSize(null);
  });
}
