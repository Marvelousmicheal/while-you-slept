// All text is HTML-escaped first; only http(s), mailto, in-page and same-site links survive.
import { hasLineBreak, restOfLine } from "../util/text.js";
import { inlineTokens } from "./inlineTokens.js";

const ESCAPES: Readonly<Record<string, string>> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

export function escapeHtml(text: string): string {
  return text.replaceAll(/[&<>"']/g, (char) => ESCAPES[char] ?? char);
}

const SCHEME = /^[a-z][a-z\d+.-]*:/i;
const SAFE_SCHEME = /^(https?|mailto):/i;

export function safeHref(url: string): string | undefined {
  const trimmed = url.trim();
  if (trimmed === "" || trimmed.startsWith("//")) return undefined;
  if (SCHEME.test(trimmed)) return SAFE_SCHEME.test(trimmed) ? trimmed : undefined;
  if (trimmed.startsWith("#") || trimmed.startsWith("/")) return trimmed;
  return `/${trimmed.replace(/^\.\//, "")}`;
}

function formatText(text: string): string {
  return escapeHtml(text).replaceAll(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
}

function link(label: string, url: string): string {
  const href = safeHref(url);
  const text = inline(label);
  if (!href) return text;
  const external = /^https?:/i.test(href) ? ' rel="noopener noreferrer"' : "";
  return `<a href="${escapeHtml(href)}"${external}>${text}</a>`;
}

export function inline(text: string): string {
  let html = "";
  let last = 0;
  for (const token of inlineTokens(text)) {
    html += formatText(text.slice(last, token.start));
    html += token.kind === "link" ? link(token.label, token.url) : `<code>${escapeHtml(token.code)}</code>`;
    last = token.end;
  }
  return html + formatText(text.slice(last));
}

export function slug(text: string): string {
  return text.toLowerCase().replaceAll(/[^a-z\d]+/g, "-").replaceAll(/^-|-$/g, "");
}

const HEADING = /^(#{1,6})\s([\s\S]+)$/;
const LIST_ITEM = /^(\s*)(?:[-*]|\d+\.)(\s[\s\S]*)$/;
const SEPARATOR_CELL = /^:?-{3,}:?$/;
const FENCE = /^```/;

function headingLine(line: string): { level: number; text: string } | undefined {
  const [, hashes = "", rest = ""] = HEADING.exec(line) ?? [];
  const text = rest.trimStart() || rest.slice(-1);
  return text === "" || hasLineBreak(text) ? undefined : { level: hashes.length, text };
}

export function isTableSeparator(line: string): boolean {
  const row = line.startsWith("|") ? line.slice(1) : line;
  const inner = row.endsWith("|") ? row.slice(0, -1) : row;
  return inner.split("|").every((cell) => SEPARATOR_CELL.test(cell.trim()));
}

function cells(row: string): string[] {
  return row
    .trim()
    .replace(/^\|/, "")
    .replace(/(?<!\\)\|$/, "")
    .split(/(?<!\\)\|/)
    .map((cell) => cell.trim().replaceAll("\\|", "|"));
}

export function renderTable(label: string, head: readonly string[], rows: readonly (readonly string[])[]): string {
  const th = head.map((cell) => `<th scope="col">${inline(cell)}</th>`).join("");
  const body = rows.map((row) => `<tr>${row.map((cell) => `<td>${inline(cell)}</td>`).join("")}</tr>`).join("");
  return `<div class="table-scroll" role="region" tabindex="0" aria-label="${escapeHtml(label)}"><table><thead><tr>${th}</tr></thead><tbody>${body}</tbody></table></div>`;
}

interface ListLine {
  indent: number;
  ordered: boolean;
  text: string;
}

function listLine(line: string): ListLine | undefined {
  const match = LIST_ITEM.exec(line);
  const text = restOfLine(match?.[2] ?? "");
  if (!match || text === undefined) return undefined;
  return { indent: match[1]?.length ?? 0, ordered: /^\s*\d/.test(line), text };
}

function renderList(items: readonly ListLine[]): string {
  const indent = items[0]?.indent ?? 0;
  const tag = items[0]?.ordered ? "ol" : "ul";
  let html = "";
  let i = 0;
  while (i < items.length) {
    const item = items[i] as ListLine;
    let end = i + 1;
    while (end < items.length && (items[end] as ListLine).indent > indent) end++;
    const nested = end > i + 1 ? renderList(items.slice(i + 1, end)) : "";
    html += `<li>${inline(item.text)}${nested}</li>`;
    i = end;
  }
  return `<${tag}>${html}</${tag}>`;
}

/** Two sites can have the same heading, but ids and region names must be unique on the page. */
function uniqueName(name: string, used: Map<string, number>, numbered: (name: string, n: number) => string): string {
  const n = (used.get(name) ?? 0) + 1;
  used.set(name, n);
  return n === 1 ? name : numbered(name, n);
}

class BlockParser {
  private readonly ids = new Map<string, number>();
  private readonly labels = new Map<string, number>();
  private i = 0;
  private readonly out: string[] = [];
  private lastHeading = "Table";

  constructor(private readonly lines: readonly string[]) {}

  render(): string {
    while (this.i < this.lines.length) this.block(this.line());
    return this.out.join("\n");
  }

  private line(offset = 0): string {
    return this.lines[this.i + offset] ?? "";
  }

  private block(line: string): void {
    if (line.trim() === "") this.i++;
    else if (FENCE.test(line)) this.code();
    else if (headingLine(line)) this.heading(line);
    else if (line.trim().startsWith("|") && isTableSeparator(this.line(1).trim())) this.table();
    else if (listLine(line)) this.list();
    else this.paragraph();
  }

  private takeWhile(test: (line: string) => boolean): string[] {
    const taken: string[] = [];
    while (this.i < this.lines.length && test(this.line())) taken.push(this.lines[this.i++] ?? "");
    return taken;
  }

  private code(): void {
    this.i++;
    const body = this.takeWhile((line) => !FENCE.test(line));
    this.i++;
    this.out.push(`<pre><code>${escapeHtml(body.join("\n"))}</code></pre>`);
  }

  private heading(line: string): void {
    this.i++;
    const { level, text } = headingLine(line) ?? { level: 1, text: "" };
    this.lastHeading = text.replaceAll(/[`*]/g, "");
    const id = uniqueName(slug(this.lastHeading), this.ids, (name, n) => `${name}-${n}`);
    this.out.push(`<h${level} id="${id}">${inline(text)}</h${level}>`);
  }

  private table(): void {
    const [head = "", , ...rows] = this.takeWhile((line) => line.trim().startsWith("|"));
    const label = uniqueName(this.lastHeading, this.labels, (name, n) => `${name}, table ${n}`);
    this.out.push(renderTable(label, cells(head), rows.map((row) => cells(row))));
  }

  private list(): void {
    const items = this.takeWhile((line) => listLine(line) !== undefined).map((line) => listLine(line) as ListLine);
    this.out.push(renderList(items));
  }

  private paragraph(): void {
    const first = this.lines[this.i++] ?? "";
    const rest = this.takeWhile((line) => line.trim() !== "" && !headingLine(line) && !FENCE.test(line) && !listLine(line));
    this.out.push(`<p>${[first, ...rest].map((line) => inline(line.trim())).join(" ")}</p>`);
  }
}

export function renderMarkdown(text: string): string {
  return new BlockParser(text.replaceAll("\r\n", "\n").split("\n")).render();
}
