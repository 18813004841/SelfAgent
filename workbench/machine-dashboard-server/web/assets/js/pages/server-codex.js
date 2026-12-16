import {createPageScope} from "../shared/page-scope.js";
import {chatJson} from "../shared/chat-http.js";
import {mountChatSessions} from "../shared/chat-sessions.js";

const codex = "/api/server-maintenance/codex";
const endpoint = codex + "/sessions";
let scope;

export async function mount(root) {
  const page = scope = createPageScope();
  const request = (path = "", body, base = endpoint) =>
    chatJson(page, base + path, body, {headers: {"X-Workbench-Action": "server-codex"}});

  const toggle = root.querySelector("#server-codex-settings");
  const panel = root.querySelector("#server-codex-options");
  const model = root.querySelector("#server-codex-model");
  const save = root.querySelector("#server-codex-save");
  const refresh = root.querySelector("#server-codex-refresh");
  const feedback = root.querySelector("#server-codex-feedback");
  let pending = false;
  let saved = "";
  let defaultWarning = "";

  function updateSave() {
    save.disabled = pending || model.disabled || model.value === saved;
  }

  async function settings(saving = false) {
    if (pending) return;
    pending = true;
    refresh.disabled = model.disabled = save.disabled = true;
    feedback.textContent = saving ? "正在保存…" : "正在读取可用模型…";
    if (!saving) model.replaceChildren();
    try {
      const data = await request("/settings", saving ? {model: model.value} : undefined, codex);
      saved = data.model;
      defaultWarning = data.cli_default && data.models.length && !data.models.includes(data.cli_default)
        ? "CLI 默认模型未在可选列表中。若维护对话失败，请改选列表中的模型并保存。" : "";
      const auto = data.cli_default
        ? `跟随 CLI 默认（${data.cli_default}${defaultWarning ? "，未列出" : ""}）` : "跟随 CLI 默认";
      model.replaceChildren(new Option(auto, ""), ...data.models.map(name => new Option(name, name)));
      const missing = saved && !data.models.includes(saved);
      if (missing) {
        const unavailable = new Option(saved + "（不可用）", saved);
        unavailable.disabled = true;
        model.append(unavailable);
      }
      model.value = saved;
      model.disabled = false;
      feedback.textContent = missing ? "已保存的模型当前不可用，请重新选择。"
        : saving ? "已保存，后续任务将使用 " + (saved || "CLI 默认模型") + "。"
        : data.models.length ? "" : "CLI 未返回可选模型，可刷新列表重试。";
      if (!saved && defaultWarning) feedback.textContent += defaultWarning;
    } catch (error) {
      feedback.textContent = error.message || "操作失败，请刷新列表重试。";
      model.disabled = !saving;
    } finally {
      pending = refresh.disabled = false;
      updateSave();
    }
  }

  toggle.onclick = () => {
    panel.hidden = !panel.hidden;
    toggle.setAttribute("aria-expanded", String(!panel.hidden));
    if (!panel.hidden) return settings();
  };
  model.onchange = () => {
    feedback.textContent = model.value ? "" : defaultWarning;
    updateSave();
  };
  refresh.onclick = () => settings();
  save.onclick = () => settings(true);

  await mountChatSessions(root, page, {
    prefix: "server-codex", emptyTitle: "服务器功能维护", emptyStatus: "新建会话后开始维护。",
  }, {
    list: async () => (await request()).sessions,
    async read(id) {
      const {session} = await request("/" + id);
      session.status = session.running ? "Codex 正在维护服务器工程…"
        : session.interrupted ? "上一轮维护已中断，可以继续发送消息。" : "";
      return session;
    },
    async create() {
      const title = "新的维护会话";
      const {id} = await request("", {title});
      return {id, title};
    },
    rename: async ({id}, title) => (await request("/" + id + "/rename", {title})).title,
    remove: id => request("/" + id + "/delete", {}),
    send: ({id}, {message, images, files}) => request("/" + id, {
      message, ...(images.length && {images}), ...(files.length && {files}),
    }),
  });
}

export function unmount() {
  scope?.dispose();
}
