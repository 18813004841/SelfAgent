// Run with Node 22+ and Playwright. Set CHAT_BROWSER_CHANNEL=chrome to use installed Chrome.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";

const {chromium} = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({channel: process.env.CHAT_BROWSER_CHANNEL});
const origin = "http://127.0.0.1:18888";
const agent = "http://127.0.0.1:18991";
const web = new URL("../web/", import.meta.url);
const cors = {"access-control-allow-origin": origin, "access-control-allow-headers": "content-type"};
const longText = "进度" + "x".repeat(300);
const png = {
  name:"test.png", mimeType:"image/png",
  buffer:Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=", "base64"),
};
const note = {name:"构建 37.txt", mimeType:"text/plain", buffer:Buffer.from("失败阶段 = 编译\r\n路径中有空格\n")};
const encodedNote = {name:note.name, data:note.buffer.toString("base64")};

function checkAttachments(body, images = true) {
  assert.deepEqual(body.files, [encodedNote]);
  assert.deepEqual(body.images ?? [], images ? ["data:image/png;base64," + png.buffer.toString("base64")] : []);
}

async function drop(input, {images = true, onForm = false, oversized = false} = {}) {
  const items = (images ? [png, note] : [note]).map(file => ({
    name:file.name, type:file.mimeType, data:file.buffer.toString("base64"),
  }));
  const result = await input.evaluate((field, {items, onForm, oversized}) => {
    const form = field.form;
    const target = onForm ? form : field;
    const dataTransfer = new DataTransfer();
    for (const {name, type, data} of items) {
      const bytes = oversized ? new Uint8Array(32 * 1024 * 1024 + 1) : Uint8Array.from(atob(data), char => char.charCodeAt(0));
      dataTransfer.items.add(new File([bytes], name, {type}));
    }
    const fire = type => target.dispatchEvent(new DragEvent(type, {bubbles:true, cancelable:true, dataTransfer}));
    fire("dragenter");
    const over = !fire("dragover") && form.classList.contains("chat-dragging");
    const handled = !fire("drop") && !form.classList.contains("chat-dragging");
    return {over, handled, pickers:form.querySelectorAll("input[type=file]").length};
  }, {items, onForm, oversized});
  assert.deepEqual(result, {over:true, handled:true, pickers:1});
  if (oversized) return;
  const page = input.page();
  await page.locator(".codex-images .codex-file").getByText(note.name, {exact:true}).waitFor();
  if (images) await page.locator(".codex-images img").waitFor();
}

