import OBR, { buildShape } from "./obr-sdk.js";
import { packTextsBundle, textChecksum, unpackTextsBundle } from "./text-zip.js";

const NS = "ua.dnd.hub";
const TEXTS_STORAGE_PREFIX = "ua_dnd_hub_texts_v1:";
const CHANNEL_TEXTS_REQ = `${NS}/texts-req`;
const CHANNEL_TEXTS_PUT = `${NS}/texts-put`;
export const VAULT_KEY = `${NS}/textVault`;
export const VAULT_CHARS_KEY = `${NS}/charTexts`;
export const TOKEN_TEXT_KEY = `${NS}/charText`;
const SHEET_ID_KEY = `${NS}/sheetId`;

const CHUNK_SIZE = 3000;
const CHUNK_TTL_MS = 30000;
const REQ_THROTTLE_MS = 4000;
const REPLY_THROTTLE_MS = 1500;
const SERVER_PULL_THROTTLE_MS = 10000;
const VAULT_DEBOUNCE_MS = 800;
const SCENE_READ_DEBOUNCE_MS = 350;

function makeMsgId() {
  if (globalThis.crypto?.randomUUID) return crypto.randomUUID().slice(0, 12);
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

async function roomHashHex(roomId) {
  if (!roomId || !globalThis.crypto?.subtle) return "";
  const data = new TextEncoder().encode(String(roomId));
  const buf = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(buf)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, 24);
}

function normalizeTexts(raw = {}) {
  return {
    spells: String(raw.spells ?? ""),
    inventory: String(raw.inventory ?? ""),
    notes: String(raw.notes ?? ""),
  };
}

function computeBundleHash(texts) {
  const { spells, inventory, notes } = normalizeTexts(texts);
  if (!spells && !inventory && !notes) return "";
  return textChecksum(JSON.stringify({ s: spells, i: inventory, n: notes }));
}

function splitChunks(str, size = CHUNK_SIZE) {
  if (!str) return [""];
  const out = [];
  for (let i = 0; i < str.length; i += size) out.push(str.slice(i, i + size));
  return out;
}

/**
 * 4-layer character text sync manager:
 *  1) localStorage cache per room (instant open, works offline)
 *  2) OBR.broadcast peer-sync (compressed via text-zip, chunked)
 *  3) GM's local server.py HTTP fallback (room-scoped X-Room-Token)
 *  4) Owlbear Scene Vault mirror (visible 1x1 invisible locked shape, works even when GM is offline
 *     and a player joins from a brand-new device; offline player edits mirror onto their own token)
 */
export class TextSyncManager {
  constructor() {
    this.roomId = null;
    this.roomHash = "";
    this.isGM = false;
    this.passive = false;
    this.publicAssetBase = "";
    this.textToken = "";

    this.entries = new Map(); // charId -> { spells, inventory, notes, tv, th }
    this.chunkBuffers = new Map(); // msgId -> { charId, tv, th, total, parts: Map, at }
    this.loadingIds = new Set();

    this.lastReqAt = new Map(); // charId -> ms
    this.lastReplyAt = new Map(); // charId -> ms
    this.lastServerPullAt = 0;
    this.lastVaultSig = "";
    this.vaultWriteTimer = null;
    this.vaultWriting = false;
    this.sceneReadTimer = null;
    this.pendingReqTimer = null;
    this.pendingReqIds = new Set();

    this.listeners = new Set();
    this.getCharacters = () => ({});
    this._wiredObr = false;
    this._initialized = false;
    this._lastServerKey = "";
  }

  _storageKey() {
    return `${TEXTS_STORAGE_PREFIX}${this.roomId || "default"}`;
  }

  _loadLocal() {
    try {
      const raw = localStorage.getItem(this._storageKey());
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return;
      for (const [id, item] of Object.entries(parsed)) {
        if (!item || typeof item !== "object") continue;
        const { spells, inventory, notes } = normalizeTexts(item);
        const tv = Number(item.tv) || 0;
        const th = typeof item.th === "string" ? item.th : computeBundleHash({ spells, inventory, notes });
        this.entries.set(id, { spells, inventory, notes, tv, th });
      }
    } catch (err) {
      console.warn("Failed to load local text cache:", err);
    }
  }

