import { DEFAULT_BLOCKED_PATHS } from "./src/config/fixScope.js";
import type { CrewConfigInput } from "./src/config/schema.js";

const config: CrewConfigInput = {
  model: "anthropic:claude-haiku-5-5",
  pageCap: 40,
  fixesPerTurn: 1,
  waitForReset: false,
  // theSVG's out/ alone is 3.7 GB.
  minFreeDiskGb: 8,
  runsDir: "runs",
  timeouts: {
    installMs: 10 * 60_000,
    buildMs: 10 * 60_000,
    serveReadyMs: 2 * 60_000,
    pageLoadMs: 45_000,
    stepMs: 90 * 60_000,
    fixStepMs: 6 * 60 * 60_000,
    pageAuditMs: 4 * 60_000,
    browserMs: 60_000,
    fetchMs: 15_000,
    serverStopMs: 10_000,
    gitMs: 2 * 60_000,
    gitNetworkMs: 5 * 60_000,
    ghMs: 2 * 60_000,
    plugTestRunMs: 12 * 60 * 60_000,
  },
  // For the overnight run, switch to an Anthropic API key profile in Tirion (or set CREW_FIXER_PROFILE).
  fixer: {
    providerProfile: "claude-plan",
    model: "claude-sonnet-5-5",
    timeoutMs: 30 * 60_000,
    maxAttempts: 2,
  },
  gatekeeper: {
    sonarTimeoutMs: 15 * 60_000,
    sonarPollMs: 20_000,
    sonarRequestMs: 30_000,
    testMs: 10 * 60_000,
  },
  fixScope: {
    maxChangedFiles: 3,
    maxChangedLines: 80,
  },
  targets: [
    {
      name: "confs.tech",
      enabled: true,
      folder: "targets/confs.tech",
      install: "npm ci",
      build: "npm run build",
      buildOutput: "build",
      // Production's static.json has the same SPA fallback.
      serve: { kind: "static", dir: "build", spaFallback: true },
      port: 4101,
      baseUrl: "http://localhost:4101",
      fork: "Marvelousmicheal/confs.tech",
      sonarProjectKey: "Marvelousmicheal_confs.tech",
      seedPages: ["/", "/javascript"],
      sourceDirs: ["src", "public"],
      rendering: "client",
    },
    {
      name: "thesvg",
      enabled: true,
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
      seedPages: ["/", "/icon/github", "/icon/react", "/icon/typescript", "/icon/vercel"],
      sourceDirs: ["src", "public"],
      rendering: "server",
      env: { NEXT_TELEMETRY_DISABLED: "1" },
      fixScope: {
        allowedPaths: ["src/**", "public/**"],
        // src/scripts holds the build's generator scripts, not page code.
        blockedPaths: [...DEFAULT_BLOCKED_PATHS, "src/scripts/**"],
      },
      generatedPaths: [
        "public/llms-full.txt",
        "src/data/drawio-library-counts.json",
        "src/data/excalidraw-library-counts.json",
        "src/data/thesvg-version.json",
      ],
      // The generator chain plus `next build` of ~9,700 pages takes ~1 min 40 s here; leave room on a slow night.
      buildTimeoutMs: 20 * 60_000,
      // `test` runs the brand and UI suites of every workspace package, far longer than the crew default.
      testTimeoutMs: 30 * 60_000,
    },
    {
      name: "kana-dojo",
      enabled: true,
      folder: "targets/kana-dojo",
      install: "npm ci",
      build: "npm run build",
      buildOutput: ".next",
      serve: { kind: "command", command: "npx next start -p 4103" },
      port: 4103,
      baseUrl: "http://localhost:4103",
      fork: "Marvelousmicheal/kana-dojo",
      sonarProjectKey: "Marvelousmicheal_kana-dojo",
      seedPages: ["/", "/kana", "/kanji", "/vocabulary"],
      sourceDirs: ["app", "features", "widgets", "entities", "shared", "core", "public"],
      rendering: "server",
      env: { NEXT_TELEMETRY_DISABLED: "1" },
      fixScope: {
        allowedPaths: ["app/**", "features/**", "widgets/**", "entities/**", "shared/**", "core/**", "public/**"],
      },
      // postbuild runs next-sitemap, which rewrites both files with production URLs.
      generatedPaths: ["public/sitemap.xml", "public/robots.txt"],
      // A cold build downloads many Google Fonts and can stall on a slow connection.
      buildTimeoutMs: 20 * 60_000,
    },
  ],
};

export default config;