async function check(name, input, reply, exercise) {
  const page = await browser.newPage({serviceWorkers: "block", reducedMotion: "reduce"});
  page.setDefaultTimeout(6500);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  // Only serve local assets and explicit fixtures. No real network fallback, even on test failures.
  await page.route("**/*", async route => {
    const request = route.request();
    const url = new URL(request.url());
    const path = url.pathname;
    try {
      if (path === "/") {
        const html = await readFile(new URL("pages/" + name + ".html", web), "utf8");
        return route.fulfill({contentType: "text/html", body: `<!doctype html><html lang="zh-CN">
          <meta charset="utf-8"><link rel="stylesheet" href="/assets/css/app.css">
          <main><header id="titlebar">工作台</header><section id="content">${html}</section></main></html>`});
      }
      if (path.startsWith("/assets/")) {
        const body = await readFile(new URL(path.slice(1), web));
        return route.fulfill({contentType: path.endsWith(".css") ? "text/css" : "text/javascript", body});
      }
      assert.equal(url.origin, path.startsWith("/api/local-codex/") || path === "/api/central-client/status" ? agent : origin);
      if (request.method() === "OPTIONS") return route.fulfill({headers: cors, status: 204});
      const result = await reply(path, request.postDataJSON(), request);
      assert.ok(result, "Unexpected request " + request.method() + " " + path);
      if (typeof result === "string") return route.fulfill({contentType:"application/x-ndjson", body:result});
      return route.fulfill({headers:cors, json:{ok:true, ...result}});
    } catch (error) {
      errors.push(error.message);
      await route.abort();
    }
  });
  try {
    await page.goto(origin);
    // Direct mounting exercises the two maintenance-locked modules without changing app navigation.
    await page.evaluate(async name => {
      window.__analysisTaskId = "task";
      const pending = new Set();
      const start = window.setInterval, stop = window.clearInterval;
      window.setInterval = (...args) => { const timer = start(...args); pending.add(timer); return timer; };
      window.clearInterval = timer => { pending.delete(timer); stop(timer); };
      const module = await import("/assets/js/pages/" + name + ".js");
      window.unloadPage = () => { module.unmount(); return pending.size; };
      await module.mount(document.querySelector("#content"), new URLSearchParams("id=task"));
    }, name);
    await exercise(page, page.locator(input));
    // Leave a mixed draft in the tray so the layout checks also cover the remove buttons.
    if (name !== "jenkins") await drop(page.locator(input));
    for (const [width, height] of [[320,568], [390,844], [768,900], [768,650], [900,600], [1024,650], [1024,900], [1366,768], [1440,900]]) {
      await page.setViewportSize({width, height});
      for (const skin of ["default", "cosmos"]) {
        await page.evaluate(skin => { document.documentElement.dataset.skin = skin; }, skin);
        // Wait for the new media and container queries to settle after crossing a breakpoint.
        await page.waitForFunction(input => {
          const field = document.querySelector(input);
          const {left, right, width} = field.getBoundingClientRect();
          // A panel can cover the composer without increasing the page width.
          for (const control of [field, ...field.form.querySelectorAll("button")]) {
            if (control.closest("[hidden]")) continue;
            control.scrollIntoView({block:"center", behavior:"instant"});
            const rect = control.getBoundingClientRect();
            const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
            if (!control.contains(hit)) return false;
          }
          const logHeight = document.querySelector(".chat-messages").clientHeight;
          return document.documentElement.scrollWidth <= innerWidth && left >= 0 && right <= innerWidth &&
            width > 50 && logHeight >= 60;
        }, input, {timeout:2000}).catch(error => {
          throw new Error(`${name} ${width}×${height} ${skin}: check message height and composer visibility`, {cause:error});
        });
      }
    }
    assert.equal(await page.evaluate(() => window.unloadPage()), 0, "Timers must stop on unmount");
    assert.deepEqual(errors, []);
    console.log(name, "passed");
  } catch (error) {
    console.error(name, errors, (await page.locator("#content").innerText()).slice(-500));
    throw error;
  } finally {
    await page.close();
  }
}