  _persistLocal() {
    try {
      const obj = {};
      for (const [id, entry] of this.entries.entries()) {
        obj[id] = entry;
      }
      localStorage.setItem(this._storageKey(), JSON.stringify(obj));
    } catch (err) {
      console.warn("Failed to save local text cache:", err);
    }
  }

  _notify(charId, entry) {
    this.listeners.forEach((cb) => {
      try {
        cb(charId, entry);
      } catch (err) {
        console.warn("textSync listener error:", err);
      }
    });
  }

  async init({ roomId = null, isGM = false, passive = false, onUpdate = null, getCharacters = null } = {}) {
    if (onUpdate) this.listeners.add(onUpdate);
    if (getCharacters) this.getCharacters = getCharacters;
    this.roomId = roomId || null;
    this.isGM = Boolean(isGM);
    this.passive = Boolean(passive);

    if (!this._initialized) {
      this._initialized = true;
      this._loadLocal();
    }

    if (this.roomId) {
      try {
        this.roomHash = await roomHashHex(this.roomId);
      } catch {
        this.roomHash = "";
      }
    }

    if (OBR.isAvailable && !this._wiredObr) {
      this._wiredObr = true;

      try {
        OBR.broadcast.onMessage(CHANNEL_TEXTS_REQ, (event) => {
          this._onTextsReq(event?.data);
        });
        OBR.broadcast.onMessage(CHANNEL_TEXTS_PUT, (event) => {
          this._onTextsPut(event?.data);
        });
      } catch (err) {
        console.warn("textSync broadcast wiring skipped:", err);
      }

      if (OBR.scene?.onReadyChange) {
        OBR.scene.onReadyChange((ready) => {
          if (!ready) return;
          this.lastVaultSig = "";
          this._onSceneReady();
        });
      }

      if (OBR.scene?.items?.onChange) {
        OBR.scene.items.onChange(() => {
          clearTimeout(this.sceneReadTimer);
          this.sceneReadTimer = setTimeout(() => {
            this.readFromScene(this.getCharacters()).catch(() => {});
          }, SCENE_READ_DEBOUNCE_MS);
        });
      }

      // Initial read if a scene is already open
      this._onSceneReady();
    }
  }

  async _onSceneReady() {
    try {
      if (!OBR.isAvailable || !(await OBR.scene.isReady())) return;
      const chars = this.getCharacters() || {};
      await this.readFromScene(chars);
      if (this.isGM && !this.passive) {
        this.scheduleSceneVault(chars);
      }
    } catch {
      // ignore if scene is not ready
    }
  }

  setContext({ isGM, passive, publicAssetBase, textToken } = {}) {
    if (isGM !== undefined) this.isGM = Boolean(isGM);
    if (passive !== undefined) this.passive = Boolean(passive);
    if (typeof publicAssetBase === "string") {
      this.publicAssetBase = publicAssetBase.trim().replace(/\/+$/, "");
    }
    if (typeof textToken === "string") {
      this.textToken = textToken.trim();
    }
    const serverKey = this.publicAssetBase && this.textToken ? `${this.publicAssetBase}|${this.textToken}` : "";
    if (serverKey && serverKey !== this._lastServerKey) {
      this._lastServerKey = serverKey;
      this.pullFromServer({ force: true }).catch(() => {});
    }
  }

  get(charId) {
    return this.entries.get(charId) || null;
  }

  isMissing(charId, expectedTv, expectedTh) {
    const tv = Number(expectedTv) || 0;
    const th = String(expectedTh || "");
    if (!(tv > 0 && th)) return false;
    const cur = this.entries.get(charId);
    if (!cur) return true;
    if (cur.tv < tv) return true;
    if (cur.tv === tv && cur.th !== th) return true;
    return false;
  }

