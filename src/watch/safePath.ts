import { extname, resolve, sep } from "node:path";

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

/** The content type of a screenshot file, or undefined when it is not an image we serve. */
export function imageContentType(path: string): string | undefined {
  return IMAGE_TYPES[extname(path).toLowerCase()];
}

/** True when `name` is a screenshot file name the gallery should list. */
export function isImageFile(name: string): boolean {
  return !name.startsWith(".") && imageContentType(name) !== undefined;
}

/** Resolves `relative` under `root`; undefined when the result would leave `root`. */
export function resolveInside(root: string, relative: string): string | undefined {
  if (relative.includes("\0")) return undefined;
  const base = resolve(root);
  const target = resolve(base, relative);
  return target.startsWith(base + sep) ? target : undefined;
}

/**
 * Maps the part of a URL after `/screenshots/` to an image file inside the run's screenshots folder.
 * Rejects bad escapes, other file types and any path that climbs out of the folder.
 */
export function screenshotPath(screenshotsDir: string, urlPath: string): string | undefined {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return undefined;
  }
  if (!imageContentType(decoded)) return undefined;
  return resolveInside(screenshotsDir, decoded);
}
