import { defineConfig } from "@playwright/test";

const url = "http://127.0.0.1:4173";

export default defineConfig({
  testDir: "./tests",
  use: {
    baseURL: url,
    locale: "en-US",
    launchOptions: {
      executablePath: process.env.FILESCAPE_CHROMIUM_PATH,
    },
  },
  webServer: {
    command: "node node_modules/vite/bin/vite.js preview --host 127.0.0.1 --port 4173 --strictPort --bypass-lock",
    url,
  },
});
