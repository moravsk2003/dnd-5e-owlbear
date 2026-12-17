import OBR from "./obr-sdk.js";

// Where the extension is published: its images load for every player, with or without the GM's server
const PAGES_BASE = "https://moravsk2003.github.io/dnd-5e-owlbear/";
const LOCAL_HOST = /^(localhost|127\.0\.0\.1|\[::1\])$/i;

/**
 * Picture for a token whose sheet has no image. It must load on every player's computer,
 * so it never points at "localhost" (that would be each player's own computer).
 */
export function defaultTokenUrl(kind, publicBase = "") {
  const file = `media/token-${kind === "pc" ? "pc" : "npc"}.png`;
  const ext = new URL("./", window.location.href);
  if (ext.protocol === "https:" && !LOCAL_HOST.test(ext.hostname)) return `${ext.href}${file}`;
  if (/^https:\/\//i.test(publicBase || "")) return `${publicBase.replace(/\/$/, "")}/${file}`;
  return `${PAGES_BASE}${file}`;
}

// Initials badges placed by a player or from GitHub Pages pointed at a site without the server
const BROKEN_BADGE = /^https?:\/\/[^/]+\.github\.io\/.*api\/badge\.png/i;

// Addresses this server may have had before: any quick tunnel or the local one
const OWN_IMAGE_URL =
  /^https?:\/\/(?:[a-z0-9-]+\.trycloudflare\.com|[a-z0-9.-]+\.lhr\.life|localhost(?::\d+)?|127\.0\.0\.1(?::\d+)?)(\/(?:assets\/|adventures\/|media\/|api\/badge\.png).*)$/i;

/**
 * The free tunnel gets a new address on every start, which breaks images placed earlier.
 * Points the images of this server in the open scene to the current public address.
 */
export async function relinkSceneImages(publicBaseUrl) {
  if (!OBR.isAvailable || !publicBaseUrl) return 0;
  try {
    if (!(await OBR.scene.isReady())) return 0;
    const base = publicBaseUrl.replace(/\/$/, "");
    const currentUrl = (item) => {
      const path = item.image?.url?.match(OWN_IMAGE_URL)?.[1];
      return path ? `${base}${path}` : null;
    };
    const items = await OBR.scene.items.getItems((item) => item.type === "IMAGE");
    const stale = items.filter((item) => currentUrl(item) && currentUrl(item) !== item.image.url);
    if (stale.length === 0) return 0;
    await OBR.scene.items.updateItems(
      stale.map((item) => item.id),
      (drafts) => {
        for (const item of drafts) item.image.url = currentUrl(item);
      }
    );
    return stale.length;
  } catch (err) {
    console.warn("relinkSceneImages skipped:", err);
    return 0;
  }
}

/** Replaces token images that can never load (old initials badges on GitHub Pages) with the default picture. */
export async function repairBrokenTokenImages(publicBase = "") {
  if (!OBR.isAvailable) return 0;
  try {
    if (!(await OBR.scene.isReady())) return 0;
    const items = await OBR.scene.items.getItems(
      (item) => item.type === "IMAGE" && BROKEN_BADGE.test(item.image?.url || "")
    );
    if (items.length === 0) return 0;
    await OBR.scene.items.updateItems(
      items.map((item) => item.id),
      (drafts) => {
        for (const item of drafts) {
          const kind = item.metadata?.["ua.dnd.hub/sheetKind"] === "pc" ? "pc" : "npc";
          item.image.url = defaultTokenUrl(kind, publicBase);
          item.image.mime = "image/png";
        }
      }
    );
    return items.length;
  } catch (err) {
    console.warn("repairBrokenTokenImages skipped:", err);
    return 0;
  }
}
