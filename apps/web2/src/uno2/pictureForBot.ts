/**
 * A picture the bot's eyes can read: the vision model takes PNG, JPEG, GIF and
 * WebP up to a size. Anything else this browser can open (BMP, AVIF, a huge
 * screenshot) is redrawn; what it can't open (HEIC) goes as it is.
 *
 * @module uno2/pictureForBot
 */
/** The bot service refuses pictures over 8 MB; a little under it. */
export const MAX_PICTURE_BYTES = 7_500_000;
const MAX_SIDE = 4_096;
const READABLE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

const baseType = (file: File) => file.type.toLowerCase().split(";")[0]?.trim() ?? "";

export function needsRedraw(file: File): boolean {
  if (file.size > MAX_PICTURE_BYTES) return true;
  const type = baseType(file);
  if (READABLE.has(type)) return false;
  // No type given: the name says it.
  return !(type === "" && /\.(?:png|jpe?g|gif|webp)$/i.test(file.name));
}

export type Redraw = (file: File, maxSide: number) => Promise<Blob | null>;

const redrawInBrowser: Redraw = async (file, maxSide) => {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.round(bitmap.width * scale));
    canvas.height = Math.max(1, Math.round(bitmap.height * scale));
    const context = canvas.getContext("2d");
    if (!context) return null;
    // A see-through picture on white, not black.
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.9));
  } finally {
    bitmap.close();
  }
};

export async function pictureForBot(file: File, redraw: Redraw = redrawInBrowser): Promise<File> {
  if (!needsRedraw(file)) return file;
  try {
    const drawn = await redraw(file, MAX_SIDE);
    if (!drawn || drawn.size === 0 || drawn.size > MAX_PICTURE_BYTES) return file;
    const name = `${file.name.replace(/\.[^.]*$/, "") || "image"}.jpg`;
    return new File([drawn], name, { type: "image/jpeg" });
  } catch {
    return file;
  }
}
