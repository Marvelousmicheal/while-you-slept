import { describe, expect, it } from "vitest";
import { SONAR_API, pollSonar, type SonarPollOptions } from "../src/agents/gatekeeper/sonar.js";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function options(responses: Response[], overrides: Partial<SonarPollOptions> = {}) {
  const urls: string[] = [];
  const headers: string[] = [];
  let clock = 0;
  const fetchMock: typeof fetch = (url, init) => {
    urls.push(url instanceof Request ? url.url : url.toString());
    headers.push(new Headers(init?.headers).get("authorization") ?? "");
    const next = responses.shift();
    return next ? Promise.resolve(next) : Promise.reject(new Error("offline"));
  };
  const opts: SonarPollOptions = {
    token: "t0ken",
    projectKey: "me_site",
    pullRequest: 4,
    timeoutMs: 60_000,
    pollMs: 10_000,
    requestMs: 30_000,
    fetch: fetchMock,
    sleep: (ms) => {
      clock += ms;
      return Promise.resolve();
    },
    now: () => clock,
    ...overrides,
  };
  return { opts, urls, headers };
}

describe("pollSonar", () => {
  it("passes when the quality gate is OK, asking for the PR with the token", async () => {
    const { opts, urls, headers } = options([json(200, { projectStatus: { status: "OK" } })]);
    expect(await pollSonar(opts)).toEqual({ status: "passed", detail: "quality gate passed" });
    expect(urls[0]).toBe(`${SONAR_API}?projectKey=me_site&pullRequest=4`);
    expect(headers[0]).toBe("Bearer t0ken");
  });

  it("fails with the failing conditions when the gate is ERROR", async () => {
    const body = { projectStatus: { status: "ERROR", conditions: [{ metricKey: "new_coverage", status: "ERROR", actualValue: "10", errorThreshold: "80" }, { metricKey: "new_bugs", status: "OK" }] } };
    expect(await pollSonar(options([json(200, body)]).opts)).toEqual({ status: "failed", detail: "new_coverage 10 (threshold 80)" });
  });

  it("waits while the PR analysis is pending, then reports the result", async () => {
    const { opts, urls } = options([
      json(404, { errors: [{ msg: "Pull request '4' in project 'me_site' not found" }] }),
      json(200, { projectStatus: { status: "NONE" } }),
      json(200, { projectStatus: { status: "OK" } }),
    ]);
    expect((await pollSonar(opts)).status).toBe("passed");
    expect(urls).toHaveLength(3);
  });

  it("is skipped without a token, and never calls the API", async () => {
    const { opts, urls } = options([], { token: undefined });
    expect(await pollSonar(opts)).toEqual({ status: "skipped", detail: "SONAR_TOKEN is not set" });
    expect(urls).toHaveLength(0);
  });

  it("is skipped when the project does not exist", async () => {
    const result = await pollSonar(options([json(404, { errors: [{ msg: "Project 'me_site' not found" }] })]).opts);
    expect(result.status).toBe("skipped");
    expect(result.detail).toMatch(/project not found/);
  });

  it("is skipped when the token is refused", async () => {
    expect((await pollSonar(options([json(401, {})]).opts)).status).toBe("skipped");
  });

  it("times out when no result arrives", async () => {
    const result = await pollSonar(options([]).opts);
    expect(result.status).toBe("timeout");
    expect(result.detail).toMatch(/offline/);
  });
});
