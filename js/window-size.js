import OBR from "./obr-sdk.js";

/**
 * Lets everyone resize the extension window by dragging the corner grip.
 * Owlbear keeps the window next to its button: an extension may change the
 * window's size, but not its position.
 */

const SIZE_KEY = "ua_dnd_hub_window_size_v1";
const DEFAULT_SIZE = { width: 440, height: 680 }; // as in manifest.json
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
    if (size) localStorage.setItem(SIZE_KEY, JSON.stringify(size));
    else localStorage.removeItem(SIZE_KEY);
  } catch {
    // ignore
  }
}

async function applySize({ width, height }) {
  await Promise.all([OBR.action.setWidth(width), OBR.action.setHeight(height)]);
}

export async function setupWindowResize() {
  const grip = document.getElementById("resize-grip");
  if (!OBR.isAvailable || !OBR.action?.setWidth || !grip) {
    if (grip) grip.style.display = "none";
    return;
  }

  const saved = loadSize();
  if (saved) {
    try {
      await applySize(saved);
    } catch (err) {
      console.warn("Window size restore skipped:", err);
    }
  }

  let drag = null;
  let frame = 0;
  let wanted = null;

  const flush = () => {
    frame = 0;
    if (wanted) applySize(wanted).catch(() => {});
  };

  grip.addEventListener("pointerdown", async (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    grip.setPointerCapture(e.pointerId);
    const [w, h] = await Promise.all([OBR.action.getWidth(), OBR.action.getHeight()]);
    // Screen coordinates: the window grows under the pointer, so its own coordinates shift
    drag = {
      x: e.screenX,
      y: e.screenY,
      width: w || window.innerWidth || DEFAULT_SIZE.width,
      height: h || window.innerHeight || DEFAULT_SIZE.height,
    };
    document.body.classList.add("is-resizing");
  });

  grip.addEventListener("pointermove", (e) => {
    if (!drag) return;
    wanted = {
      width: clamp(drag.width + (e.screenX - drag.x), MIN.width, MAX.width),
      height: clamp(drag.height + (e.screenY - drag.y), MIN.height, MAX.height),
    };
    if (!frame) frame = requestAnimationFrame(flush);
  });

  const stop = () => {
    if (!drag) return;
    drag = null;
    document.body.classList.remove("is-resizing");
    if (wanted) {
      saveSize(wanted);
      applySize(wanted).catch(() => {});
      wanted = null;
    }
  };
  grip.addEventListener("pointerup", stop);
  grip.addEventListener("pointercancel", stop);
  grip.addEventListener("lostpointercapture", stop);

  grip.addEventListener("dblclick", () => {
    saveSize(null);
    applySize(DEFAULT_SIZE).catch(() => {});
  });
}
