// Run with Node 22+ and Playwright. Set CHAT_BROWSER_CHANNEL=chrome to use installed Chrome.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";

const {chromium} = createRequire(import.meta.url)("playwright");
const browser = await chromium.launch({channel: process.env.CHAT_BROWSER_CHANNEL, executablePath:process.env.CHAT_BROWSER_PATH});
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
        {type:"event", event:{type:"output", text:"Reading prompt from stdin..."}},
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
    assert.doesNotMatch(await log.innerText(), /正在读取/);
    await log.locator(".chat-progress summary").click();
    assert.match(await log.innerText(), /正在读取/);
    assert.doesNotMatch(await log.innerText(), /Reading prompt/);
    assert.equal(requests, 1);
    await input.fill("断流时保留");
    await drop(input, {onForm:true});
    await page.click("#central-ai-form [type=submit]");
    await page.locator("#central-ai-status, #central-ai-messages").filter({hasText:"中断"}).first().waitFor();
    await page.locator("#central-ai-input:enabled").waitFor();
    assert.equal(await input.inputValue(), "断流时保留");
    assert.equal(requests, 2);
    assert.doesNotMatch(await log.innerText(), /正在读取/);
    await log.locator(".chat-progress summary").last().click();
    assert.match(await log.innerText(), /turn.started/);
    assert.doesNotMatch(await log.innerText(), /正在读取/);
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

async function checkParameterRows(card) {
  const layout = await card.locator(".cc-field:visible").evaluateAll(rows => rows.map(row => {
    const label = row.querySelector(".cc-caption");
    const control = row.querySelector(".cc-control,.cc-choices,.cc-upload");
    const l = label.getBoundingClientRect(), c = control.getBoundingClientRect();
    return {name:label.textContent, left:l.left, right:l.right, x:c.left, y:c.top, top:l.top, end:row.getBoundingClientRect().bottom};
  }));
  assert.ok(layout.length);
  for (const [i,f] of layout.entries()) {
    assert.ok(f.name.endsWith("："), f.name);
    assert.ok(f.x >= f.right && Math.abs(f.y-f.top)<2, JSON.stringify(f));
    if (i) assert.ok(f.top >= layout[i-1].end, f.name);
  }
}

async function pluginCards() {
  const page = await browser.newPage();
  page.setDefaultTimeout(3500);
  try {
    const html = await readFile(new URL("../../../plugins/codex-workbench-marketplace/plugins/codex-workbench/index.html",web),"utf8");
    await page.route("**/*",route=>route.abort());
    await page.setContent(html);
    await page.evaluate(()=>{
      const script=document.querySelector("script").textContent;
      // Exercise the packaged request renderer without starting a real session.
      const shared=script.split("/* BEGIN SHARED CHAT */")[1].split("/* END SHARED CHAT */")[0];
      const renderer=script.slice(script.indexOf("const pendingPanels ="),script.indexOf("function appendTraceTiming"));
      const box=document.createElement("div");
      document.body.replaceChildren(box);
      window.calls=[];
      window.render=new Function("$","call","scrollHistory",shared+"\n"+renderer+"\nreturn renderRequests")(
        ()=>box, async(name,payload)=>{calls.push({name,payload});},()=>{});
      window.approval={id:1,method:"item/commandExecution/requestApproval",params:{command:"echo example"}};
      window.ask={id:2,method:"item/tool/requestUserInput",params:{questions:[
        {id:"build",question:"版本号"},{id:"platform",question:"平台",options:[{label:"iOS"},{label:"Android"}]}
      ]}};
      render([approval,ask]);
    });
    await checkParameterRows(page.locator(".chat-request").last());
    await page.getByLabel("版本号").fill("2.0");
    await page.getByText("授权",{exact:true}).click();
    await page.evaluate(()=>render([ask]));
    await page.getByLabel("iOS").check();
    await page.getByText("确认提交").click();
    await page.evaluate(()=>render([approval],"frontend"));
    await page.getByText("拒绝").click();
    assert.deepEqual(await page.evaluate(()=>window.calls),[
      {name:"analysis_respond",payload:{id:1,decision:"accept"}},
      {name:"analysis_respond",payload:{id:2,answers:{build:{answers:["2.0"]},platform:{answers:["iOS"]}}}},
      {name:"frontend_respond",payload:{id:1,decision:"decline"}},
    ]);
    console.log("plugin cards passed");
  } finally { await page.close(); }
}

