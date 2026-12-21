const LINE_BREAK = /[\n\r\u2028\u2029]/;

export function trimStartOf(text: string, char: string): string {
  let start = 0;
  while (text[start] === char) start += 1;
  return text.slice(start);
}

export function trimEndOf(text: string, char: string): string {
  let end = text.length;
  while (end > 0 && text[end - 1] === char) end -= 1;
  return text.slice(0, end);
}

export function trimBothOf(text: string, char: string): string {
  return trimEndOf(trimStartOf(text, char), char);
}

export function hasLineBreak(text: string): boolean {
  return LINE_BREAK.test(text);
}

/** What follows a marker, without its leading space; undefined when it runs over a line break. */
export function restOfLine(text: string): string | undefined {
  const rest = text.trimStart();
  return hasLineBreak(rest) ? undefined : rest;
}