async function central() {
  const sessions = [
    {id:"a", title:"记录甲", state:"进行中", messages:[{role:"assistant", html:
      '<small class="assistant-trace"><b>工具</b> 检查</small><div class="assistant-final-response">历史 &amp; 结果</div><img src="/unsafe" onerror="window.unsafe=1">'}]},
    {id:"b", title:"记录乙", state:"进行中", messages:[], codex_session_id:"thread-b"},
  ];
  let requests = 0;
  const gate = Promise.withResolvers();
  await check("central-server", "#central-ai-input", async (path, body) => {
    if (path === "/api/central-ai/sessions") return {sessions};
    if (path === "/api/central-ai/sessions/b") {
      assert.ok(!JSON.stringify(body).includes(encodedNote.data), "File data must not be stored in session history");
      return {session:Object.assign(sessions[1], body)};
    }
    if (path === "/api/central-ai/chat-stream") {
      requests++;
      assert.equal(body.session_id, "thread-b");
      if (requests === 1) {
        assert.equal(body.images?.length ?? 0, 0);
        assert.equal(body.files?.length ?? 0, 0);
      } else checkAttachments(body);
      // The second response deliberately ends without a completion frame.
      if (requests === 2) return '{"type":"event","event":{"type":"turn.started"}}\n';
      if (requests === 3) return '{"type":"complete","reply":"重试成功","session_id":"thread-b"}\n';
      await gate.promise;
      return [
        {type:"event", event:{type:"item.started", item:{text:"正在读取"}}},
        {type:"complete", reply:longText, session_id:"thread-b"},
      ].map(event => JSON.stringify(event)).join("\n");
    }
    if (path === "/api/central-server/connections") return {workers:[]};
    if (["/api/central-server/status", "/api/central-client/status"].includes(path)) return {running:true, port:18765};
  }, async (page, input) => {
    const log = page.locator("#central-ai-messages");
    const choose = title => page.locator(".session-item").filter({hasText:title}).click();
    assert.match(await log.innerText(), /历史 & 结果/);
    assert.equal(await log.locator("img").count(), 0);
    await input.fill("保留草稿");
    await drop(input);
    assert.equal(requests, 0);
    await choose("记录乙");
    assert.equal(await input.inputValue(), "");
    assert.equal(await page.locator(".codex-images > *").count(), 0);
    await input.fill("查询");
    await page.locator("#central-ai-form").evaluate(form => { form.requestSubmit(); form.requestSubmit(); });
    await page.waitForFunction(() => document.querySelector("#central-ai-input").disabled);
    await choose("记录甲");
    gate.resolve();
    assert.equal(await input.inputValue(), "保留草稿");
    assert.equal(await page.locator(".codex-images img").count(), 1);
    assert.equal(await page.locator(".codex-images .codex-file").count(), 1);
    await choose("记录乙");
    await log.getByText(longText).waitFor();
    assert.match(await log.innerText(), /正在读取/);
    assert.equal(requests, 1);
    await input.fill("断流时保留");
    await drop(input, {onForm:true});
    await page.click("#central-ai-form [type=submit]");
    await page.locator("#central-ai-status, #central-ai-messages").filter({hasText:"中断"}).first().waitFor();
    await page.locator("#central-ai-input:enabled").waitFor();
    assert.equal(await input.inputValue(), "断流时保留");
    assert.equal(requests, 2);
    assert.equal(await page.locator(".codex-images > *").count(), 2);
    await page.click("#central-ai-form [type=submit]");
    await log.getByText("重试成功").waitFor();
    await page.locator(".codex-images:empty").waitFor({state:"attached"});
    assert.equal(requests, 3);
  });
}

async function imageLimits(page, picker, tray) {
  // Build the boundary files in the browser, keeping large byte arrays out of the test transport.
  await picker.evaluate((field, header) => {
    const image = new Uint8Array(10 * 1024 * 1024);
    image.set(header);
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([image], "limit.png", {type:"image/png"}));
    dataTransfer.items.add(new File([image, new Uint8Array(1)], "over.png", {type:"image/png"}));
    field.form.dispatchEvent(new DragEvent("drop", {bubbles:true, cancelable:true, dataTransfer}));
  }, [...png.buffer]);
  const error = tray.locator(".attachment-error");
  await tray.locator('img[alt="limit.png"]').waitFor();
  await error.filter({hasText:/10\s*M/}).waitFor();
  assert.equal(await tray.locator("img").count(), 1);
  await error.click();
  await tray.locator("button").click();

  await picker.setInputFiles(Array.from({length:20}, (_, i) => ({...png, name:i + ".png"})));
  await tray.locator("img").nth(19).waitFor();
  assert.equal(await error.count(), 0);
  await picker.setInputFiles({...png, name:"extra.png"});
  await error.filter({hasText:"20"}).waitFor();
  assert.equal(await tray.locator("img").count(), 20);
  // An invalid attachment blocks submission until removed, without discarding the others.
  await page.locator("#server-codex-form").evaluate(form => form.requestSubmit());
  assert.ok(await error.evaluate(node => document.activeElement === node));
  await error.click();
  await page.click("#server-codex-form [type=submit]");
  await page.getByText("已收到 20 张图片").waitFor();
  assert.equal(await tray.locator("button").count(), 0);
}

