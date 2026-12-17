import { watch, type FSWatcher } from "node:fs";
import type { RunPaths } from "../run/runDir.js";

export const POLL_MS = 2000;
const DEBOUNCE_MS = 150;

function tryWatch(dir: string, recursive: boolean, onEvent: () => void): FSWatcher | undefined {
  try {
    const watcher = watch(dir, { persistent: false, recursive }, onEvent);
    watcher.on("error", () => watcher.close());
    return watcher;
  } catch {
    // The folder may not exist yet, or the platform cannot watch it: polling covers it.
    return undefined;
  }
}

/**
 * Calls `onChange` soon after anything in the run folder changes (fs.watch), and every `pollMs` in case
 * a watch event is missed or a folder appears later. Watching only reads; it never locks files.
 * Returns a function that stops watching.
 */
export function watchRun(paths: RunPaths, onChange: () => void, pollMs = POLL_MS): () => void {
  let timer: NodeJS.Timeout | undefined;
  const soon = (): void => {
    clearTimeout(timer);
    timer = setTimeout(onChange, DEBOUNCE_MS);
  };
  const watchers = [tryWatch(paths.dir, false, soon), tryWatch(paths.screenshots, true, soon)];
  const poll = setInterval(onChange, pollMs);
  return () => {
    clearTimeout(timer);
    clearInterval(poll);
    for (const watcher of watchers) watcher?.close();
  };
}
