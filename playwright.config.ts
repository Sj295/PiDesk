import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "e2e",
  workers: 1,
  timeout: 65000,
  use: {
    baseURL: "http://127.0.0.1:" + process.env.WEB_PORT,
    viewport: { width: 1440, height: 900 },
    locale: "zh-CN",
    timezoneId: "Asia/Shanghai",
    trace: "off",
    video: { mode: "on", size: { width: 1440, height: 900 } },
  },
  reporter: "list",
});
