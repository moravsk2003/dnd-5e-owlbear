import OBR, { buildImage, buildImageUpload, buildSceneUpload, buildShape } from "./obr-sdk.js";
import { rollFormula } from "./dice.js";
import { relinkSceneImages } from "./scene-images.js";
import { store, NS } from "./store.js";

const BRIDGE_URL_STORAGE = "ua_dnd_hub_bridge_url_v1";
const DEFAULT_WS_URL = "ws://localhost:8765/ws";

class BridgeClient {
  constructor() {
    this.ws = null;
    this.url = this.loadUrl();
    this.connected = false;
    this.enabled = false;
    this.retryDelay = 1000;
    this.retryTimer = null;
    this.statusListeners = new Set();
    this.replaced = false; // another tab took the bridge over: wait for the user, do not fight
    this.failedTries = 0; // connection attempts that never opened, since the last success
    this.publicBaseUrl = null;
    this._syncTimer = null;
    this._lastSyncHash = "";
    this._welcomed = false; // the server has told us what it keeps for this room
    this._hadData = false;
    this._subscribed = false;
  }

  loadUrl() {
    try {
      return localStorage.getItem(BRIDGE_URL_STORAGE) || DEFAULT_WS_URL;
    } catch {
      return DEFAULT_WS_URL;
    }
  }

  setUrl(nextUrl) {
    this.url = (nextUrl || DEFAULT_WS_URL).trim();
    try {
      localStorage.setItem(BRIDGE_URL_STORAGE, this.url);
    } catch {
      // ignore
    }
    if (this.enabled) {
      this.reconnect();
    }
  }

  get httpBase() {
    try {
      const u = new URL(this.url);
      u.protocol = u.protocol === "wss:" ? "https:" : "http:";
      u.pathname = u.pathname.replace(/\/ws\/?$/i, "").replace(/\/+$/, "");
      u.search = "";
      u.hash = "";
      return u.toString().replace(/\/+$/, "");
    } catch {
      return this.url.replace(/^ws/i, "http").replace(/\?.*$/, "").replace(/\/ws\/?$/i, "");
    }
  }

  get token() {
    try {
      return new URL(this.url).searchParams.get("token") || "";
    } catch {
      return "";
    }
  }

  fetch(path, init = {}) {
    const headers = new Headers(init.headers || {});
    if (this.token && !headers.has("X-Bridge-Token")) {
      headers.set("X-Bridge-Token", this.token);
    }
    return fetch(`${this.httpBase}${path}`, { ...init, headers });
  }

  /** A free tunnel address (GitHub Pages mode) changes whenever the tunnel restarts. */
  get viaTunnel() {
    try {
      return /(\.trycloudflare\.com|\.lhr\.life)$/i.test(new URL(this.url).hostname);
    } catch {
      return false;
    }
  }

  _status() {
    return {
      connected: this.connected,
      replaced: this.replaced,
      url: this.url,
      tunnelLost: !this.connected && this.viaTunnel && this.failedTries >= 3,
    };
  }

  onStatus(cb) {
    this.statusListeners.add(cb);
    cb(this._status());
    return () => this.statusListeners.delete(cb);
  }

  _emitStatus() {
    store.serverConnected = this.connected;
    this.statusListeners.forEach((cb) => cb(this._status()));
  }

  start() {
    if (this.enabled) return;
    this.enabled = true;
    this._connect();

    if (this._subscribed) return;
    this._subscribed = true;
    store.subscribe(() => this._scheduleStateSync());
    if (OBR.isAvailable && OBR.scene?.onReadyChange) {
      OBR.scene.onReadyChange((ready) => {
        this._send({ type: "event", event: "sceneReady", payload: { sceneReady: ready } });
        if (ready && this.enabled) relinkSceneImages(this.publicBaseUrl);
      });
    }
  }

  stop() {
    if (!this.enabled) return;
    this.enabled = false;
    this._dropSocket();
    this._emitStatus();
  }

  reconnect() {
    this._dropSocket();
    this.retryDelay = 1000;
    this._connect();
  }

  /** Forgets the current socket, so that its late events cannot start another connection. */
  _dropSocket() {
    clearTimeout(this.retryTimer);
    this.retryTimer = null;
    const ws = this.ws;
    this.ws = null;
    this.connected = false;
    this.replaced = false;
    this._welcomed = false;
    this._hadData = false;
    if (ws) {
      ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
      try {
        ws.close();
      } catch {
        // ignore
      }
    }
  }

