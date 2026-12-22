import {imageComposer} from "../shared/codex-images.js";
import { createChatController } from "../shared/chat-controller.js";
import { chatJson } from "../shared/chat-http.js";
import { createChatView } from "../shared/chat-view.js";
import { createPageScope } from "../shared/page-scope.js";
let scope, controller;
const fetch = (...args) => scope.fetch(...args);
const setInterval = (...args) => scope.setInterval(...args);
async function refreshOpenAiAgentStatus() {
  const s = document.getElementById("agent-page-status"),
    p = document.getElementById("agent-page-port");
  if (!s) return;
  try {
    const d = await fetch("/api/openai-agent/status", {
      cache: "no-store",
    }).then((r) => r.json());
    s.textContent = d.running ? "运行中" : "已停止";
    s.style.color = d.running ? "green" : "#888";
    p.textContent = d.port || 8765;
  } catch (e) {
    s.textContent = "状态未知";
    s.style.color = "#c77";
  }
}

async function cleanupOpenAiAgent() {
  const m = document.getElementById("openai-agent-msg");
  m.textContent = "正在清理端口进程...";
  try {
    const d = await fetch("/api/openai-agent/cleanup", { method: "POST" }).then(
      (r) => r.json(),
    );
    m.textContent =
      "已清理端口 " + d.port + "，结束进程 " + (d.killed || []).join(", ");
    await refreshOpenAiAgentStatus();
  } catch (e) {
    m.textContent = "清理失败：" + e.message;
  }
}

async function startOpenAiAgent() {
  const m = document.getElementById("openai-agent-msg");
  m.textContent = "正在启动...";
  try {
    const r = await fetch("/api/openai-agent/start", { method: "POST" }),
      d = await r.json();
    m.textContent = d.ok
      ? "启动请求已发送：PID " + (d.pid || "")
      : "启动失败：" + (d.error || "未知错误");
  } catch (e) {
    m.textContent = "启动请求失败：" + e.message;
  }
  await refreshOpenAiAgentStatus();
}

async function stopOpenAiAgent() {
  const m = document.getElementById("openai-agent-msg");
  m.textContent = "正在停止...";
  try {
    const r = await fetch("/api/openai-agent/stop", { method: "POST" }),
      d = await r.json();
    m.textContent = d.ok
      ? "停止请求已发送"
      : "停止失败：" + (d.error || "未知错误");
  } catch (e) {
    m.textContent = "停止请求失败：" + e.message;
  }
  await refreshOpenAiAgentStatus();
}

export async function mount(content) {
  scope = createPageScope();
  document.querySelector("#agent-start").onclick = startOpenAiAgent;
  document.querySelector("#agent-stop").onclick = stopOpenAiAgent;
  document.querySelector("#agent-cleanup").onclick = cleanupOpenAiAgent;
  const get = name => content.querySelector("#agent-chat-" + name);
  const model = get("model");
  const view = createChatView({
    log: get("answer"), form: get("form"), input: get("input"),
    attachments: imageComposer(get("input"), {textOnly: true}),
    sendButton: get("send"), status: get("status"),
  });
  let startedAt, context;
  const elapsed = () => ((performance.now() - startedAt) / 1000).toFixed(2);
  controller = createChatController({
    scope,
    async send({message, images, files, label, card}) {
      startedAt = performance.now();
      view.setStatus("请求中…");
      const question = {role: "user", text: label};
      if (!card) view.render([question]);
      const prompt = card ? context + "\n用户答复：" + message : message;
      const {answer} = await chatJson(scope, "/api/openai-agent/chat", {
        message:prompt, chat_cards:true, model: model.value, ...(images.length && {images}), ...(files.length && {files}),
      }, {timeout: 130000});
      context = prompt + "\n助手上次提问：" + answer;
      view.render([question, {role: "assistant", text: answer}], true);
      view.setStatus(`完成 · 耗时 ${elapsed()} 秒`);
    },
    onBusy(key, busy) {
      model.disabled = busy;
      view.disabled(busy);
    },
    onError(error) {
      view.setStatus(`请求失败 · 耗时 ${elapsed()} 秒：${error.message}`);
    },
  });
  view.bind(controller);
  await refreshOpenAiAgentStatus();
  setInterval(refreshOpenAiAgentStatus, 1000);
}
export function unmount() {
  controller?.dispose();
  scope?.dispose();
}
