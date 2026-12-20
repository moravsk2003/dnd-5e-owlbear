import OBR from "./obr-sdk.js";

/**
 * Lets everyone change the size of the extension window and its floating popouts
 * (dice window and hero windows): the ⤢ button in the header cycles through sizes,
 * the grip in the bottom corner resizes freely, double-click resets to default.
 */

export const MAIN_SIZE_CONFIG = {
  storageKey: "ua_dnd_hub_window_size_v1",
  presets: [
    { name: "Звичайне", width: 440, height: 680 }, // as in manifest.json
    { name: "Велике", width: 560, height: 820 },
    { name: "Широке", width: 760, height: 860 },
    { name: "Мале", width: 360, height: 560 },
  ],
  min: { width: 340, height: 380 },
  max: { width: 1400, height: 1600 },
};

export const DICE_SIZE_CONFIG = {
  storageKey: "ua_dnd_hub_dice_window_size_v1",
  presets: [
    { name: "Звичайне", width: 340, height: 520 },
    { name: "Велике", width: 440, height: 680 },
    { name: "Широке", width: 560, height: 740 },
    { name: "Мале", width: 300, height: 420 },
  ],
  min: { width: 280, height: 320 },
  max: { width: 1200, height: 1400 },
};

export function heroSizeConfig(slot) {
  const s = slot === 2 ? 2 : 1;
  return {
    storageKey: `ua_dnd_hub_hero_window_size_${s}_v1`,
    presets: [
      { name: "Звичайне", width: 400, height: 600 },
      { name: "Велике", width: 540, height: 760 },
      { name: "Широке", width: 720, height: 840 },
      { name: "Мале", width: 340, height: 500 },
    ],
    min: { width: 320, height: 360 },
    max: { width: 1400, height: 1600 },
  };
}

const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, Math.round(v)));

export function loadSavedWindowSize(config = MAIN_SIZE_CONFIG) {
  const { storageKey, min, max } = config;
  try {
    const raw = JSON.parse(localStorage.getItem(storageKey) || "null");
    if (raw && Number.isFinite(raw.width) && Number.isFinite(raw.height)) {
      return {
        width: clamp(raw.width, min.width, max.width),
        height: clamp(raw.height, min.height, max.height),
      };
    }
  } catch {
    // ignore
  }
  return null;
}

function saveWindowSize(storageKey, size) {
  try {
    if (size) localStorage.setItem(storageKey, JSON.stringify({ width: size.width, height: size.height }));
    else localStorage.removeItem(storageKey);
  } catch {
    // ignore
  }
}

export async function setupWindowResize(options = {}) {
  const config = options.config || MAIN_SIZE_CONFIG;
  const presets = config.presets;
  const defaultSize = presets[0];
  const { min, max, storageKey } = config;
  const popoverId = options.popoverId || null;
  const corner = options.corner || null;
  const isRightAnchored = Boolean(popoverId && corner && corner.endsWith("r"));
  const isBottomAnchored = Boolean(popoverId && corner && corner.startsWith("b"));
  const dirX = isRightAnchored ? -1 : 1;
  const dirY = isBottomAnchored ? -1 : 1;

  const grip = document.getElementById("resize-grip");
  const btn = options.button || document.getElementById("window-size-btn");
  const supported = popoverId
    ? OBR.isAvailable && Boolean(OBR.popover?.setWidth && OBR.popover?.setHeight)
    : OBR.isAvailable && Boolean(OBR.action?.setWidth && OBR.action?.setHeight);

  if (!supported) {
    if (grip) grip.style.display = "none";
    if (btn) btn.style.display = "none";
    return;
  }

  document.body.classList.toggle("resize-from-left", isRightAnchored);

  let current = { ...defaultSize };
  let warned = false;

  const presetIndex = (size) =>
    presets.findIndex((p) => p.width === size.width && p.height === size.height);

  const updateButton = () => {
    if (!btn) return;
    const idx = presetIndex(current);
    const label = idx >= 0 ? presets[idx].name : `${current.width}×${current.height}`;
    const where = isRightAnchored ? "ліворуч" : "праворуч";
    btn.title = `Розмір вікна: ${label}. Клік: наступний розмір. Або тягніть кутик унизу ${where}.`;
  };

  const applySize = async (size) => {
    try {
      if (popoverId) {
        await Promise.all([
          OBR.popover.setWidth(popoverId, size.width),
          OBR.popover.setHeight(popoverId, size.height),
        ]);
      } else {
        await Promise.all([OBR.action.setWidth(size.width), OBR.action.setHeight(size.height)]);
      }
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
  };

  const saved = loadSavedWindowSize(config);
  if (saved) await applySize(saved);
  updateButton();

  btn?.addEventListener("click", async () => {
    const idx = presetIndex(current);
    const next = presets[(idx + 1) % presets.length];
    if (await applySize(next)) {
      saveWindowSize(storageKey, next);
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
      width: clamp(drag.width + dirX * (e.screenX - drag.x), min.width, max.width),
      height: clamp(drag.height + dirY * (e.screenY - drag.y), min.height, max.height),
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
      saveWindowSize(storageKey, wanted);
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
    if (await applySize(defaultSize)) saveWindowSize(storageKey, null);
  });
}
