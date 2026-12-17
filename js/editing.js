/**
 * Keeps the user's input safe while the screen is redrawn.
 *
 * Every tab is rebuilt from scratch when data changes (for example, when somebody rolls dice).
 * Without this, text being typed would disappear and a click could miss its button.
 */

const AUTOSAVE_MS = 1000; // pause in typing after which the text is saved
const TYPING_MS = 15000; // a field edited this recently is not redrawn

export class SafeRenderer {
  /**
   * root: element whose content is rebuilt
   * draw: () => void, rebuilds the content
   * getContext: () => string, identifies what is open; fields are restored only within the same screen
   */
  constructor(root, draw, getContext) {
    this.root = root;
    this.draw = draw;
    this.getContext = getContext;
    this.context = null;
    this.dirtyField = null; // changed, but its "change" event has not fired yet
    this.editedField = null; // changed since it got focus
    this.lastInputAt = 0;
    this.pointerDown = false;
    this.drawing = false;
    this.drawTimer = null;
    this.saveTimer = null;
    this.needed = false;

    root.addEventListener("input", (e) => this._onInput(e));
    root.addEventListener("change", (e) => {
      if (e.target === this.dirtyField) this.dirtyField = null;
      if (e.target === this.editedField && !isTextField(e.target)) {
        this.editedField = null;
        this.schedule();
      }
    });
    root.addEventListener("focusout", () => {
      if (this.drawing) return;
      this.commit();
      this.editedField = null;
      this.schedule();
    });

    window.addEventListener("pointerdown", (e) => {
      // An open <select> list swallows the pointerup event
      this.pointerDown = !e.target.closest?.("select");
    }, true);
    const release = () => {
      this.pointerDown = false;
      this.schedule(); // runs after the click event
    };
    window.addEventListener("pointerup", release, true);
    window.addEventListener("pointercancel", release, true);
    window.addEventListener("blur", () => {
      this.pointerDown = false;
      this.commit();
    });
    window.addEventListener("pagehide", () => this.commit());
  }

  _onInput(e) {
    const field = e.target;
    this.dirtyField = field;
    this.editedField = field;
    this.lastInputAt = Date.now();
    clearTimeout(this.saveTimer);
    if (isTextField(field) && !field.dataset.keep) this.saveTimer = setTimeout(() => this.commit(), AUTOSAVE_MS);
  }

  /** Saves the field that is being edited, as if the user had left it. */
  commit() {
    clearTimeout(this.saveTimer);
    const field = this.dirtyField;
    this.dirtyField = null;
    if (field?.isConnected) field.dispatchEvent(new Event("change", { bubbles: true }));
  }

  /** Redraw soon, when it cannot get in the user's way. */
  request() {
    this.needed = true;
    this.schedule();
  }

  /** Checks again whether it is time to redraw. delay: how long the user may still be typing. */
  schedule(delay = 0) {
    clearTimeout(this.drawTimer);
    this.drawTimer = null;
    if (!this.needed) return;
    this.drawTimer = setTimeout(() => {
      this.drawTimer = null;
      if (this.pointerDown) return; // releasing the button schedules again
      const typing = this.editedField?.isConnected && document.activeElement === this.editedField;
      const wait = typing ? this.lastInputAt + TYPING_MS - Date.now() : 0;
      if (wait > 0) this.schedule(wait);
      else this.renderNow();
    }, delay);
  }

  /** Redraw at once: for the user's own actions, such as switching tabs. */
  renderNow() {
    if (this.drawing) return;
    clearTimeout(this.drawTimer);
    this.drawTimer = null;
    this.commit();
    this.needed = false;

    const context = this.getContext();
    const restore = context === this.context ? this._remember() : null;
    this.context = context;
    this.drawing = true;
    try {
      this.draw();
    } finally {
      this.drawing = false;
    }
    this.editedField = null;
    if (restore) restore();
    else this.root.scrollTop = 0;
  }

  _remember() {
    const scroll = this.root.scrollTop;
    const kept = this._fields("[data-keep]").map((el) => [fieldKey(el), el.value]);
    const heights = this._fields("textarea").filter((el) => el.style.height).map((el) => [fieldKey(el), el.style.height]);
    const active = this.root.contains(document.activeElement) ? document.activeElement : null;
    const focus = active && {
      key: fieldKey(active),
      scroll: active.scrollTop,
      selection: readSelection(active),
    };

    return () => {
      const byKey = new Map(this._fields("input, textarea, select, button, summary").map((el) => [fieldKey(el), el]));
      for (const [key, value] of kept) if (byKey.has(key)) byKey.get(key).value = value;
      for (const [key, height] of heights) if (byKey.has(key)) byKey.get(key).style.height = height;
      const target = focus && byKey.get(focus.key);
      if (target && document.activeElement !== target) {
        target.focus({ preventScroll: true });
        if (focus.selection) target.setSelectionRange(...focus.selection);
        target.scrollTop = focus.scroll;
      }
      this.root.scrollTop = scroll;
    };
  }

  _fields(selector) {
    return [...this.root.querySelectorAll(selector)];
  }
}

function isTextField(field) {
  return field?.tagName === "TEXTAREA" || (field?.tagName === "INPUT" && field.type === "text");
}

function readSelection(el) {
  try {
    return el.selectionStart === null || el.selectionStart === undefined ? null : [el.selectionStart, el.selectionEnd];
  } catch {
    return null;
  }
}

/** The same control gets the same key after a redraw: tag, id and data attributes, including the row it is in. */
function fieldKey(el) {
  const own = `${el.tagName}#${el.id}${JSON.stringify(el.dataset)}`;
  const row = el.parentElement?.closest("[data-entry-id], [data-atk-idx], [data-act-idx], [data-section]");
  return row ? `${JSON.stringify(row.dataset)}>${own}` : own;
}

/** Long texts grow with their content: one scrollbar (the page), not a tiny one inside the field. */
export function fitTextarea(ta) {
  if (!ta?.offsetParent) return; // hidden (closed section): fitted when shown
  ta.style.height = "auto";
  ta.style.height = `${ta.scrollHeight + 2}px`;
}

export function fitAllTextareas(root) {
  root?.querySelectorAll("textarea[data-autogrow]").forEach(fitTextarea);
}
