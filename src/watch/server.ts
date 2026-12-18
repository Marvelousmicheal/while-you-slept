import { createReadStream, readFileSync } from "node:fs";
import { readFile, realpath } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { RunReader } from "./reader.js";
import { reportPage } from "./reportPage.js";
import { imageContentType, resolveInside, screenshotPath } from "./safePath.js";
import type { SseHub } from "./sse.js";

/** The dashboard's static files: one page, its stylesheet and its script. */
export const ASSETS_DIR = fileURLToPath(new URL("./public/", import.meta.url));

const ASSETS: Readonly<Record<string, { file: string; type: string }>> = {
  "/": { file: "index.html", type: "text/html; charset=utf-8" },
  "/dashboard.css": { file: "dashboard.css", type: "text/css; charset=utf-8" },
  "/dashboard.js": { file: "dashboard.js", type: "text/javascript; charset=utf-8" },
  "/favicon.svg": { file: "favicon.svg", type: "image/svg+xml" },
};

const HTML = "text/html; charset=utf-8";
const TEXT = "text/plain; charset=utf-8";
const SCREENSHOTS_PREFIX = "/screenshots/";

const SECURITY_HEADERS = {
  "Content-Security-Policy":
    "default-src 'self'; img-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

export interface WatchServerDeps {
  reader: RunReader;
  hub: SseHub;
  assetsDir?: string;
}

type LoadedAssets = ReadonlyMap<string, { body: Buffer; type: string }>;

function loadAssets(dir: string): LoadedAssets {
  return new Map(Object.entries(ASSETS).map(([route, asset]) => [route, { body: readFileSync(join(dir, asset.file)), type: asset.type }]));
}

function send(res: ServerResponse, status: number, type: string, body: string | Buffer): void {
  res.writeHead(status, { ...SECURITY_HEADERS, "Content-Type": type, "Cache-Control": "no-store" });
  res.end(body);
}

function notFound(res: ServerResponse): void {
  send(res, 404, TEXT, "Not found");
}

/** Streams a file opened read-only; a file that vanished answers 404. */
function sendFile(res: ServerResponse, path: string, type: string): void {
  const stream = createReadStream(path, { flags: "r" });
  stream.once("open", () => {
    res.writeHead(200, { ...SECURITY_HEADERS, "Content-Type": type, "Cache-Control": "no-cache" });
    stream.pipe(res);
  });
  stream.once("error", () => (res.headersSent ? res.destroy() : notFound(res)));
}

/** The real path of `path` when it (after following symlinks) still lies inside `root`. */
async function realPathInside(root: string, path: string): Promise<string | undefined> {
  try {
    const [realRoot, realFile] = await Promise.all([realpath(root), realpath(path)]);
    return resolveInside(realRoot, realFile);
  } catch {
    return undefined;
  }
}

async function serveScreenshot(res: ServerResponse, screenshotsDir: string, rest: string): Promise<void> {
  const candidate = screenshotPath(screenshotsDir, rest);
  const file = candidate && (await realPathInside(screenshotsDir, candidate));
  const type = file && imageContentType(file);
  if (!file || !type) return notFound(res);
  sendFile(res, file, type);
}

/** The morning report rendered as HTML; 404 until the crew has written it. */
async function serveReport(res: ServerResponse, { reader }: WatchServerDeps): Promise<void> {
  let markdown: string;
  try {
    markdown = await readFile(reader.paths.report, { encoding: "utf8", flag: "r" });
  } catch {
    return notFound(res);
  }
  send(res, 200, HTML, reportPage(reader.paths.runId, markdown));
}

function openEvents(res: ServerResponse, { reader, hub }: WatchServerDeps): void {
  const log = { reset: true, entries: reader.recent() };
  hub.add(res, [hub.message("state", reader.view()), hub.message("log", log)]);
}

async function route(req: IncomingMessage, res: ServerResponse, deps: WatchServerDeps, assets: LoadedAssets): Promise<void> {
  if (req.method !== "GET") return send(res, 405, TEXT, "Method not allowed");
  const { pathname } = new URL(req.url ?? "/", "http://127.0.0.1");
  const asset = assets.get(pathname);
  if (asset) return send(res, 200, asset.type, asset.body);
  if (pathname === "/events") return openEvents(res, deps);
  if (pathname === "/report") return serveReport(res, deps);
  if (pathname.startsWith(SCREENSHOTS_PREFIX)) {
    return serveScreenshot(res, deps.reader.paths.screenshots, pathname.slice(SCREENSHOTS_PREFIX.length));
  }
  notFound(res);
}

/** The dashboard's HTTP server. It only reads the run folder, through `deps.reader` and read-only streams. */
export function createWatchServer(deps: WatchServerDeps): Server {
  const assets = loadAssets(deps.assetsDir ?? ASSETS_DIR);
  return createServer((req, res) => {
    route(req, res, deps, assets).catch(() => (res.headersSent ? res.destroy() : send(res, 500, TEXT, "Server error")));
  });
}