async function server() {
  const session = {id:"one", title:"服务器会话", messages:[], running:false};
  let created = false, polls = 0;
  await check("server-codex", "#server-codex-input", (path, body, request) => {
    if (body) assert.equal(request.headers()["x-workbench-action"], "server-codex");
    if (path === "/api/server-maintenance/codex/sessions") {
      if (body) { created = true; return {id:session.id}; }
      return {sessions:created ? [session] : []};
    }
    if (path === "/api/server-maintenance/codex/sessions/one/rename") {
      session.title = body.title;
      return {title:session.title};
    }
    if (path === "/api/server-maintenance/codex/sessions/one") {
      if (body) {
        if (body.images?.length === 20) {
          assert.ok(body.images.every(image => image === "data:image/png;base64," + png.buffer.toString("base64")));
          session.messages.push({role:"user", text:body.message}, {role:"assistant", text:"已收到 20 张图片"});
          return {};
        }
        if (session.messages.length) {
          checkAttachments(body, false);
          assert.ok(body.message.trim());
          session.messages.push({role:"user", text:body.message}, {role:"assistant", text:"已收到普通文件"});
          return {};
        }
        checkAttachments(body);
        assert.equal(body.message, "检查工程");
        session.running = true;
        session.messages.push({role:"user", text:body.message, progress:[{type:"event", text:"已开始检查"}]});
        return {};
      }
      if (session.running && ++polls === 2) {
        session.running = false;
        session.messages.push({role:"assistant", text:longText});
      }
      return {session};
    }
  }, async (page, input) => {
    assert.ok(await input.isDisabled());
    await page.click("#server-codex-new");
    await page.click("#server-codex-rename");
    await page.fill("#server-codex-name", "改名后");
    await page.press("#server-codex-name", "Enter");
    await page.locator("#server-codex-title").filter({hasText:"改名后"}).waitFor();
    await page.click("#server-codex-delete");
    await page.locator("#server-codex-delete-confirm").waitFor();
    await page.keyboard.press("Escape");
    assert.ok(await page.locator("#server-codex-delete-confirm").isHidden());
    await input.fill("检查工程");
    await drop(input, {images:false, oversized:true});
    const tray = page.locator(".codex-images");
    await tray.getByText(/32\s*M|超出|超过/).waitFor();
    await page.click("#server-codex-form [type=submit]");
    assert.equal(session.messages.length, 0);
    await tray.locator("button").click();
    const picker = page.locator('#server-codex-form input[type=file]');
    await picker.setInputFiles(Array.from({length:32}, (_, i) => ({...note, name:i + ".txt"})));
    await picker.setInputFiles(note);
    await tray.locator(".attachment-error").filter({hasText:"32"}).waitFor();
    assert.equal(await tray.locator(".attachment-error").count(), 1);
    await tray.evaluate(node => {
      for (let i = 0; i < 33; i++) node.firstElementChild.click();
    });
    await picker.setInputFiles([png, note]);
    await page.locator(".codex-images img").waitFor();
    await tray.locator(".codex-file").waitFor();
    await tray.locator("button").first().click();
    await tray.locator("button").click();
    await drop(input);
    assert.equal(session.messages.length, 0);
    await page.click("#server-codex-form [type=submit]");
    await page.getByText(/已开始检查/).waitFor();
    assert.ok(await input.isDisabled());
    await page.getByText(longText).waitFor();
    assert.equal(await input.inputValue(), "");
    assert.ok(await input.isEnabled());
    assert.equal(await tray.locator("button").count(), 0);
    await drop(input, {images:false});
    await page.click("#server-codex-form [type=submit]");
    await page.getByText("已收到普通文件").waitFor();
    assert.equal(await tray.locator("button").count(), 0);
    await imageLimits(page, picker, tray);
  });
}

async function analysis() {
  const task = {id:"task", status:"completed", codex_session_id:"thread", log_path:"sample.log", chat:[]};
  const gate = Promise.withResolvers();
  const changes = [];
  await check("package-error-analysis-task", "#analysis-chat-input", async (path, body) => {
    if (path === "/api/package-error-analysis/chat") {
      assert.equal(body.task_id, task.id);
      checkAttachments(body);
      assert.ok(body.message.trim(), "Attachment-only messages need a fallback prompt");
      task.chat_running = true;
      task.chat.push({role:"user", text:body.message});
      await gate.promise;
      task.chat_running = false;
      task.chat.push({role:"assistant", text:longText});
      return {task};
    }
    if (path === "/api/package-error-analysis/pause") {
      changes.push(body.paused);
      task.pause_requested = body.paused;
      return {task};
    }
    if (path === "/api/package-error-analysis/tasks/task") return {task};
  }, async (page, input) => {
    await drop(input, {onForm:true});
    assert.equal(await input.inputValue(), "");
    assert.equal(task.chat.length, 0);
    await page.click("#analysis-chat-send");
    await page.click("#pause-analysis");
    await page.locator("#pause-analysis").filter({hasText:"继续"}).click();
    await page.locator("#pause-analysis").filter({hasText:"暂停"}).waitFor();
    gate.resolve();
    await page.getByText(longText).waitFor();
    assert.deepEqual(changes, [true, false]);
    assert.ok(await input.isEnabled());
    assert.equal(await page.locator(".codex-images > *").count(), 0);
  });
}