async function cards() {
  const block = data => "~~~chat-card\n" + JSON.stringify(data) + "\n~~~";
  const session = {id:"cards", title:"参数确认", messages:[{role:"assistant",text:block({
    type:"form",title:"测试包 <img src=x>",fields:[
      {id:"version",type:"version",label:"版本号"},
      {id:"url",type:"url",label:"下载地址"},
      {id:"mode",type:"radio",label:"模式",options:["测试","正式"],default:"测试"},
      {id:"platform",type:"multi",label:"平台",options:["Android","iOS"]},
      {id:"count",type:"number",min:0,max:10,label:"次数",default:0},
      {id:"uid",type:"text",label:"玩家ID：",default:"1234567890123456789"},
      {id:"path",type:"path",label:"工程目录",default:"D:/Demo"},
      {id:"server",type:"select",label:"服务器",options:["测试服","正式服"],default:"测试服"},
      {id:"date",type:"date",label:"日期",default:"2026-12-17"},
      {id:"time",type:"time",label:"时间",default:"09:30"},
      {id:"when",type:"datetime-local",label:"执行时间",default:"2026-12-17T09:30"},
      {id:"memo",type:"textarea",label:"备注",required:false},
      {id:"list",type:"list",label:"分支列表",default:["a","b"]},
      {id:"extra",type:"boolean",label:"高级设置"},
      {id:"json",type:"json",label:"配置",showIf:{id:"extra",value:true}},
      {id:"log",type:"file",label:"日志"}
    ]
  })}]};
  let attempts = 0;
  await check("server-codex","#server-codex-input",(path,body)=>{
    if (path.endsWith("/sessions")) return {sessions:[session]};
    assert.ok(path.endsWith("/cards"));
    if (!body) return {session};
    if (++attempts === 1) return {ok:false,error:"模拟失败"};
    if (attempts === 2) {
      assert.deepEqual(body.files,[encodedNote]);
      assert.deepEqual(JSON.parse(body.message.slice(body.message.indexOf("{"))),
        {version:"1.0",url:"https://example.com/test",mode:"测试",platform:["iOS"],count:0,
          uid:"1234567890123456789",path:"D:/Demo",server:"测试服",date:"2026-12-17",time:"09:30",
          when:"2026-12-17T09:30",memo:"",list:["a","b"],extra:false,log:[note.name]});
    } else assert.match(body.message,/已拒绝/);
    session.messages.push({role:"user",text:body.message},{role:"assistant",text:attempts===2 ?
      block({type:"confirm",title:"继续打包",description:"提交到测试队列"}) : "已停止"});
    return {};
  },async(page,input)=>{
    const card=page.locator(".chat-request");
    await card.waitFor();
    for (const width of [320,390,768,1024,1440]) {
      await page.setViewportSize({width,height:840});
      assert.ok(await card.evaluate(node=>node.scrollWidth<=node.clientWidth+1));
    }
    assert.equal(await card.locator("img").count(),0);
    await checkParameterRows(card);
    await input.fill("保留草稿");
    await card.locator(".cc-primary").click();
    assert.equal(attempts,0);
    await card.getByLabel("版本号").fill("1.0");
    await card.getByText("稍后填写").click();
    await card.getByText("继续填写").click();
    assert.equal(await card.getByLabel("版本号").inputValue(),"1.0");
    await card.getByLabel("下载地址").fill("https://example.com/test");
    await card.getByLabel("iOS").check();
    await card.getByLabel("高级设置").check();
    await card.getByLabel("配置").fill("bad");
    await card.getByLabel("高级设置").uncheck();
    await card.locator('input[type=file]').setInputFiles(note);
    await card.getByText(note.name).waitFor();
    await card.locator(".cc-primary").click();
    await card.getByText(/未能发送/).waitFor();
    assert.equal(await card.getByLabel("版本号").inputValue(),"1.0");
    await card.locator(".cc-primary").click();
    await card.getByText("拒绝").click();
    await page.getByText("已停止").waitFor();
    assert.equal(await input.inputValue(),"保留草稿");
    assert.equal(attempts,3);
  });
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
    await page.locator(".chat-progress summary").click();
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
      task.chat.push({role:"user", text:body.message, event_start:1});
      task.events = [{message:"Codex 上轮日志"}, {message:"Codex 本轮日志"}];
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
    await page.locator("#analysis-chat-log .chat-progress summary").click();
    assert.match(await page.locator("#analysis-chat-log").innerText(), /本轮日志/);
    assert.doesNotMatch(await page.locator("#analysis-chat-log").innerText(), /上轮日志/);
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
  const runs = [];
  await check("jenkins", "#bc-query", (path, body) => {
    if (path === "/api/jenkins/cards/last-values") {
      assert.deepEqual(body, {id:"build", revision:1, mode:"test"});
      return {values:{"版本号":"2.0","渠道":"QA","清理":"false","说明":"cached"}};
    }
    if (path === "/api/jenkins/cards/run") {
      runs.push(body);
      return {job:"https://example.invalid/job/"};
    }
    if (path === "/api/jenkins/cards/history") return {items:[], more:false};
    assert.equal(body, null);
    if (path === "/api/auth/session") return {user:{modules:["manage"]}};
    if (path === "/api/jenkins") return {servers:[]};
    if (path === "/api/jenkins/cards/progress") return {items:[]};
    if (path === "/api/jenkins/cards") return {cards:[{
      id:"build", revision:1, name:"37包", aliases:"示例", modes:{test:{url:"https://example.invalid/job/", skipped:[], fields:[
        {name:"版本号",kind:"string",value:"1.0",required:true},
        {name:"渠道",kind:"choice",choices:["QA","dev"],value:"QA",required:true},
        {name:"清理",kind:"boolean",value:"false",required:true},
        {name:"说明",kind:"text",value:"demo",required:true},
      ]}},
    }]};
  }, async (page, input) => {
    assert.equal(await page.locator("#bc-ask input[type=file]").count(), 0);
    await input.fill("帮我打一个 37 测试包");
    await input.press("Enter");
    await page.locator("#bc-panel").getByText("运行测试包").waitFor();
    await checkParameterRows(page.locator("#bc-panel"));
    await page.getByLabel("版本号：").fill("1.1");
    await page.getByLabel("渠道：").selectOption("dev");
    await page.getByLabel("清理：").check();
    await page.getByLabel("说明：").fill("test");
    await page.getByRole("button", {name:"Rebuild"}).click();
    await page.locator("#bc-status").getByText(/已回填/).waitFor();
    assert.equal(runs.length, 0);
    assert.equal(await page.getByLabel("版本号：").inputValue(), "2.0");
    await page.getByLabel("版本号：").fill("2.1");
    await page.getByRole("button", {name:"运行测试包"}).click();
    await page.locator("#bc-thread").getByText(/已提交/).waitFor();
    assert.deepEqual(runs, [{id:"build", revision:1, mode:"test",
      values:{"版本号":"2.1","渠道":"QA","清理":"false","说明":"cached"}}]);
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
  const results = await Promise.allSettled([pluginCards(), cards(), central(), server(), analysis(), jenkins(), singleTurn(), local()]);
  const failures = results.filter(result => result.status === "rejected");
  if (failures.length) throw new AggregateError(failures.map(result => result.reason), "Chat browser checks failed");
} finally {
  await browser.close();
}