  ingest(charId, raw = {}, { persist = true, notify = false } = {}) {
    if (!charId) return false;
    const { spells, inventory, notes } = normalizeTexts(raw);
    const hasText = Boolean(spells || inventory || notes);
    const tv = Number(raw.tv) || 0;
    const th = typeof raw.th === "string" && raw.th ? raw.th : computeBundleHash({ spells, inventory, notes });
    const cur = this.entries.get(charId);

    let accept = false;
    if (!cur) {
      accept = true;
    } else if (tv > cur.tv) {
      accept = true;
    } else if (tv === cur.tv && th !== cur.th && hasText) {
      accept = true;
    } else if (cur.tv === 0 && tv === 0 && hasText && !(cur.spells || cur.inventory || cur.notes)) {
      accept = true;
    }

    if (!accept) {
      if (cur && tv > 0 && cur.tv >= tv && cur.th === th) {
        this.loadingIds.delete(charId);
      }
      return false;
    }

    const next = { spells, inventory, notes, tv, th };
    this.entries.set(charId, next);
    this.loadingIds.delete(charId);
    if (persist) this._persistLocal();
    if (notify) this._notify(charId, next);
    return true;
  }

  saveLocalAndSync(charId, texts, { tv, tokenId = null, canWriteToken = true, broadcast = true, server = true } = {}) {
    const clean = normalizeTexts(texts);
    const { th, z } = packTextsBundle(clean);
    const cur = this.entries.get(charId);
    const nextTv = Math.max(Number(tv) || Date.now(), (cur?.tv || 0) + 1);
    const entry = { ...clean, tv: nextTv, th };
    this.entries.set(charId, entry);
    this.loadingIds.delete(charId);
    this._persistLocal();

    if (broadcast && OBR.isAvailable) {
      this._broadcastPut(charId, nextTv, th, z).catch((err) => {
        console.warn("textSync broadcast put failed:", err);
      });
    }

    if (server && this.publicAssetBase && this.textToken && this.roomHash) {
      this._pushToServer(charId, entry).catch((err) => {
        console.warn("textSync HTTP push skipped:", err?.message || err);
      });
    }

    if (this.isGM && !this.passive) {
      this.scheduleSceneVault(this.getCharacters());
    } else if (tokenId && canWriteToken && OBR.isAvailable && !this.passive) {
      this.mirrorToOwnToken(tokenId, charId, { tv: nextTv, th, z }).catch(() => {});
    }

    return { tv: nextTv, th };
  }

  async _broadcastPut(charId, tv, th, z) {
    if (!OBR.isAvailable) return;
    const msgId = makeMsgId();
    const parts = splitChunks(z, CHUNK_SIZE);
    const total = parts.length;
    for (let idx = 0; idx < total; idx++) {
      await OBR.broadcast.sendMessage(
        CHANNEL_TEXTS_PUT,
        { msgId, charId, tv, th, idx, total, part: parts[idx] },
        { destination: "REMOTE" }
      );
    }
  }

  _pruneChunkBuffers() {
    const now = Date.now();
    for (const [id, buf] of this.chunkBuffers.entries()) {
      if (now - buf.at > CHUNK_TTL_MS) this.chunkBuffers.delete(id);
    }
  }

  _onTextsPut(data) {
    if (!data || !data.charId || !data.msgId) return;
    this._pruneChunkBuffers();
    const total = Math.max(1, Number(data.total) || 1);
    const idx = Math.max(0, Number(data.idx) || 0);
    if (idx >= total || total > 200) return;

    let buf = this.chunkBuffers.get(data.msgId);
    if (!buf) {
      buf = {
        charId: String(data.charId),
        tv: Number(data.tv) || 0,
        th: String(data.th || ""),
        total,
        parts: new Map(),
        at: Date.now(),
      };
      this.chunkBuffers.set(data.msgId, buf);
    }
    buf.parts.set(idx, String(data.part ?? ""));
    buf.at = Date.now();

    if (buf.parts.size < buf.total) return;
    this.chunkBuffers.delete(data.msgId);

    let z = "";
    for (let i = 0; i < buf.total; i++) z += buf.parts.get(i) ?? "";

    try {
      const texts = unpackTextsBundle(z);
      const updated = this.ingest(buf.charId, { ...texts, tv: buf.tv, th: buf.th }, { persist: true, notify: true });
      if (updated && this.isGM && !this.passive) {
        this.scheduleSceneVault(this.getCharacters());
      }
    } catch (err) {
      console.warn("Failed to unpack broadcasted character texts:", err);
    }
  }

