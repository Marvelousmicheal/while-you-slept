import { createHash } from "node:crypto";

/** A short, stable id from the given parts. */
export function stableId(...parts: readonly string[]): string {
  return createHash("sha1").update(parts.join("\u0000")).digest("hex").slice(0, 12);
}

/** A file-name-safe slug for a URL path (`/` becomes `index`). */
export function pathSlug(path: string): string {
  const slug = path
    .replace(/^\/+|\/+$/g, "")
    .replace(/[^\w.-]+/g, "_")
    .slice(0, 80);
  return slug === "" ? "index" : slug;
}
