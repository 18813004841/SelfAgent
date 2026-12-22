import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import * as local from "../web/assets/js/pages/local-codex-task.js";
import * as agent from "../web/assets/js/pages/openai-agent.js";
import {LOCAL_AGENT_ORIGIN} from "../web/assets/js/shared/local-agent.js";

// Mount the two maintenance-locked pages directly, with no live service or task.
const timers = new Set();
globalThis.window = {
  setInterval(fn) { timers.add(fn); return fn; },
  clearInterval(fn) { timers.delete(fn); },
};
function element(tag) {
  return {
    tag, style: {}, value: "", children: [], textContent: "",
    focus() {}, before(...nodes) { this.controls = nodes; }, setAttribute() {},
    append(...children) { this.children.push(...children); },
    replaceChildren(...children) { this.children = children; },
    querySelectorAll(selector) {
      return this.children.flatMap(child => [
        ...(child.tag === selector || "." + child.className === selector ? [child] : []),
        ...child.querySelectorAll(selector),
      ]);
    },
  };
}
function page(name) {
  const html = readFileSync(new URL("../web/pages/" + name + ".html", import.meta.url), "utf8");
  const nodes = new Map([...html.matchAll(/<(\w+)[^>]*\bid="([^"]+)"/g)].map(([,tag,id]) => [id, element(tag)]));
  const get = id => nodes.get(id);
  globalThis.document = {
    createElement: element,
    createTextNode: textContent => ({...element("text"), textContent}),
    getElementById: get, querySelector: selector => get(selector.slice(1)),
  };
  return get;
}
const flush = () => new Promise(resolve => setImmediate(resolve));
const tick = async () => { for (const timer of timers) timer(); await flush(); };
const submit = form => form.onsubmit({preventDefault() {}});
const response = data => ({ok: true, json: async () => ({ok: true, ...data})});

{
  const get = page("openai-agent");
  const input = get("agent-chat-input"), model = get("agent-chat-model");
  const form = get("agent-chat-form"), send = get("agent-chat-send");
  let release, count = 0;
  window.fetch = async (url, options) => {
    if (url === "/api/openai-agent/status") return response({running: true});
    assert.equal(url, "/api/openai-agent/chat");
    assert.deepEqual(JSON.parse(options.body), {model: "test-model", message: "你好", chat_cards:true});
    count++;
    if (count === 1) return response({ok: false, error: "模型不可用"});
    await new Promise(resolve => { release = resolve; });
    return response({answer: "收到"});
  };
  await agent.mount(document);
  model.value = "test-model";
  input.value = "你好";
  await submit(form);
  assert.match(get("agent-chat-status").textContent, /模型不可用/);
  assert.equal(input.value, "你好");
  const pending = submit(form);
  assert.ok(send.disabled && model.disabled);
  await submit(form);
  assert.equal(count, 2);
  release();
  await pending;
  assert.equal(input.value, "");
  assert.ok(!send.disabled && !model.disabled);
  assert.match(get("agent-chat-status").textContent, /完成 · 耗时/);
  assert.deepEqual(get("agent-chat-answer").children.map(node => node.textContent), ["你好", "收到"]);
  agent.unmount();
  assert.equal(timers.size, 0);
}

{
  const get = page("local-codex-task");
  const input = get("codex-task-prompt"), form = get("codex-task-form");
  const cancel = get("codex-task-cancel"), status = get("codex-task-status");
  const sampleImage = "data:image/png;base64,iVBORw0KGgo=";
  const file = {name: "测试文件.txt", data: "SGVsbG8="};
  globalThis.FileReader = class {
    readAsDataURL(source) { this.result = source.url; this.onloadend(); }
  };
  input.form = form;
  form.classList = {remove() {}};
  const record = {id: "one", name: "任务", status: "idle", cwd: "D:/work", messages: [],
    skill_paths: ["D:/skills/review"], allow_extra_rules: false};
  let reject = true, failRead = false, supportsAttachments = false, sent = 0;
  window.fetch = async (url, options) => {
    assert.ok(url.startsWith(LOCAL_AGENT_ORIGIN + "/api/local-codex/"));
    const body = options.body && JSON.parse(options.body);
    if (url.endsWith("/tasks")) return response({
      tasks: [structuredClone(record)], supports_attachments: supportsAttachments,
    });
    if (url.endsWith("/task")) {
      sent++;
      assert.equal(body.cwd, record.cwd);
      assert.deepEqual(body.images, [sampleImage]);
      assert.deepEqual(body.files, [file]);
      assert.match(body.prompt, /本轮请读取并遵循这些 Skill：D:\/skills\/review/);
      assert.match(body.prompt, /只依据本轮指定 Skill/);
      if (reject) return response({ok: false, error: "提交被拒绝"});
      record.status = "running";
      record.messages.push({role: "user", content: body.prompt});
      return response({task_id: record.id});
    }
    if (url.endsWith("/task/cancel")) {
      assert.deepEqual(body, {id: record.id});
      record.status = "cancelled";
      return response({status: "cancelling"});
    }
    assert.ok(url.endsWith("/task?task_id=one"));
    if (failRead) throw Error("连接中断");
    return response({task: {status: record.status, events: [
      {item: {type: "agent_message", text: "正在检查"}},
    ]}});
  };
  await local.mount(document, new URLSearchParams({id: record.id}));
  input.value = "@review";
  input.oninput();
  get("codex-task-skill-menu").children[0].onclick();
  form.ondrop({preventDefault() {}, dataTransfer: {files: [
    {type: "image/png", name: "image.png", url: sampleImage},
    {type: "text/plain", name: file.name, url: "data:text/plain;base64," + file.data},
  ]}});
  await submit(form);
  assert.match(status.textContent, /升级/);
  assert.equal(sent, 0);
  supportsAttachments = true;
  await submit(form);
  assert.match(status.textContent, /提交被拒绝/);
  assert.match(input.value, /review/);
  reject = false;
  await submit(form);
  await flush();
  assert.ok(!cancel.hidden && input.disabled);
  assert.equal(input.value, "");
  assert.equal(sent, 2);
  assert.equal(input.controls[0].children.length, 0);
  assert.ok(get("codex-task-log").querySelectorAll("summary").some(node => node.textContent.includes(file.name)));
  assert.ok(get("codex-task-log").querySelectorAll("summary").some(node => node.textContent.includes("正在检查")));
  failRead = true;
  await tick();
  assert.match(status.textContent, /连接中断/);
  assert.equal(timers.size, 0);
  failRead = false;
  await get("codex-task-refresh").onclick();
  await flush();
  assert.equal(timers.size, 1);
  await cancel.onclick();
  await tick();
  assert.equal(status.textContent, "已取消");
  assert.ok(cancel.hidden && !input.disabled);
  assert.equal(timers.size, 0);
  local.unmount();
  record.status = "running";
  page("local-codex-task");
  await local.mount(document, new URLSearchParams({id: record.id}));
  assert.equal(timers.size, 1);
  local.unmount();
  assert.equal(timers.size, 0);
}
console.log("Single-turn chat, local skills, task progress, retry, cancel and unmount passed");
