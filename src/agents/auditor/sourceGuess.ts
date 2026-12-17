import { readdirSync, readFileSync, statSync, existsSync } from "node:fs";
import { basename, join, relative } from "node:path";
import { load } from "cheerio";
import type { SourceGuess } from "../../ledger/schema.js";

export interface SourceFile {
  /** Path relative to the target folder. */
  path: string;
  text: string;
}

export interface GuessTokens {
  /** Ids and class names: a hit is strong evidence. */
  strong: string[];
  /** Visible text and attribute values: a hit is weak evidence. */
  weak: string[];
}

const SOURCE_EXT = /\.(tsx?|jsx?|mdx?|html|vue|svelte|astro|s?css|json)$/;
const SKIP_DIRS = new Set(["node_modules", "build", "out", "dist", ".next", ".git", "coverage"]);
const MAX_FILE_BYTES = 300_000;
/** Utility-like names that match almost anything. */
const GENERIC = new Set(["container", "wrapper", "root", "content", "row", "col", "active", "button", "link", "icon", "title", "main", "header", "footer"]);
/** Files that own a page's document head, in the order they are tried. */
const HEAD_FILES = ["public/index.html", "index.html", "app/layout.tsx", "src/app/layout.tsx", "pages/_document.tsx", "src/pages/_document.tsx"];

/** Splits a CSS-module class such as `ConferenceItem_title__a1B2c` into its component and class names. */
export function splitCssModuleClass(name: string): string[] {
  const match = /^([A-Za-z][A-Za-z0-9]*)_([A-Za-z][\w-]*?)__[\w-]{4,}$/.exec(name);
  return match ? [match[1] ?? "", match[2] ?? ""].filter(Boolean) : [name];
}

function usable(token: string): boolean {
  return token.length >= 4 && !/^\d/.test(token) && !GENERIC.has(token.toLowerCase());
}

/** The tokens worth searching the source for, from an issue's selector and HTML snippet. */
export function tokensFor(selector: string, snippet: string): GuessTokens {
  const strong = new Set<string>();
  for (const match of selector.matchAll(/[#.]([A-Za-z_][\w-]*)/g)) {
    for (const part of splitCssModuleClass(match[1] ?? "")) if (usable(part)) strong.add(part);
  }
  const weak = new Set<string>();
  if (snippet.trim().startsWith("<")) {
    const $ = load(snippet, null, false);
    const first = $.root().children().first();
    const id = first.attr("id");
    if (id && usable(id)) strong.add(id);
    for (const cls of (first.attr("class") ?? "").split(/\s+/)) {
      for (const part of splitCssModuleClass(cls)) if (usable(part)) strong.add(part);
    }
    for (const attr of ["alt", "aria-label", "name", "placeholder", "title"]) {
      const value = first.attr(attr)?.trim();
      if (value && value.length >= 4) weak.add(value);
    }
    const text = first.text().replace(/\s+/g, " ").trim();
    if (text.length >= 4 && text.length <= 80) weak.add(text);
  }
  return { strong: [...strong], weak: [...weak].filter((w) => !strong.has(w)) };
}

/** Ranks files by token hits; strong hits (and a file named after a component) count more. */
export function rankFiles(tokens: GuessTokens, files: readonly SourceFile[]): SourceGuess | null {
  let best: { score: number; path: string; matched: string[]; strongHit: boolean } | undefined;
  for (const file of files) {
    const matched: string[] = [];
    let score = 0;
    let strongHit = false;
    for (const token of tokens.strong) {
      if (file.text.includes(token)) {
        score += 3;
        strongHit = true;
        matched.push(token);
      }
      if (basename(file.path).split(".")[0] === token) score += 2;
    }
    for (const token of tokens.weak) {
      if (file.text.includes(token)) {
        score += 1;
        matched.push(token);
      }
    }
    // Prefer components over stylesheets when both mention a class.
    if (score > 0 && /\.(tsx|jsx|vue|svelte|astro)$/.test(file.path)) score += 0.5;
    if (score > 0 && (!best || score > best.score)) best = { score, path: file.path, matched, strongHit };
  }
  if (!best) return null;
  return { path: best.path, confidence: best.strongHit ? "high" : "low", matchedOn: best.matched };
}

/** Reads the source files under `dirs` of a target, skipping dependencies and build output. */
export function readSourceFiles(targetFolder: string, dirs: readonly string[]): SourceFile[] {
  const files: SourceFile[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) walk(full);
      } else if (SOURCE_EXT.test(entry.name) && statSync(full).size <= MAX_FILE_BYTES) {
        files.push({ path: relative(targetFolder, full), text: readFileSync(full, "utf8") });
      }
    }
  };
  for (const dir of dirs) {
    const full = join(targetFolder, dir);
    if (existsSync(full)) walk(full);
  }
  return files;
}

/** The file that holds the document head, for raw-HTML SEO issues. */
export function headFile(targetFolder: string): SourceGuess | null {
  const path = HEAD_FILES.find((candidate) => existsSync(join(targetFolder, candidate)));
  return path ? { path, confidence: "low", matchedOn: ["document head"] } : null;
}
