import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  timeout: 30000,
  use: {
    baseURL: "http://127.0.0.1:23175",
    trace: "retain-on-failure",
  },
  webServer: {
    command: "pnpm dev",
    url: "http://127.0.0.1:23175",
    reuseExistingServer: true,
    env: {
      PORT: "23175",
      BASE_PATH: "/",
      API_PROXY_TARGET: "http://127.0.0.1:18080",
    },
  },
});
