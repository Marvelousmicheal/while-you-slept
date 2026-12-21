import type { ChildRecord } from "./children.js";
import { mustRun, type FileRunner } from "./runFile.js";

export interface ProcessInfo {
  pid: number;
  ppid: number;
  pgid: number;
  startedAt: number;
  command: string;
}

/** `ps` prints the elapsed time as `[[dd-]hh:]mm:ss`, which, unlike a start date, is the same in every locale. */
export function parseElapsed(elapsed: string): number {
  const [clock = "", days = "0"] = elapsed.split("-").reverse();
  const [seconds = 0, minutes = 0, hours = 0] = clock.split(":").reverse().map(Number);
  return (((Number(days) * 24 + hours) * 60 + minutes) * 60 + seconds) * 1_000;
}

function parseProcess(line: string, now: number): ProcessInfo {
  const [pid = "", ppid = "", pgid = "", elapsed = "", ...command] = line.trim().split(/\s+/);
  return { pid: Number(pid), ppid: Number(ppid), pgid: Number(pgid), startedAt: now - parseElapsed(elapsed), command: command.join(" ") };
}

export async function listProcesses(run: FileRunner, now: number = Date.now()): Promise<ProcessInfo[]> {
  const out = await mustRun(run, "ps", ["-axww", "-o", "pid=,ppid=,pgid=,etime=,command="], { cwd: "." });
  return out.split("\n").filter(Boolean).map((line) => parseProcess(line, now));
}

export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

export interface CrewClues {
  children: readonly ChildRecord[];
  /** In the command line of every Tirion run of this crew run. */
  taskMarker: string;
  bootedAt: number;
}

/** `ps` counts whole seconds. */
const START_TOLERANCE_MS = 5_000;

/** A pid is used again after a while, so a process counts as ours only when it also started when ours did. */
function ownGroup(child: ChildRecord, processes: readonly ProcessInfo[], bootedAt: number): boolean {
  if (child.startedAt < bootedAt) return false;
  const leader = processes.find((p) => p.pid === child.pid);
  return leader === undefined || Math.abs(leader.startedAt - child.startedAt) <= START_TOLERANCE_MS;
}

function withDescendants(roots: ReadonlySet<number>, processes: readonly ProcessInfo[]): Set<number> {
  const found = new Set(roots);
  let size: number;
  do {
    size = found.size;
    for (const p of processes) if (found.has(p.ppid)) found.add(p.pid);
  } while (found.size > size);
  return found;
}

/** What a crew left running: the process groups of its commands, its Tirion runs, and everything those started. */
export function crewProcesses(processes: readonly ProcessInfo[], clues: CrewClues): ProcessInfo[] {
  const groups = new Set(clues.children.filter((child) => ownGroup(child, processes, clues.bootedAt)).map((child) => child.pid));
  const roots = processes.filter((p) => groups.has(p.pgid) || p.command.includes(clues.taskMarker)).map((p) => p.pid);
  const found = withDescendants(new Set(roots), processes);
  return processes.filter((p) => found.has(p.pid) && p.pid !== process.pid);
}
