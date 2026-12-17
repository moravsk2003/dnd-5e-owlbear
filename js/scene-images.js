import OBR from "./obr-sdk.js";

// Addresses this server may have had before: any quick tunnel or the local one
const OWN_IMAGE_URL =
  /^https?:\/\/(?:[a-z0-9-]+\.trycloudflare\.com|[a-z0-9.-]+\.lhr\.life|localhost(?::\d+)?|127\.0\.0\.1(?::\d+)?)(\/(?:assets\/|adventures\/|api\/badge\.png).*)$/i;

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