  _onTextsReq(data) {
    if (this.passive) return;
    const ids = Array.isArray(data?.ids) ? data.ids : [];
    if (!ids.length) return;
    const now = Date.now();
    const toSend = [];
    for (const rawId of ids) {
      const id = String(rawId || "");
      const entry = this.entries.get(id);
      if (!entry || !entry.tv) continue;
      if (now - (this.lastReplyAt.get(id) || 0) < REPLY_THROTTLE_MS) continue;
      this.lastReplyAt.set(id, now);
      toSend.push([id, entry]);
    }
    if (!toSend.length) return;

    const sendAll = () => {
      for (const [id, entry] of toSend) {
        try {
          const { z, th } = packTextsBundle(entry);
          this._broadcastPut(id, entry.tv, th || entry.th, z).catch(() => {});
        } catch (err) {
          console.warn("Failed to pack texts for reply:", err);
        }
      }
    };

    if (this.isGM) {
      sendAll();
    } else {
      setTimeout(sendAll, 120 + Math.floor(Math.random() * 180));
    }
  }

  ensureSynced(charactersMap = {}) {
    const missing = [];
    for (const [id, c] of Object.entries(charactersMap || {})) {
      if (!c) continue;
      const tv = c._tv ?? c.textsUpdatedAt ?? 0;
      const th = c._th ?? "";
      if (this.isMissing(id, tv, th)) {
        missing.push(id);
        this.loadingIds.add(id);
      } else {
        this.loadingIds.delete(id);
      }
    }
    if (!missing.length) return;

    // 1) Try reading Scene Vault / hero tokens
    this.readFromScene(charactersMap).catch(() => {});

    // 2) Try GM server HTTP fallback (throttled)
    if (this.publicAssetBase && this.textToken && this.roomHash) {
      this.pullFromServer().catch(() => {});
    }

    // 3) Queue debounced broadcast request for peers
    if (OBR.isAvailable) {
      for (const id of missing) this.pendingReqIds.add(id);
      clearTimeout(this.pendingReqTimer);
      this.pendingReqTimer = setTimeout(() => this._flushBroadcastReq(), 300);
    }
  }

  async _flushBroadcastReq() {
    const now = Date.now();
    const chars = this.getCharacters() || {};
    const ids = [];
    for (const id of this.pendingReqIds) {
      const c = chars[id];
      if (!c || !this.isMissing(id, c._tv ?? c.textsUpdatedAt ?? 0, c._th ?? "")) continue;
      if (now - (this.lastReqAt.get(id) || 0) < REQ_THROTTLE_MS) continue;
      this.lastReqAt.set(id, now);
      ids.push(id);
    }
    this.pendingReqIds.clear();
    if (!ids.length || !OBR.isAvailable) return;
    try {
      await OBR.broadcast.sendMessage(CHANNEL_TEXTS_REQ, { ids }, { destination: "REMOTE" });
    } catch (err) {
      console.warn("textSync broadcast req failed:", err);
    }
  }

  async pullFromServer({ force = false } = {}) {
    if (!this.publicAssetBase || !this.textToken || !this.roomHash) return false;
    const now = Date.now();
    if (!force && now - this.lastServerPullAt < SERVER_PULL_THROTTLE_MS) return false;
    this.lastServerPullAt = now;

    try {
      const resp = await fetch(`${this.publicAssetBase}/api/room-texts/${this.roomHash}`, {
        headers: { "X-Room-Token": this.textToken },
      });
      if (!resp.ok) return false;
      const res = await resp.json();
      if (!res?.ok || !res.texts || typeof res.texts !== "object") return false;
      let changed = false;
      for (const [charId, item] of Object.entries(res.texts)) {
        if (!item || typeof item !== "object") continue;
        if (this.ingest(charId, item, { persist: true, notify: true })) changed = true;
      }
      if (changed && this.isGM && !this.passive) {
        this.scheduleSceneVault(this.getCharacters());
      }
      return changed;
    } catch {
      return false;
    }
  }

