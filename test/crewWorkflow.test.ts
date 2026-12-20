import { AgentWorkflowRunner, OmegaRuntime, type AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import { describe, expect, it } from "vitest";
import type { AuditorHandoff } from "../src/agents/auditor/index.js";
import type { FixerHandoff } from "../src/agents/fixer/index.js";
import type { GatekeeperHandoff } from "../src/agents/gatekeeper/index.js";
import type { ScoutHandoff } from "../src/agents/scout/index.js";
import { acceptHandoff, crewTools, crewWorkflow, fixerHandoffSchema, scoutHandoffSchema, type CrewRoles } from "../src/run/crewWorkflow.js";

const SCOUT: ScoutHandoff = { role: "scout", target: "site", baseUrl: "http://localhost:1", pageCount: 2, sources: { seed: 1, sitemap: 1, crawl: 0 }, skipped: false };
const AUDITOR: AuditorHandoff = { role: "auditor", target: "site", pagesTotal: 2, pagesAuditedNow: 2, pagesFailed: 0, issues: { a11y: 3, seo: 1 }, newIssues: 4, skipped: false };
const FIXER: FixerHandoff = { role: "fixer", target: "site", groupsReady: 1, groupsFailed: 0, groupsLeft: 0, prsFound: 0, usageLimited: false, skipped: false };
const GATEKEEPER: GatekeeperHandoff = { role: "gatekeeper", target: "site", groupsChecked: 1, prsOpened: 1, needsHuman: 0, held: 0, usageLimited: false, skipped: false };

function fakeRoles(calls: string[], received: unknown[]): CrewRoles {
  return {
    scout: (target) => {
      calls.push(`scout:${target}`);
      return Promise.resolve(SCOUT);
    },
    auditor: (target, fromScout) => {
      calls.push(`auditor:${target}`);
      received.push(fromScout);
      return Promise.resolve(AUDITOR);
    },
    fixer: (target, fromAuditor) => {
      calls.push(`fixer:${target}`);
      received.push(fromAuditor);
      return Promise.resolve(FIXER);
    },
    gatekeeper: (target, fromFixer) => {
      calls.push(`gatekeeper:${target}`);
      received.push(fromFixer);
      return Promise.resolve(GATEKEEPER);
    },
    reporter: (target, fromGatekeeper) => {
      calls.push(`reporter:${target}`);
      received.push(fromGatekeeper);
      return Promise.resolve({ role: "reporter" as const, target, reportPath: "r.md", issues: 4 });
    },
  };
}

function runner(roles: CrewRoles, checkpoints: AgentWorkflowCheckpoint[]): AgentWorkflowRunner {
  return new AgentWorkflowRunner({
    runtime: new OmegaRuntime({ tools: crewTools(roles, 10_000) }),
    onEvent: (event) => {
      if (event.kind === "workflow.checkpointed" && event.checkpoint && (event.path?.length ?? 0) === 0) checkpoints.push(event.checkpoint);
    },
  });
}

describe("crew workflow", () => {
  it("runs scout, auditor, fixer, gatekeeper and reporter in order, passing each handoff on", async () => {
    const calls: string[] = [];
    const received: unknown[] = [];
    const out = await runner(fakeRoles(calls, received), []).run(crewWorkflow(), { input: { target: "site" } });
    expect(out.status).toBe("succeeded");
    expect(calls).toEqual(["scout:site", "auditor:site", "fixer:site", "gatekeeper:site", "reporter:site"]);
    expect(received).toEqual([SCOUT, AUDITOR, FIXER, GATEKEEPER]);
    expect(out.output).toMatchObject({ role: "reporter", target: "site" });
  });

  it("resumes from a checkpoint without running finished roles again", async () => {
    const checkpoints: AgentWorkflowCheckpoint[] = [];
    await runner(fakeRoles([], []), checkpoints).run(crewWorkflow(), { input: { target: "site" } });
    const afterScout = checkpoints.find((c) => c.phase === "after_superstep" && c.nextNodeIds.includes("auditor"));
    if (!afterScout) throw new Error("no checkpoint before the auditor");
    // A new process: fresh roles, the saved checkpoint.
    const calls: string[] = [];
    const received: unknown[] = [];
    const out = await runner(fakeRoles(calls, received), []).resume(crewWorkflow(), { input: { target: "site" } }, { checkpoint: afterScout });
    expect(out.status).toBe("succeeded");
    expect(calls).toEqual(["auditor:site", "fixer:site", "gatekeeper:site", "reporter:site"]);
    expect(received[0]).toEqual(SCOUT);
  });

  it("fails the workflow when a role is handed the wrong thing", async () => {
    const roles = fakeRoles([], []);
    roles.scout = () => Promise.resolve({ ...SCOUT, target: "other" });
    const out = await runner(roles, []).run(crewWorkflow(), { input: { target: "site" } });
    expect(out.status).toBe("failed");
  });

  it("stops before the Gatekeeper when the Fixer hands over the wrong thing", async () => {
    const calls: string[] = [];
    const roles = fakeRoles(calls, []);
    roles.fixer = () => Promise.resolve({ ...FIXER, role: "auditor" } as unknown as FixerHandoff);
    const out = await runner(roles, []).run(crewWorkflow(), { input: { target: "site" } });
    expect(out.status).toBe("failed");
    expect(calls).not.toContain("gatekeeper:site");
  });
});

describe("turns", () => {
  it("starts a later turn at the Fixer with the recorded audit as its handoff", async () => {
    const calls: string[] = [];
    const received: unknown[] = [];
    const out = await runner(fakeRoles(calls, received), []).run(crewWorkflow("fix"), { input: { target: "site", handoff: { ...AUDITOR, skipped: true } } });
    expect(out.status).toBe("succeeded");
    expect(calls).toEqual(["fixer:site", "gatekeeper:site", "reporter:site"]);
    expect(received[0]).toEqual({ ...AUDITOR, skipped: true });
  });

  it("refuses a fix turn without an audit handoff", async () => {
    const out = await runner(fakeRoles([], []), []).run(crewWorkflow("fix"), { input: { target: "site" } });
    expect(out.status).toBe("failed");
  });

});

describe("acceptHandoff", () => {
  it("refuses a handoff from the wrong role or for another target", () => {
    expect(acceptHandoff(scoutHandoffSchema, SCOUT, "site", "scout")).toEqual(SCOUT);
    expect(() => acceptHandoff(scoutHandoffSchema, AUDITOR, "site", "scout")).toThrow(/Refused handoff from scout/);
    expect(() => acceptHandoff(scoutHandoffSchema, SCOUT, "other", "scout")).toThrow(/is for site, not other/);
    expect(acceptHandoff(fixerHandoffSchema, FIXER, "site", "fixer")).toEqual(FIXER);
    expect(() => acceptHandoff(fixerHandoffSchema, AUDITOR, "site", "fixer")).toThrow(/Refused handoff from fixer/);
  });
});
