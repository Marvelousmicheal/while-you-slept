import { extname, resolve, sep } from "node:path";

const IMAGE_TYPES: Readonly<Record<string, string>> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

export function imageContentType(path: string): string | undefined {
  return IMAGE_TYPES[extname(path).toLowerCase()];
}

export function isImageFile(name: string): boolean {
  return !name.startsWith(".") && imageContentType(name) !== undefined;
}

export function resolveInside(root: string, relative: string): string | undefined {
  if (relative.includes("\0")) return undefined;
  const base = resolve(root);
  const target = resolve(base, relative);
  return target.startsWith(base + sep) ? target : undefined;
}

/** Rejects bad escapes, other file types and any path that climbs out of the screenshots folder. */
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
