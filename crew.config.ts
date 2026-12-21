import { DEFAULT_BLOCKED_PATHS } from "./src/config/fixScope.js";
import type { CrewConfigInput } from "./src/config/schema.js";

// Commands come from docs/PLAN.md. pageCap applies to each target.
const config: CrewConfigInput = {
  model: "anthropic:claude-haiku-5-5",
  pageCap: 40,
  fixesPerTurn: 1,
  waitForReset: false,
  runsDir: "runs",
  timeouts: {
    installMs: 10 * 60_000,
    buildMs: 10 * 60_000,
    serveReadyMs: 2 * 60_000,
    pageLoadMs: 45_000,
    stepMs: 90 * 60_000,
    fixStepMs: 6 * 60 * 60_000,
  },
  // Tonight's tests use the Claude plan; for the overnight run switch providerProfile to an
  // Anthropic API key profile in Tirion (or set CREW_FIXER_PROFILE).
  fixer: {
    providerProfile: "claude-plan",
    model: "claude-sonnet-5-5",
    timeoutMs: 30 * 60_000,
    maxAttempts: 2,
  },
  gatekeeper: {
    sonarTimeoutMs: 15 * 60_000,
    sonarPollMs: 20_000,
    testMs: 10 * 60_000,
  },
  // Per target, allowedPaths defaults to its sourceDirs plus public/**, and blockedPaths to build
  // and deploy files plus any file its build or serve command names.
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
      // The built site, served statically with SPA fallback (as static.json does in production).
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
