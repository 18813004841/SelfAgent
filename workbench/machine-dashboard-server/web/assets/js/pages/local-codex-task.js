import { createChatController } from "../shared/chat-controller.js";
import { chatJson } from "../shared/chat-http.js";
import { createChatView } from "../shared/chat-view.js";
import { imageComposer } from "../shared/codex-images.js";
import { LOCAL_AGENT_ORIGIN } from "../shared/local-agent.js";
import { createPageScope } from "../shared/page-scope.js";

let scope, controller;
const label = (status) => ({ completed: "执行完成", failed: "执行失败", cancelled: "已取消", timed_out: "执行超时", running: "执行中" }[status] || "尚未执行");
function formatEvents(events) {
  const sections = []; const diagnostics = [];
  (events || []).forEach((event) => {
    const item = event.item || {};
    const text = item.text || event.text || "";
    if (item.type === "agent_message" && text) sections.push({ title: "Codex 回复", body: text });
    else if (item.type === "command_execution") sections.push({ title: "命令（" + (item.status === "completed" ? "完成" : "执行中") + "）", body: [item.command || "", String(item.aggregated_output || "").trim()].filter(Boolean).join("\n") });
    else if (event.message || /ERROR/i.test(text)) diagnostics.push(event.message || text);
  });
  if (diagnostics.length) sections.push({ title: "诊断日志（" + diagnostics.length + "）", body: diagnostics.join("\n\n") });
  return sections;
}

