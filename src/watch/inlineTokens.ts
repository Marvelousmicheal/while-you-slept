export type InlineToken = { start: number; end: number } & ({ kind: "code"; code: string } | { kind: "link"; label: string; url: string });

/**
 * Finds the next matching character at or after `from`. Callers only ever move forward, so each
 * character is looked at once and a line full of unclosed brackets still takes linear time.
 */
function forwardFinder(text: string, matches: (char: string) => boolean): (from: number) => number {
  let found = -1;
  return (from) => {
    if (found < from) {
      found = from;
      while (found < text.length && !matches(text.charAt(found))) found += 1;
    }
    return found;
  };
}

/** `` `code` `` and `[label](url)` in one pass; anything unclosed or empty stays plain text. */
export function inlineTokens(text: string): InlineToken[] {
  const nextTick = forwardFinder(text, (char) => char === "`");
  const nextBracket = forwardFinder(text, (char) => char === "]");
  const nextUrlEnd = forwardFinder(text, (char) => char === ")" || /\s/.test(char));

  const codeAt = (start: number): InlineToken | undefined => {
    const close = nextTick(start + 1);
    if (close === text.length || close === start + 1) return undefined;
    return { kind: "code", start, end: close + 1, code: text.slice(start + 1, close) };
  };
  const linkAt = (start: number): InlineToken | undefined => {
    const close = nextBracket(start + 1);
    if (close === start + 1 || text[close + 1] !== "(") return undefined;
    const urlStart = close + 2;
    const urlEnd = nextUrlEnd(urlStart);
    if (urlEnd === urlStart || text[urlEnd] !== ")") return undefined;
    return { kind: "link", start, end: urlEnd + 1, label: text.slice(start + 1, close), url: text.slice(urlStart, urlEnd) };
  };

  const tokenAt = (start: number): InlineToken | undefined => {
    if (text[start] === "`") return codeAt(start);
    return text[start] === "[" ? linkAt(start) : undefined;
  };

  const tokens: InlineToken[] = [];
  let at = 0;
  while (at < text.length) {
    const token = tokenAt(at);
    if (token) tokens.push(token);
    at = token ? token.end : at + 1;
  }
  return tokens;
}