async function jenkins() {
  await check("jenkins", "#bc-query", (path, body) => {
    assert.equal(body, null, "Matching a Jenkins card must not submit a build");
    if (path === "/api/auth/session") return {user:{modules:["manage"]}};
    if (path === "/api/jenkins") return {servers:[]};
    if (path === "/api/jenkins/cards/progress") return {items:[]};
    if (path === "/api/jenkins/cards") return {cards:[{
      id:"build", name:"37包", aliases:"示例", modes:{test:{url:"https://example.invalid/job/", skipped:[], fields:[]}},
    }]};
  }, async (page, input) => {
    assert.equal(await page.locator("#bc-ask input[type=file]").count(), 0);
    await input.fill("帮我打一个 37 测试包");
    await input.press("Enter");
    await page.locator("#bc-panel").getByText("运行测试包").waitFor();
    await input.fill(longText);
    await input.press("Enter");
    await page.locator("#bc-thread").getByText(/未找到匹配项/).waitFor();
  });
}

async function singleTurn() {
  let attempts = 0;
  await check("openai-agent", "#agent-chat-input", (path, body) => {
    if (path === "/api/openai-agent/status") return {running:true};
    if (path === "/api/openai-agent/chat") {
      assert.equal(body.model, "gpt-5.6-sol");
      checkAttachments(body, false);
      return ++attempts === 1 ? {ok:false, error:"测试失败"} : {answer:longText};
    }
  }, async (page, input) => {
    await page.selectOption("#agent-chat-model", "gpt-5.6-sol");
    await input.fill("提问");
    await drop(input, {images:false});
    await page.click("#agent-chat-send");
    await page.getByText(/测试失败/).waitFor();
    assert.equal(await input.inputValue(), "提问");
    assert.equal(await page.locator(".codex-file").count(), 1);
    await page.click("#agent-chat-send");
    await page.getByText(longText).waitFor();
    assert.match(await page.innerText("#agent-chat-status"), /耗时/);
    assert.equal(await page.locator(".codex-file").count(), 0);
  });
}

async function local() {
  const task = {id:"task", name:"工作区", cwd:"fixture", status:"idle", messages:[], skill_paths:["test/SKILL.md"]};
  await check("local-codex-task", "#codex-task-prompt", (path, body) => {
    if (path === "/api/local-codex/tasks") return {tasks:[task], supports_attachments:true};
    if (path === "/api/local-codex/task" && body) {
      assert.match(body.prompt, /test\/SKILL.md/);
      checkAttachments(body);
      task.status = "running";
      task.messages.push({role:"user", content:body.prompt});
      return {task_id:task.id, status:"running"};
    }
    if (path === "/api/local-codex/task/cancel") {
      assert.equal(body.id, task.id);
      task.status = "cancelled";
      return {task_id:task.id, status:"cancelling"};
    }
    if (path === "/api/local-codex/task") return {task:{...task, events:[]}};
  }, async (page, input) => {
    await input.fill("检查 @test");
    await page.click("#codex-task-skill-menu button");
    await drop(input);
    await page.click("#codex-task-submit");
    await page.click("#codex-task-cancel");
    await page.locator("#codex-task-status").filter({hasText:"已取消"}).waitFor();
    assert.ok(await page.locator("#codex-task-submit").isEnabled());
    assert.equal(await page.locator(".codex-images > *").count(), 0);
  });
}

try {
  console.log("Chromium", browser.version());
  const results = await Promise.allSettled([central(), server(), analysis(), jenkins(), singleTurn(), local()]);
  const failures = results.filter(result => result.status === "rejected");
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), "Chat browser checks failed");
} finally {
  await browser.close();
}
