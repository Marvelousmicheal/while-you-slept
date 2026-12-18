import { z } from "zod";
import type { SonarResult } from "../../ledger/schema.js";
import { sleep as realSleep } from "../../util/time.js";

export const SONAR_API = "https://sonarcloud.io/api/qualitygates/project_status";

export interface SonarPollOptions {
  token: string | undefined;
  projectKey: string;
  pullRequest: number;
  timeoutMs: number;
  pollMs: number;
  fetch?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

const statusSchema = z.object({
  projectStatus: z.object({
    status: z.string(),
    conditions: z.array(z.object({ metricKey: z.string(), status: z.string(), actualValue: z.string().optional(), errorThreshold: z.string().optional() })).optional(),
  }),
});
const errorSchema = z.object({ errors: z.array(z.object({ msg: z.string() })) });

type Poll = { done: true; result: Omit<SonarResult, "at"> } | { done: false; why: string };

function failedConditions(body: z.infer<typeof statusSchema>): string {
  const failed = (body.projectStatus.conditions ?? []).filter((c) => c.status === "ERROR");
  if (failed.length === 0) return "quality gate failed";
  return failed.map((c) => `${c.metricKey} ${c.actualValue ?? "?"} (threshold ${c.errorThreshold ?? "?"})`).join("; ");
}

async function errorMessage(response: Response): Promise<string> {
  const parsed = errorSchema.safeParse(await response.json().catch(() => null));
  return parsed.success ? parsed.data.errors.map((e) => e.msg).join("; ") : `HTTP ${response.status}`;
}

async function readStatus(response: Response): Promise<Poll> {
  if (response.status === 401 || response.status === 403) {
    return { done: true, result: { status: "skipped", detail: `SonarQube Cloud refused the token (HTTP ${response.status})` } };
  }
  if (response.status === 404) {
    const message = await errorMessage(response);
    // A new PR's analysis may not exist yet; only a missing project ends the wait.
    if (/project/i.test(message) && !/pull request/i.test(message)) return { done: true, result: { status: "skipped", detail: `project not found: ${message}` } };
    return { done: false, why: message };
  }
  if (!response.ok) return { done: false, why: `HTTP ${response.status}` };
  const body = statusSchema.parse(await response.json());
  if (body.projectStatus.status === "OK") return { done: true, result: { status: "passed", detail: "quality gate passed" } };
  if (body.projectStatus.status === "ERROR") return { done: true, result: { status: "failed", detail: failedConditions(body) } };
  return { done: false, why: `gate status ${body.projectStatus.status}` };
}

/** Polls the PR's SonarQube Cloud quality gate until it passes, fails, or the timeout runs out. */
export async function pollSonar(options: SonarPollOptions): Promise<Omit<SonarResult, "at">> {
  if (!options.token) return { status: "skipped", detail: "SONAR_TOKEN is not set" };
  const doFetch = options.fetch ?? fetch;
  const wait = options.sleep ?? realSleep;
  const clock = options.now ?? Date.now;
  const url = `${SONAR_API}?projectKey=${encodeURIComponent(options.projectKey)}&pullRequest=${options.pullRequest}`;
  const deadline = clock() + options.timeoutMs;
  let last = "no answer";
  while (clock() < deadline) {
    try {
      const response = await doFetch(url, { headers: { authorization: `Bearer ${options.token}` }, signal: AbortSignal.timeout(30_000) });
      const poll = await readStatus(response);
      if (poll.done) return poll.result;
      last = poll.why;
    } catch (error) {
      last = error instanceof Error ? error.message : String(error);
    }
    await wait(options.pollMs);
  }
  return { status: "timeout", detail: `no quality gate result after ${options.timeoutMs} ms (${last})` };
}
