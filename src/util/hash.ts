import { createHash } from "node:crypto";

export function stableId(...parts: readonly string[]): string {
  return createHash("sha1").update(parts.join("\u0000")).digest("hex").slice(0, 12);
}

export function pathSlug(path: string): string {
  const slug = path
    .replace(/^\/+|\/+$/g, "")
    .replace(/[^\w.-]+/g, "_")
    .slice(0, 80);
  return slug === "" ? "index" : slug;
}
