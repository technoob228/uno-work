/**
 * Pictures sent from this window, kept while it is open: the person's line
 * shows the picture the moment Send is pressed, before it is in Uno Drive.
 *
 * @module uno2/localPictures
 */
const MAX_PICTURES = 60;
const urls = new Map<string, string>();

/** `key` — the file's name while it is being saved, its path once it is. */
export function rememberLocalPicture(key: string, picture: Blob): void {
  if (typeof URL.createObjectURL !== "function") return;
  const previous = urls.get(key);
  if (previous) URL.revokeObjectURL(previous);
  urls.delete(key);
  urls.set(key, URL.createObjectURL(picture));
  if (urls.size <= MAX_PICTURES) return;
  const [oldest] = urls;
  if (!oldest) return;
  urls.delete(oldest[0]);
  URL.revokeObjectURL(oldest[1]);
}

export function localPictureUrl(key: string | null): string | null {
  return (key && urls.get(key)) || null;
}
