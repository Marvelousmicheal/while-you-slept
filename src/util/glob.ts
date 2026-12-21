const TOKEN = /\*\*\/|\/\*\*$|\*\*|\*|\?|\{[^{}]*\}|[.+^$()|[\]\\]/g;

function tokenSource(token: string): string {
  if (token === "**/") return "(?:.*/)?";
  if (token === "/**") return "(?:/.*)?";
  if (token === "**") return ".*";
  if (token === "*") return "[^/]*";
  if (token === "?") return "[^/]";
  if (token.startsWith("{")) return `(?:${token.slice(1, -1).split(",").map((option) => globSource(option)).join("|")})`;
  return `\\${token}`;
}

function globSource(glob: string): string {
  return glob.replace(TOKEN, tokenSource);
}

export function globToRegExp(glob: string): RegExp {
  return new RegExp(`^${globSource(glob)}$`);
}

/** As in .gitignore, a glob without a slash matches a file of that name in any folder. */
export function matchesGlob(path: string, glob: string): boolean {
  const target = glob.includes("/") ? path : (path.split("/").pop() ?? path);
  return globToRegExp(glob.replace(/^\.?\//, "")).test(target);
}

export function firstMatch(path: string, globs: readonly string[]): string | null {
  return globs.find((glob) => matchesGlob(path, glob)) ?? null;
}