  _scheduleRetry() {
    if (!this.enabled) return;
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => this._connect(), this.retryDelay);
    this.retryDelay = Math.min(5000, Math.round(this.retryDelay * 1.5));
  }

  _send(obj) {
    if (this.ws && this.ws.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  _scheduleStateSync() {
    if (!this._welcomed || !store.isGM) return;
    clearTimeout(this._syncTimer);
    this._syncTimer = setTimeout(() => this._pushState(), 2500);
  }

  _hasStateData(data) {
    if (!data || typeof data !== "object") return false;
    return (
      Object.keys(data.characters || {}).length > 0 ||
      Object.keys(data.npcs || {}).length > 0 ||
      Object.keys(data.handouts || {}).length > 0 ||
      Boolean(String(data.gmNotes || "").trim()) ||
      (data.combat?.entries?.length || 0) > 0
    );
  }

  _pushState() {
    clearTimeout(this._syncTimer);
    if (!this._welcomed || !store.isGM) return;
    const backup = store.exportBackup();
    const hasData = this._hasStateData(backup);
    if (hasData) this._hadData = true;
    if (!hasData && !this._hadData) return;

    const { exportedAt: _ignored, ...content } = backup;
    const hash = JSON.stringify(content);
    if (hash === this._lastSyncHash) return;
    this._lastSyncHash = hash;
    this._send({ type: "event", event: "stateSync", payload: backup });
  }

  _connect() {
    if (!this.enabled) return;
    let ws;
    try {
      ws = new WebSocket(this.url);
    } catch {
      this._emitStatus();
      this._scheduleRetry();
      return;
    }
    this.ws = ws;

    ws.onopen = async () => {
      this.connected = true;
      this.failedTries = 0;
      this.retryDelay = 1000;
      this._emitStatus();

      let sceneReady = false;
      if (OBR.isAvailable) {
        try {
          sceneReady = await OBR.scene.isReady();
        } catch {
          sceneReady = false;
        }
      }
      if (this.ws !== ws) return;
      const snap = store.getSnapshot();
      this._send({
        type: "hello",
        clientInfo: {
          role: snap.role,
          playerName: snap.playerName,
          roomId: snap.roomId,
          obrAvailable: snap.obrAvailable,
          sceneReady,
        },
      });
    };

    ws.onmessage = async (event) => {
      let msg;
      try {
        msg = JSON.parse(event.data);
      } catch {
        return;
      }
      if (msg.type === "welcome") await this._onWelcome(msg);
      else if (msg.type === "publicUrl") await this._onPublicUrl(msg.publicBaseUrl);
      else if (msg.type === "command") await this._handleCommand(msg);
    };

    ws.onclose = (event) => {
      if (!this.connected) this.failedTries += 1;
      this.ws = null;
      this.connected = false;
      this._welcomed = false;
      // 4000: another tab took over, 4001: a real room is already connected
      this.replaced = event.code === 4000 || event.code === 4001;
      this._emitStatus();
      if (!this.replaced) this._scheduleRetry();
    };
    // After onerror the browser always calls onclose, which reconnects
  }

  async _onWelcome({ publicBaseUrl, roomState }) {
    store.adoptServerState(roomState);
    this._welcomed = true;
    this._hadData = this._hasStateData(roomState) || this._hasStateData(store.exportBackup());
    this._lastSyncHash = "";
    this._pushState();
    await this._onPublicUrl(publicBaseUrl);
    await store.stripLegacy();
  }

  async _onPublicUrl(url) {
    this.publicBaseUrl = url || null;
    if (store.isGM && this.publicBaseUrl) await store.setPublicAssetBase(this.publicBaseUrl);
    await relinkSceneImages(this.publicBaseUrl);
  }

  async _requireScene() {
    if (!OBR.isAvailable) {
      throw new Error("Owlbear Rodeo SDK недоступний (відкрийте розширення всередині кімнати Owlbear).");
    }
    const ready = await OBR.scene.isReady();
    if (!ready) {
      throw new Error("У кімнаті Owlbear ще не відкрито жодної сцени. Створіть або відкрийте сцену.");
    }
  }

  async _handleCommand(msg) {
    const { id, action, payload = {} } = msg;
    try {
      const data = await this._dispatch(action, payload);
      this._send({ type: "response", id, ok: true, data });
    } catch (err) {
      this._send({
        type: "response",
        id,
        ok: false,
        error: err?.message || String(err),
      });
    }
  }

  async _dispatch(action, payload) {
    switch (action) {
      case "scene.get": {
        await this._requireScene();
        const [dpi, scale, items] = await Promise.all([
          OBR.scene.grid.getDpi(),
          OBR.scene.grid.getScale(),
          OBR.scene.items.getItems(),
        ]);
        return {
          grid: { dpi, scale },
          items: items
            .filter((it) => !it.metadata?.[`${NS}/textVault`])
            .map((it) => ({
            id: it.id,
            name: it.name,
            type: it.type,
            layer: it.layer,
            position: it.position,
            visible: it.visible,
            locked: it.locked,
            metadata: it.metadata || {},
          })),
        };
      }

      case "scene.addImage": {
        await this._requireScene();
        const sceneDpi = await OBR.scene.grid.getDpi();
        const layer = payload.layer || "CHARACTER";
        const width = Number(payload.width) || 512;
        const height = Number(payload.height) || 512;
        const mime = payload.mime || "image/png";

        let imageDpi = Number(payload.dpi);
        if (!imageDpi || imageDpi <= 0) {
          if (payload.widthCells) {
            imageDpi = width / Number(payload.widthCells);
          } else if (payload.heightCells) {
            imageDpi = height / Number(payload.heightCells);
          } else {
            imageDpi = layer === "MAP" ? Math.max(width / 20, 70) : width;
          }
        }

        const x =
          payload.gridX !== undefined && payload.gridX !== null
            ? Number(payload.gridX) * sceneDpi
            : Number(payload.x) || 0;
        const y =
          payload.gridY !== undefined && payload.gridY !== null
            ? Number(payload.gridY) * sceneDpi
            : Number(payload.y) || 0;

        const builder = buildImage(
          { url: payload.url, mime, width, height },
          { dpi: imageDpi, offset: { x: width / 2, y: height / 2 } }
        )
          .name(payload.name || "Об'єкт")
          .layer(layer)
          .position({ x, y })
          .visible(payload.visible !== false)
          .locked(payload.locked !== undefined ? Boolean(payload.locked) : layer === "MAP");

        if (payload.sheetId) {
          builder.metadata({ [`${NS}/sheetId`]: payload.sheetId });
        }

        const item = builder.build();
        await OBR.scene.items.addItems([item]);
        return {
          id: item.id,
          name: item.name,
          layer: item.layer,
          position: item.position,
        };
      }

      case "scene.uploadAsset": {
        if (!OBR.isAvailable) {
          throw new Error("Owlbear Rodeo SDK недоступний.");
        }
        const resp = await fetch(payload.url);
        if (!resp.ok) throw new Error(`Не вдалося завантажити файл ${payload.url}: HTTP ${resp.status}`);
        const blob = await resp.blob();
        const file = new File([blob], payload.fileName || "asset.png", {
          type: payload.mime || blob.type || "image/png",
        });
        const uploadBuilder = buildImageUpload(file).name(payload.name || file.name);
        if (payload.width && payload.height) {
          const w = Number(payload.width);
          const h = Number(payload.height);
          const dpi = Number(payload.dpi) || (payload.widthCells ? w / Number(payload.widthCells) : w);
          uploadBuilder.dpi(dpi).offset({ x: w / 2, y: h / 2 });
        }
        await OBR.assets.uploadImages([uploadBuilder.build()], payload.typeHint || "CHARACTER");
        return { uploaded: true, fileName: file.name };
      }

      case "scene.create": {
        if (!OBR.isAvailable) {
          throw new Error("Owlbear Rodeo SDK недоступний.");
        }
        const sceneName = payload.name || "Нова сцена";
        const sceneBuilder = buildSceneUpload()
          .name(sceneName)
          .gridType(payload.gridType || "SQUARE")
          .gridScale(payload.gridScale || "5ft")
          .fogFilled(Boolean(payload.fogFilled));

        if (payload.fogColor) {
          sceneBuilder.fogColor(String(payload.fogColor));
        }

        if (payload.baseMap && payload.baseMap.url) {
          const bm = payload.baseMap;
          const resp = await fetch(bm.url);
          if (!resp.ok) throw new Error(`Не вдалося завантажити карту ${bm.url}: HTTP ${resp.status}`);
          const blob = await resp.blob();
          const file = new File([blob], bm.fileName || "map.webp", {
            type: bm.mime || blob.type || "image/webp",
          });
          const w = Number(bm.width) || 1000;
          const h = Number(bm.height) || 1000;
          const mapDpi =
            Number(bm.dpi) ||
            (bm.widthCells ? w / Number(bm.widthCells) : Math.max(w / 20, 70));

          const baseMapUpload = buildImageUpload(file)
            .name(bm.name || file.name)
            .dpi(mapDpi)
            .offset({ x: w / 2, y: h / 2 })
            .locked(true)
            .build();

          sceneBuilder.baseMap(baseMapUpload);
        }

        await OBR.assets.uploadScenes([sceneBuilder.build()], Boolean(payload.disableShowScenes));
        return {
          created: true,
          name: sceneName,
          hasBaseMap: Boolean(payload.baseMap),
        };
      }

      case "scene.updateItems": {
        await this._requireScene();
        const ids = payload.ids || [];
        const patch = payload.patch || {};
        const sceneDpi = await OBR.scene.grid.getDpi();

        await OBR.scene.items.updateItems(ids, (items) => {
          for (const item of items) {
            if (patch.x !== undefined || patch.y !== undefined) {
              item.position = {
                x: patch.x !== undefined ? Number(patch.x) : item.position.x,
                y: patch.y !== undefined ? Number(patch.y) : item.position.y,
              };
            }
            if (patch.gridX !== undefined || patch.gridY !== undefined) {
              item.position = {
                x: patch.gridX !== undefined ? Number(patch.gridX) * sceneDpi : item.position.x,
                y: patch.gridY !== undefined ? Number(patch.gridY) * sceneDpi : item.position.y,
              };
            }
            if (patch.visible !== undefined) item.visible = Boolean(patch.visible);
            if (patch.locked !== undefined) item.locked = Boolean(patch.locked);
            if (patch.name !== undefined) item.name = String(patch.name);
            if (patch.layer !== undefined) item.layer = patch.layer;
            if (patch.metadata && typeof patch.metadata === "object") {
              item.metadata = { ...(item.metadata || {}), ...patch.metadata };
            }
          }
        });
        return { updated: ids.length };
      }

      case "scene.deleteItems": {
        await this._requireScene();
        const ids = payload.ids || [];
        await OBR.scene.items.deleteItems(ids);
        return { deleted: ids.length };
      }

      case "scene.fog": {
        await this._requireScene();
        if (payload.filled !== undefined) {
          await OBR.scene.fog.setFilled(Boolean(payload.filled));
        }
        if (payload.color) {
          await OBR.scene.fog.setColor(String(payload.color));
        }
        return { ok: true };
      }

      case "scene.fogZone": {
        await this._requireScene();
        const dpi = await OBR.scene.grid.getDpi();
        const shapeType = payload.shapeType || (payload.radiusCells ? "CIRCLE" : "RECTANGLE");
        const w =
          shapeType === "CIRCLE"
            ? Number(payload.radiusCells || 2) * 2 * dpi
            : Number(payload.widthCells || 4) * dpi;
        const h =
          shapeType === "CIRCLE"
            ? w
            : Number(payload.heightCells || payload.widthCells || 4) * dpi;
        const x =
          payload.gridX !== undefined && payload.gridX !== null
            ? Number(payload.gridX) * dpi
            : Number(payload.x) || 0;
        const y =
          payload.gridY !== undefined && payload.gridY !== null
            ? Number(payload.gridY) * dpi
            : Number(payload.y) || 0;

        const fogItem = buildShape()
          .shapeType(shapeType)
          .width(w)
          .height(h)
          .position({ x, y })
          .fillColor(payload.color || "#222222")
          .fillOpacity(payload.opacity !== undefined ? Number(payload.opacity) : 1)
          .strokeColor(payload.color || "#222222")
          .strokeOpacity(0)
          .strokeWidth(0)
          .layer("FOG")
          .name(payload.name || "Туман війни")
          .visible(payload.visible !== false)
          .build();

        await OBR.scene.items.addItems([fogItem]);
        return { id: fogItem.id, name: fogItem.name, layer: fogItem.layer };
      }

      case "scene.clearFogZones": {
        await this._requireScene();
        const fogItems = await OBR.scene.items.getItems((it) => it.layer === "FOG");
        if (fogItems.length > 0) {
          await OBR.scene.items.deleteItems(fogItems.map((it) => it.id));
        }
        return { deleted: fogItems.length };
      }

      case "scene.notify": {
        if (!OBR.isAvailable) return { shown: false, preview: true };
        await OBR.notification.show(payload.message || "", payload.variant || "INFO");
        return { shown: true };
      }

      case "room.say": {
        return await store.sayToRoom(payload.name, payload.text);
      }

      case "data.getAll": {
        return store.getSnapshot();
      }

      case "data.exportBackup": {
        return store.exportBackup();
      }

      case "data.upsertCharacter": {
        return await store.upsertCharacter(payload);
      }

      case "data.deleteCharacter": {
        await store.deleteCharacter(payload.id);
        return { deleted: payload.id };
      }

      case "data.upsertNpc": {
        return await store.upsertNpc(payload);
      }

      case "data.deleteNpc": {
        await store.deleteNpc(payload.id);
        return { deleted: payload.id };
      }

      case "data.combatAction": {
        return await this._handleCombatAction(payload);
      }

      case "data.importBackup": {
        return await store.importBackup(payload);
      }

      case "data.upsertHandout": {
        return await store.upsertHandout(payload);
      }

      case "data.showHandout": {
        return await store.broadcastHandout(payload.id || payload);
      }

      case "data.resetRoom": {
        return await store.resetRoom();
      }

      case "dice.roll": {
        const res = rollFormula(payload.formula || "1d20", {
          label: payload.label || "Кидок",
          roller: payload.roller || store.playerName || "ГМ",
          mode: payload.mode || "normal",
          secret: Boolean(payload.secret),
          minTotal: payload.minTotal ?? null,
        });
        const defTag = payload.defenseTag ? String(payload.defenseTag) : "";
        const defKind = payload.defenseKind ? String(payload.defenseKind) : "";
        if (defTag && defKind && res.total > 0) {
          res.defenseTag = defTag;
          res.defenseKind = defKind;
          if (defKind === "immune") res.effectiveTotal = 0;
          else if (defKind === "resist") res.effectiveTotal = Math.floor(res.total / 2);
          else if (defKind === "vuln") res.effectiveTotal = res.total * 2;
        }
        await store.recordRoll(res);
        return res;
      }

      default:
        throw new Error(`Невідома команда мосту: ${action}`);
    }
  }

  async _handleCombatAction(payload) {
    const act = payload.action || "set";

    switch (act) {
      case "set":
        return await store.mutateCombat((combat) => {
          const entries = payload.entries ?? combat.entries;
          const byIndex = payload.activeIndex !== undefined ? { activeIndex: payload.activeIndex, activeId: null } : {};
          return {
            round: payload.round ?? combat.round,
            active: payload.active ?? combat.active,
            activeId: payload.activeId ?? combat.activeId,
            ...byIndex,
            entries,
          };
        });

      case "clear":
        return await store.clearCombat();

      case "add": {
        if (payload.kind === "pc" && payload.refId) {
          const initiative = Number(payload.initiative ?? 10);
          return await store.putCharacterInCombat(payload.refId, Number.isFinite(initiative) ? initiative : 10, payload.tokenId);
        }
        return await store.addToCombat([payload]);
      }

      case "remove":
        return await store.removeFromCombat(payload.id);

      case "hp": {
        const value = Number(payload.delta !== undefined ? payload.delta : payload.hp);
        if (!Number.isFinite(value)) throw new Error("Потрібне число: 'delta' або 'hp'.");
        return await store.changeEntryHp(payload.id, payload.delta !== undefined ? { delta: value } : { hp: value });
      }

      case "next":
        return await store.stepTurn(1);

      case "prev":
        return await store.stepTurn(-1);

      default:
        throw new Error(`Невідома бойова дія: ${act}`);
    }
  }
}

export const bridge = new BridgeClient();
