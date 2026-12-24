import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile } from "node:fs/promises";

const { chromium } = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  page.setDefaultTimeout(4000);
  const web = new URL("../web/", import.meta.url);
  const html = await readFile(new URL("pages/code-review.html", web), "utf8");
  let task = { project_path: "", branch: "main", skill_paths: ["skills"] };
  let choice = { ok: true, project_path: "/K2 工程" };
  await page.route("**/*", async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/") return route.fulfill({ contentType: "text/html", body: html });
    if (path.startsWith("/assets/")) return route.fulfill({ path: new URL(path.slice(1), web).pathname });
    if (path.endsWith("/choose")) {
      assert.equal(route.request().postDataJSON().current_path, task.project_path);
      return route.fulfill({ status: choice.ok ? 200 : 500, json: choice });
    }
    if (path.endsWith("/config")) {
      task = route.request().postDataJSON();
      assert.equal(task.schedule_id, "k2");
    } else if (!path.endsWith("/k2")) return route.abort();
    return route.fulfill({ json: { ok: true, task } });
  });
  await page.goto("http://workbench.test/");
  await page.evaluate(async () => {
    window.__selectedTaskId = "k2";
    await (await import("/assets/js/pages/code-review.js")).mount();
  });
  const input = page.locator("#review-project-path");
  const choose = page.locator("#review-choose");
  const feedback = page.locator("#review-choose-msg");
  await choose.click();
  await feedback.getByText(/请保存配置/).waitFor();
  assert.equal(await input.inputValue(), "/K2 工程");
  await page.click("#review-save");
  await page.getByText("配置已保存").waitFor();
  assert.equal(task.project_path, "/K2 工程");
  choice = { ok: true, project_path: "" };
  await choose.click();
  await feedback.getByText(/已取消/).waitFor();
  choice = { ok: false, error: "窗口无法打开" };
  await choose.click();
  await feedback.getByText(/窗口无法打开/).waitFor();
  assert.equal(await input.inputValue(), task.project_path);
  assert.ok(await choose.isEnabled());
  choice = { ok: true, project_path: "/K2 工程/skills" };
  await page.click(".review-skill-row button:first-of-type");
  await page.locator("#review-skill-paths").getByText(/请保存配置/).waitFor();
  assert.equal(await page.inputValue(".review-skill-row input"), choice.project_path);
} finally {
  await browser.close();
}
