import { describe, expect, it } from "vitest";
import rawConfig from "../crew.config.js";
import { parseConfig } from "../src/config/load.js";
import { DEFAULT_FIXER, type CrewConfigInput } from "../src/config/schema.js";

function withoutFixer(): CrewConfigInput {
  const { fixer: _fixer, ...rest } = rawConfig;
  return rest;
}

describe("fixer config", () => {
  it("uses the Claude plan profile and Sonnet by default", () => {
    expect(parseConfig(withoutFixer()).fixer).toEqual(DEFAULT_FIXER);
  });

  it("lets CREW_FIXER_PROFILE and CREW_FIXER_MODEL override the config", () => {
    const config = parseConfig(rawConfig, { CREW_FIXER_PROFILE: "anthropic-api", CREW_FIXER_MODEL: "claude-opus-5-5" });
    expect(config.fixer.providerProfile).toBe("anthropic-api");
    expect(config.fixer.model).toBe("claude-opus-5-5");
    expect(config.fixer.maxAttempts).toBe(2);
  });

  it("ignores empty override variables", () => {
    const config = parseConfig(rawConfig, { CREW_FIXER_PROFILE: " ", CREW_FIXER_MODEL: "" });
    expect(config.fixer.providerProfile).toBe("claude-plan");
    expect(config.fixer.model).toBe("claude-sonnet-5-5");
  });
});