function history(messages) {
  return (messages || []).map(({role, content}) => {
    const text = String(content || "");
    if (role === "user") return {role, text, summary: "你 · " + text.slice(0, 200)};
    const final = text.split(/(?:^|\n)Codex 回复\s*\n/).at(-1)
      .replace(/^Codex：?\s*/i, "").split(/\n诊断日志|\n命令（/)[0].trim();
    // Local Agent joins consecutive agent messages with two newlines.
    const cardText = final.split(/\n\n(?=(?:~~~|```)chat-card\s)/).at(-1);
    return {role, text, cardText, summary: "Codex · 最终结果：" + final.slice(0, 2000)};
  });
}

export async function mount(content, params) {
  const pageScope = scope = createPageScope();
  const id = params.get("id");
  const get = name => content.querySelector("#codex-task-" + name);
  const title = get("title"), prompt = get("prompt"), submit = get("submit");
  const cancel = get("cancel"), refresh = get("refresh"), workspace = get("workspace");
  const skills = get("skills"), extra = get("extra-rules"), skillMenu = get("skill-menu");
  const saveSettings = get("save-settings"), settingsStatus = get("settings-status");
  const attachments = imageComposer(prompt, {anchor: prompt.parentElement});
  const view = createChatView({
    log: get("log"), form: get("form"), input: prompt,
    sendButton: submit, status: get("status"),
    attachments,
  });
  const api = (path, body, options) => chatJson(pageScope, LOCAL_AGENT_ORIGIN + path, body, options);
  async function load() {
    const {tasks, chat_attachment_limits} = await api("/api/local-codex/tasks");
    attachments.setAgentLimits(chat_attachment_limits);
    const record = tasks.find(task => task.id === id);
    if (!record) throw Error("任务不存在");
    return record;
  }

  const skillPaths = () => [...skills.querySelectorAll("input")].map((input) => input.value.trim()).filter(Boolean);
  function renderSkills(paths) {
    skills.querySelectorAll(".skill-row").forEach((row) => row.remove());
    (paths.length ? paths : [""]).forEach((path) => {
      const row = document.createElement("div"); row.className = "skill-row"; row.style.cssText = "display:flex;gap:8px;margin:6px 0";
      const input = document.createElement("input"); input.value = path; input.style.flex = "1 1 auto"; input.style.minWidth = "0"; input.placeholder = "Skill 目录或 SKILL.md 路径";
      input.onchange = persistSkillConfig;
      const choose = document.createElement("button"); choose.type = "button"; choose.textContent = "选择目录";
      choose.onclick = async () => {
        if (choose.disabled) return;
        choose.disabled = true;
        try {
          const data = await api("/api/local-codex/choose", {
            current_path: workspace.value.trim() || input.value.trim(),
          }, {timeout: 300000});
          if (data.project_path) {
            input.value = data.project_path;
            await persistSkillConfig();
          }
        } catch (error) {
          settingsStatus.textContent = "目录选择失败：" + error.message;
        } finally {
          choose.disabled = false;
        }
      };
      const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "删除";
      remove.onclick = async () => { row.remove(); if (!skills.querySelector(".skill-row")) renderSkills([""]); await persistSkillConfig(); };
      row.append(input, choose, remove); skills.append(row);
    });
  }
  get("add-skill").onclick = async () => { renderSkills([...skillPaths(), ""]); await persistSkillConfig(); };
  let selectedSkillPaths = [];
  prompt.oninput = () => {
    const match = prompt.value.match(/@([^\s@]*)$/);
    if (!match) { skillMenu.hidden = true; return; }
    const query = match[1].toLowerCase(); skillMenu.replaceChildren();
    skillPaths().filter((path) => path.toLowerCase().includes(query)).forEach((path) => {
      const option = document.createElement("button"); option.type = "button"; option.textContent = path; option.style.cssText = "display:block;width:100%;padding:8px;text-align:left;border:0;background:var(--color-surface);overflow-wrap:anywhere;cursor:pointer";
      option.onclick = () => { prompt.value = prompt.value.slice(0, prompt.value.length - match[0].length) + "@" + path + " "; selectedSkillPaths = [...new Set([...selectedSkillPaths, path])]; skillMenu.hidden = true; prompt.focus(); };
      skillMenu.append(option);
    });
    skillMenu.hidden = skillMenu.children.length === 0;
  };

  async function persistSkillConfig() {
    saveSettings.disabled = true;
    settingsStatus.textContent = "正在保存…";
    try {
      if (!workspace.value.trim()) throw Error("请输入工程工作区路径");
      const current = await load();
      if (current.status === "running") throw Error("任务执行中，请完成后保存设置");
      await api("/api/local-codex/tasks", {
        action: "update", id, cwd: workspace.value.trim(),
        skill_paths: skillPaths(), allow_extra_rules: extra.checked,
      });
      settingsStatus.textContent = "设置已保存";
    } catch (error) {
      settingsStatus.textContent = "保存失败：" + error.message;
    } finally {
      saveSettings.disabled = false;
    }
  }
  saveSettings.onclick = workspace.onchange = extra.onchange = persistSkillConfig;

  let item;
  function controls() {
    const running = item?.status === "running";
    view.disabled(!item || running || controller.busy());
    submit.textContent = running ? "执行中…" : "提交任务";
    if (item) cancel.hidden = item.status !== "running";
    if (!running) cancel.disabled = false;
  }
  function show(record) {
    item = record;
    view.render(history(item.messages));
    view.setStatus(label(item.status));
    controls();
  }
  function queryFailed(error) {
    view.setStatus("查询任务失败：" + error.message);
    refresh.hidden = false;
    return false;
  }
  function watchTask(taskId) {
    const messages = history(item.messages);
    return controller.watch("task", {
      interval: 700,
      async read() {
        const {task} = await api("/api/local-codex/task?task_id=" + encodeURIComponent(taskId));
        // 活动回合只返回事件，终态从客户机的持久化记录读取完整对话。
        return task.status === "running" ? {events: task.events} : {record: await load()};
      },
      apply({record, events}) {
        if (record) {
          show(record);
          return record.status === "running";
        }
        const progress = formatEvents(events).map(section => ({
          role: "assistant", text: section.body,
          summary: section.title + " · " + section.body.slice(0, 200),
        }));
        view.render([...messages, ...progress]);
        return true;
      },
      fail: queryFailed,
    });
  }

  controller = createChatController({
    scope: pageScope,
    async send({message, label, images, files}) {
      if (!item || item.status === "running") return false;
      const cwd = workspace.value.trim();
      if (!cwd) throw Error("请输入工程工作区路径");
      const attached = images.length || files.length;
      // An old Local Agent accepts the same POST but silently ignores attachments.
      if (attached && (await api("/api/local-codex/tasks")).supports_attachments !== true) {
        throw Error("当前 Local Agent 不支持附件，请升级并重启本机客户端后再发送。");
      }
      let text = message;
      if (selectedSkillPaths.length) {
        text += "\n\n本轮请读取并遵循这些 Skill：" + selectedSkillPaths.join("；");
        if (!extra.checked) text += "\n只依据本轮指定 Skill 检查，不使用 Skill 以外的规则。";
      }
      view.setStatus("正在提交…");
      const body = {id, prompt: text, cwd};
      if (attached) Object.assign(body, {images, files});
      const data = await api("/api/local-codex/task", body);
      selectedSkillPaths = [];
      skillMenu.hidden = true;
      show({...item, status: "running", messages: [...item.messages, {role: "user", content: label}]});
      watchTask(data.task_id);
    },
    onBusy: controls,
    onError: error => view.setStatus("提交失败：" + error.message),
  });
  view.bind(controller);
  controls();
  cancel.onclick = async () => {
    if (cancel.disabled || item?.status !== "running") return;
    const pending = item;
    cancel.disabled = true;
    view.setStatus("正在取消…");
    try {
      await api("/api/local-codex/task/cancel", {id});
      if (item === pending) view.setStatus("已发送取消请求");
    } catch (error) {
      if (item !== pending) return;
      view.setStatus("取消失败：" + error.message);
      cancel.disabled = false;
    }
  };
  async function refreshTask() {
    refresh.hidden = true;
    view.setStatus("正在查询…");
    try {
      const current = await load();
      if (!item) {
        title.textContent = current.name;
        workspace.value = current.cwd || "";
        renderSkills(current.skill_paths || []);
        extra.checked = Boolean(current.allow_extra_rules);
      }
      show(current);
      if (current.status === "running") watchTask(id);
    } catch (error) {
      queryFailed(error);
    }
  }
  refresh.onclick = refreshTask;
  await refreshTask();
}

export function unmount() {
  controller?.dispose();
  scope?.dispose();
}
