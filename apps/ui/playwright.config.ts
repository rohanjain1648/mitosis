import { defineConfig } from "@playwright/test";
import { existsSync } from "node:fs";
import path from "node:path";

// Reuse an already-cached Chromium when Playwright's pinned build is absent (spike R5); PW_CHROMIUM overrides.
const cached = path.join(process.env.LOCALAPPDATA || "", "ms-playwright", "chromium_headless_shell-1255", "chrome-headless-shell-win64", "chrome-headless-shell.exe");
const executablePath = process.env.PW_CHROMIUM || (existsSync(cached) ? cached : undefined);

export default defineConfig({
  testDir: "e2e",
  timeout: 120000,
  workers: 1,
  globalSetup: "./e2e/global-setup.ts",
  use: { baseURL: "http://localhost:5173", launchOptions: { executablePath } },
  webServer: { command: "npx vite --port 5173 --strictPort", url: "http://localhost:5173", reuseExistingServer: true, timeout: 120000 },
});
