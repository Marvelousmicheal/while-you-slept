import { join } from "node:path";
import { createServer } from "node:http";
import { connect, type AddressInfo } from "node:net";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { fetchText } from "../src/agents/auditor/seo/site.js";
import { startSite } from "../src/agents/scout/server.js";
import { Logger } from "../src/log/logger.js";
import { OutputFile } from "../src/log/outputFile.js";
import { ChildRegistry, readChildRecords } from "../src/util/children.js";
import { runCommand, spawnShell, stopChild } from "../src/util/exec.js";
import { fileRunner, fileTimeout } from "../src/util/runFile.js";
import { settleWithin, withTimeout } from "../src/util/timeout.js";
import { tempDir, testTarget } from "./helpers.js";

const never = new Promise<never>(() => undefined);
const TIMEOUTS = { gitMs: 1, gitNetworkMs: 2, ghMs: 3 };

describe("withTimeout", () => {
  it("passes on the result or the error, and ends a wait that hangs", async () => {
    await expect(withTimeout(Promise.resolve(1), 1_000, "work")).resolves.toBe(1);
    await expect(withTimeout(Promise.reject(new Error("no")), 1_000, "work")).rejects.toThrow("no");
    await expect(withTimeout(never, 10, "the page")).rejects.toThrow("the page timed out after 10 ms");
    expect(await settleWithin(never, 10)).toBe(false);
  });
});

describe("git and gh", () => {
  it.each([
    ["git", ["status"], 1],
    ["git", ["push", "origin"], 2],
    ["git", ["fetch"], 2],
    ["git", ["ls-remote"], 2],
    ["gh", ["pr", "list"], 3],
  ])("%s %j takes its timeout from the config", (command, args, expected) => {
    expect(fileTimeout(command, args, TIMEOUTS)).toBe(expected);
  });

  it("stops a command that outlives it", async () => {
    const run = fileRunner({ ...TIMEOUTS, gitMs: 200 });
    expect(await run(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { cwd: "." })).toMatchObject({ timedOut: true, code: 1 });
  });
});

describe("child processes", () => {
  it("stops a command at its timeout", async () => {
    const result = await runCommand(`"${process.execPath}" -e "setInterval(() => {}, 1000)"`, { cwd: ".", timeoutMs: 300 });
    expect(result.timedOut).toBe(true);
  });

  it("kills a server that ignores the request to stop", async () => {
    const child = spawnShell(`exec "${process.execPath}" -e "process.on('SIGTERM', () => {}); console.log('up'); setInterval(() => {}, 1000)"`, { cwd: "." });
    await new Promise((resolve) => child.stdout?.once("data", resolve));
    await stopChild(child, 300);
    expect(child.signalCode).toBe("SIGKILL");
  });

  it("are listed in a file while they run", async () => {
    const file = join(tempDir(), "children.json");
    const registry = new ChildRegistry();
    registry.recordIn(file);
    const child = spawnShell(`"${process.execPath}" -e "setInterval(() => {}, 1000)"`, { cwd: "." });
    registry.track(child, "npm run build");
    expect(readChildRecords(file)).toMatchObject([{ pid: child.pid, command: "npm run build" }]);
    await stopChild(child, 2_000);
    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual([]);
  });

  it("reads a torn list as empty", () => {
    const file = join(tempDir(), "children.json");
    writeFileSync(file, '[{"pid":');
    expect(readChildRecords(file)).toEqual([]);
  });
});

describe("network", () => {
  it("gives up on a robots.txt or sitemap that never answers", async () => {
    const server = createServer(() => undefined).listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    await expect(fetchText(`http://127.0.0.1:${(server.address() as AddressInfo).port}/robots.txt`, 100)).rejects.toThrow(/timeout/);
    server.closeAllConnections();
    server.close();
  });

  it("stops a static site while a browser still holds a connection open", async () => {
    const dir = tempDir();
    mkdirSync(join(dir, "build"));
    writeFileSync(join(dir, "build", "index.html"), "ok");
    const probe = createServer().listen(0, "127.0.0.1");
    await new Promise((resolve) => probe.once("listening", resolve));
    const { port } = probe.address() as AddressInfo;
    await new Promise((resolve) => probe.close(resolve));
    const target = testTarget({ folder: dir, port, baseUrl: `http://127.0.0.1:${port}`, serve: { kind: "static", dir: "build", spaFallback: false } });
    const site = await startSite(target, { serveReadyMs: 5_000, fetchMs: 1_000, serverStopMs: 1_000 }, new Logger(join(dir, "log"), {}, false), new OutputFile(join(dir, "out")));
    const socket = connect(port, "127.0.0.1");
    socket.on("error", () => undefined);
    await new Promise((resolve) => socket.once("connect", resolve));
    socket.write("GET / HTTP/1.1\r\nHost: x\r\n");
    await expect(withTimeout(site.stop(), 2_000, "stopping")).resolves.toBeUndefined();
    socket.destroy();
  });
});
