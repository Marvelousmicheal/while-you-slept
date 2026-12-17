import type { CrewConfigInput } from "./src/config/schema.js";

/**
 * The crew's targets and limits. Commands come from docs/PLAN.md.
 * Phase 1 audits confs.tech only; theSVG and KanaDojo are listed but disabled until phase 3.
 */
const config: CrewConfigInput = {
  model: "anthropic:claude-haiku-5-5",
  pageCap: 40,
  runsDir: "runs",
  timeouts: {
    installMs: 10 * 60_000,
    buildMs: 10 * 60_000,
    serveReadyMs: 2 * 60_000,
    pageLoadMs: 45_000,
    stepMs: 90 * 60_000,
  },
  targets: [
    {
      name: "confs.tech",
      enabled: true,
      folder: "targets/confs.tech",
      install: "npm ci",
      build: "npm run build",
      buildOutput: "build",
      // The built site, served statically with SPA fallback (as static.json does in production).
      serve: { kind: "static", dir: "build", spaFallback: true },
      port: 4101,
      baseUrl: "http://localhost:4101",
      fork: "Marvelousmicheal/confs.tech",
      sonarProjectKey: "Marvelousmicheal_confs.tech",
      seedPages: ["/", "/javascript"],
      sourceDirs: ["src", "public"],
    },
    {
      name: "thesvg",
      enabled: false,
      folder: "targets/thesvg",
      install: "pnpm install --frozen-lockfile",
      build: "pnpm run build",
      buildOutput: "out",
      // `next start` does not work with `output: "export"`, so serve out/ statically.
      serve: { kind: "static", dir: "out", spaFallback: false },
      port: 4102,
      baseUrl: "http://localhost:4102",
      fork: "Marvelousmicheal/thesvg",
      sonarProjectKey: "Marvelousmicheal_thesvg",
      seedPages: ["/", "/icon/github"],
      sourceDirs: ["src", "public"],
      env: { NEXT_TELEMETRY_DISABLED: "1" },
    },
    {
      name: "kana-dojo",
      enabled: false,
      folder: "targets/kana-dojo",
      install: "npm ci",
      build: "npm run build",
      buildOutput: ".next",
      serve: { kind: "command", command: "npx next start -p 4103" },
      port: 4103,
      baseUrl: "http://localhost:4103",
      fork: "Marvelousmicheal/kana-dojo",
      sonarProjectKey: "Marvelousmicheal_kana-dojo",
      seedPages: ["/", "/kana"],
      sourceDirs: ["app", "features", "shared", "src", "public"],
      env: { NEXT_TELEMETRY_DISABLED: "1" },
    },
  ],
};

export default config;
