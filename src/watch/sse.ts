import type { ServerResponse } from "node:http";

export const SSE_HEADERS = {
  "Content-Type": "text/event-stream; charset=utf-8",
  "Cache-Control": "no-cache, no-transform",
  Connection: "keep-alive",
} as const;

const EVENT_NAME = /^[\w.-]+$/;

/** Formats one Server-Sent Events message carrying `data` as JSON. */
export function sseMessage(event: string, data: unknown, id?: number): string {
  if (!EVENT_NAME.test(event)) throw new Error(`Invalid SSE event name: ${JSON.stringify(event)}`);
  const json = JSON.stringify(data) ?? "null";
  const lines = [...(id === undefined ? [] : [`id: ${id}`]), `event: ${event}`, ...json.split("\n").map((l) => `data: ${l}`)];
  return `${lines.join("\n")}\n\n`;
}

/** A comment line that keeps idle connections (and proxies) from timing out. */
export const SSE_HEARTBEAT = ": keep-alive\n\n";

/** The open event streams; a slow or closed client never blocks the others. */
export class SseHub {
  private readonly clients = new Set<ServerResponse>();
  private nextId = 1;

  /** Starts an event stream on `res` and sends it `first` (already formatted messages). */
  add(res: ServerResponse, first: readonly string[]): void {
    res.writeHead(200, SSE_HEADERS);
    res.write("retry: 3000\n\n");
    for (const message of first) res.write(message);
    this.clients.add(res);
    res.on("close", () => this.clients.delete(res));
  }

  /** Formats a message with the next id; ids let a client tell messages apart after a reconnect. */
  message(event: string, data: unknown): string {
    return sseMessage(event, data, this.nextId++);
  }

  broadcast(event: string, data: unknown): void {
    this.send(this.message(event, data));
  }

  heartbeat(): void {
    this.send(SSE_HEARTBEAT);
  }

  get size(): number {
    return this.clients.size;
  }

  close(): void {
    for (const res of this.clients) res.end();
    this.clients.clear();
  }

  private send(text: string): void {
    for (const res of this.clients) res.write(text);
  }
}