  async _pushToServer(charId, entry) {
    if (!this.publicAssetBase || !this.textToken || !this.roomHash) return false;
    const resp = await fetch(
      `${this.publicAssetBase}/api/room-texts/${this.roomHash}/${encodeURIComponent(charId)}`,
      {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
          "X-Room-Token": this.textToken,
        },
        body: JSON.stringify({
          spells: entry.spells,
          inventory: entry.inventory,
          notes: entry.notes,
          tv: entry.tv,
          th: entry.th,
        }),
      }
    );
    return resp.ok;
  }

  async readFromScene(charactersMap = {}) {
    if (!OBR.isAvailable) return false;
    try {
      if (!(await OBR.scene.isReady())) return false;
      const items = await OBR.scene.items.getItems(
        (it) => Boolean(it?.metadata?.[VAULT_KEY] || it?.metadata?.[TOKEN_TEXT_KEY])
      );
      if (!items.length) return false;

      const byTokenId = new Map();
      for (const [cid, c] of Object.entries(charactersMap || {})) {
        if (c?.tokenId) byTokenId.set(c.tokenId, cid);
      }

      let updatedAny = false;
      const tryApply = (charId, bundle) => {
        if (!charId || !bundle || typeof bundle !== "object") return;
        const tv = Number(bundle.tv) || 0;
        const th = String(bundle.th || "");
        const cur = this.entries.get(charId);
        if (cur && tv < cur.tv) return;
        if (cur && tv === cur.tv && th === cur.th) {
          this.loadingIds.delete(charId);
          return;
        }
        try {
          const texts = unpackTextsBundle(bundle.z || "");
          if (this.ingest(charId, { ...texts, tv, th }, { persist: true, notify: true })) {
            updatedAny = true;
          }
        } catch (err) {
          console.warn(`Failed to unpack scene text for ${charId}:`, err);
        }
      };

      for (const it of items) {
        const meta = it.metadata || {};
        if (meta[VAULT_KEY] && meta[VAULT_CHARS_KEY] && typeof meta[VAULT_CHARS_KEY] === "object") {
          for (const [cid, bundle] of Object.entries(meta[VAULT_CHARS_KEY])) {
            tryApply(cid, bundle);
          }
        }
        if (meta[TOKEN_TEXT_KEY]) {
          const cid = meta[SHEET_ID_KEY] || byTokenId.get(it.id);
          if (cid) tryApply(String(cid), meta[TOKEN_TEXT_KEY]);
        }
      }

      if (updatedAny && this.isGM && !this.passive) {
        this.scheduleSceneVault(charactersMap);
      }
      return updatedAny;
    } catch {
      return false;
    }
  }

  scheduleSceneVault(charactersMap = null) {
    if (!this.isGM || this.passive || !OBR.isAvailable) return;
    clearTimeout(this.vaultWriteTimer);
    this.vaultWriteTimer = setTimeout(() => {
      this.syncSceneVault(charactersMap || this.getCharacters()).catch((err) => {
        console.warn("syncSceneVault skipped:", err);
      });
    }, VAULT_DEBOUNCE_MS);
  }

  async syncSceneVault(charactersMap = {}) {
    if (!this.isGM || this.passive || !OBR.isAvailable || this.vaultWriting) return false;
    this.vaultWriting = true;
    try {
      if (!(await OBR.scene.isReady())) return false;

      // Always merge any newer entries from the active scene vault & tokens BEFORE overwriting!
      const existingItems = await OBR.scene.items.getItems(
        (it) => Boolean(it?.metadata?.[VAULT_KEY] || it?.metadata?.[TOKEN_TEXT_KEY])
      );
      const vaults = existingItems.filter((it) => Boolean(it?.metadata?.[VAULT_KEY]));

      const byTokenId = new Map();
      for (const [cid, c] of Object.entries(charactersMap || {})) {
        if (c?.tokenId) byTokenId.set(c.tokenId, cid);
      }
      for (const it of existingItems) {
        const meta = it.metadata || {};
        const candidates = [];
        if (meta[VAULT_KEY] && meta[VAULT_CHARS_KEY] && typeof meta[VAULT_CHARS_KEY] === "object") {
          for (const [cid, bundle] of Object.entries(meta[VAULT_CHARS_KEY])) candidates.push([cid, bundle]);
        }
        if (meta[TOKEN_TEXT_KEY]) {
          const cid = meta[SHEET_ID_KEY] || byTokenId.get(it.id);
          if (cid) candidates.push([String(cid), meta[TOKEN_TEXT_KEY]]);
        }
        for (const [cid, bundle] of candidates) {
          if (!bundle || typeof bundle !== "object") continue;
          const tv = Number(bundle.tv) || 0;
          const th = String(bundle.th || "");
          const cur = this.entries.get(cid);
          if (cur && tv <= cur.tv) continue;
          try {
            const texts = unpackTextsBundle(bundle.z || "");
            this.ingest(cid, { ...texts, tv, th }, { persist: true, notify: true });
          } catch {
            // ignore corrupted entry
          }
        }
      }

      const charTexts = {};
      for (const [cid, c] of Object.entries(charactersMap || {})) {
        if (!c) continue;
        const cached = this.entries.get(cid);
        const source =
          cached || (c.spells || c.inventory || c.notes ? { spells: c.spells, inventory: c.inventory, notes: c.notes, tv: c.textsUpdatedAt || c.updatedAt || 1 } : null);
        if (!source) continue;
        const { th, z } = packTextsBundle(source);
        const tv = Number(source.tv) || 0;
        if (!z && !tv) continue;
        charTexts[cid] = { tv, th, z };
      }

      const sig = JSON.stringify(
        Object.entries(charTexts)
          .map(([k, v]) => [k, v.tv, v.th])
          .sort()
      );
      if (sig === this.lastVaultSig && vaults.length === 1) return true;

      if (vaults.length > 0) {
        const primary = vaults[0];
        await OBR.scene.items.updateItems([primary.id], (items) => {
          for (const it of items) {
            it.visible = true;
            it.locked = true;
            it.disableHit = true;
            it.metadata = {
              ...(it.metadata || {}),
              [VAULT_KEY]: 1,
              [VAULT_CHARS_KEY]: charTexts,
            };
          }
        });
        if (vaults.length > 1) {
          await OBR.scene.items.deleteItems(vaults.slice(1).map((v) => v.id));
        }
      } else {
        const vaultItem = buildShape()
          .shapeType("RECTANGLE")
          .width(1)
          .height(1)
          .position({ x: 0, y: 0 })
          .fillColor("#000000")
          .fillOpacity(0)
          .strokeColor("#000000")
          .strokeOpacity(0)
          .strokeWidth(0)
          .layer("DRAWING")
          .locked(true)
          .disableHit(true)
          .visible(true)
          .name("D&D 5e Data Vault")
          .metadata({
            [VAULT_KEY]: 1,
            [VAULT_CHARS_KEY]: charTexts,
          })
          .build();
        await OBR.scene.items.addItems([vaultItem]);
      }

      this.lastVaultSig = sig;
      return true;
    } finally {
      this.vaultWriting = false;
    }
  }

  async mirrorToOwnToken(tokenId, charId, { tv, th, z }) {
    if (!OBR.isAvailable || !tokenId) return;
    try {
      if (!(await OBR.scene.isReady())) return;
      await OBR.scene.items.updateItems([tokenId], (items) => {
        for (const it of items) {
          it.metadata = {
            ...(it.metadata || {}),
            [TOKEN_TEXT_KEY]: { tv, th, z },
            [SHEET_ID_KEY]: charId,
          };
        }
      });
    } catch {
      // Player may not have permission to edit token metadata; broadcast/localStorage still succeeded.
    }
  }

  deleteChar(charId) {
    if (this.entries.delete(charId)) {
      this._persistLocal();
    }
    this.loadingIds.delete(charId);
    if (this.isGM && !this.passive) {
      this.scheduleSceneVault(this.getCharacters());
    }
  }

  async clearRoom() {
    this.entries.clear();
    this.loadingIds.clear();
    this.lastVaultSig = "";
    try {
      localStorage.removeItem(this._storageKey());
    } catch {
      // ignore
    }
    if (this.isGM && !this.passive && OBR.isAvailable) {
      try {
        if (await OBR.scene.isReady()) {
          const vaults = await OBR.scene.items.getItems((it) => Boolean(it?.metadata?.[VAULT_KEY]));
          if (vaults.length > 0) {
            await OBR.scene.items.deleteItems(vaults.map((v) => v.id));
          }
        }
      } catch (err) {
        console.warn("Failed to remove Scene Vault on reset:", err);
      }
    }
  }
}

export const textSync = new TextSyncManager();
