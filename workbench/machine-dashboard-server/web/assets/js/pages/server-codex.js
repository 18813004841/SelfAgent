import { imageComposer } from "../shared/codex-images.js";
import { createPageScope } from "../shared/page-scope.js";

const codex = "/api/server-maintenance/codex";
const endpoint = codex + "/sessions";
let scope;

export async function mount(root) {
  const page = scope = createPageScope();
  const list = root.querySelector("#server-codex-list");
  const actions = root.querySelector("#server-codex-actions");
  const title = root.querySelector("#server-codex-title");
  const status = root.querySelector("#server-codex-status");
  const messages = root.querySelector("#server-codex-messages");
  const create = root.querySelector("#server-codex-new");
  const rename = root.querySelector("#server-codex-rename");
  const remove = root.querySelector("#server-codex-delete");
  const nameForm = root.querySelector("#server-codex-name-form");
  const nameInput = root.querySelector("#server-codex-name");
  const nameSave = nameForm.querySelector("button[type=submit]");
  const nameCancel = root.querySelector("#server-codex-name-cancel");
  const deleteConfirm = root.querySelector("#server-codex-delete-confirm");
  const deleteSubmit = root.querySelector("#server-codex-delete-submit");
  const deleteCancel = root.querySelector("#server-codex-delete-cancel");
  const form = root.querySelector("#server-codex-form");
  const input = root.querySelector("#server-codex-input");
  const send = form.querySelector("button[type=submit]");
  const attachments = imageComposer(input);
  let active;
  let generation = 0;
  let rendering = "";
  let sending = false;
  let running = false;
  let loading = false;
  let renaming = false;
  let deleting = false;
  let creating = false;

  async function request(path = "", body, base = endpoint) {
    const options = body === undefined ? {cache: "no-store"} : {
      method: "POST",
      headers: {"Content-Type": "application/json", "X-Workbench-Action": "server-codex"},
      body: JSON.stringify(body),
    };
    const response = await page.fetch(base + path, options);
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "请求失败");
    return data;
  }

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

  function updateInput() {
    const busy = sending || renaming || deleting || creating;
    input.disabled = send.disabled = !active || loading || busy || running;
    actions.hidden = !active || !nameForm.hidden;
    rename.disabled = !active || busy;
    remove.disabled = !active || loading || busy || running;
    create.disabled = busy;
    nameInput.disabled = nameSave.disabled = nameCancel.disabled = busy;
    deleteSubmit.disabled = !active || busy || running;
    deleteCancel.disabled = deleting;
  }

  function closeNameEditor(restoreFocus = false) {
    nameForm.hidden = true;
    nameForm.parentElement?.classList.toggle("editing", false);
    updateInput();
    if (restoreFocus) rename.focus();
  }

  function closeDeleteConfirm(restoreFocus = false) {
    deleteConfirm.hidePopover?.();
    deleteConfirm.hidden = true;
    remove.setAttribute("aria-expanded", "false");
    if (restoreFocus) remove.focus();
  }

  function positionDeleteConfirm() {
    if (deleteConfirm.hidden) return;
    const anchor = remove.getBoundingClientRect();
    const popup = deleteConfirm.getBoundingClientRect();
    const right = anchor.right + 8;
    const preferredLeft = right + popup.width <= window.innerWidth - 8
      ? right : anchor.left - popup.width - 8;
    const left = Math.max(8, Math.min(preferredLeft, window.innerWidth - popup.width - 8));
    const top = Math.max(8, Math.min(anchor.top, window.innerHeight - popup.height - 8));
    deleteConfirm.style.left = left + "px";
    deleteConfirm.style.top = top + "px";
  }

  document.addEventListener("pointerdown", event => {
    if (!deleting && !deleteConfirm.hidden && !deleteConfirm.contains(event.target) && !remove.contains(event.target)) {
      closeDeleteConfirm();
    }
  }, {signal: page.signal});
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing) return;
    if (!deleteConfirm.hidden && !deleting) {
      event.preventDefault();
      closeDeleteConfirm(true);
    } else if (!nameForm.hidden && !renaming) {
      event.preventDefault();
      closeNameEditor(true);
    }
  }, {signal: page.signal});
  window.addEventListener("resize", positionDeleteConfirm, {signal: page.signal});
  document.addEventListener("scroll", positionDeleteConfirm, {capture: true, signal: page.signal});

  function render(session) {
    title.textContent = session.title;
    running = session.running;
    const contents = JSON.stringify(session.messages);
    if (contents !== rendering) {
      rendering = contents;
      const bubbles = session.messages.flatMap(message => {
        const bubble = document.createElement("div");
        bubble.className = message.role === "user" ? "chat-bubble user" : "chat-bubble assistant";
        bubble.textContent = message.text;
        if (!message.progress?.length) return [bubble];
        const trace = document.createElement("div");
        trace.className = "chat-bubble assistant server-codex-progress";
        const heading = document.createElement("strong");
        heading.textContent = "处理过程";
        const entries = message.progress.map(event => {
          const line = document.createElement("div");
          line.className = "assistant-trace";
          line.textContent = [event.type, event.status, event.text].filter(Boolean).join(" · ");
          return line;
        });
        trace.replaceChildren(heading, ...entries);
        return [bubble, trace];
      });
      messages.replaceChildren(...bubbles);
      messages.scrollTop = messages.scrollHeight;
    }
    status.textContent = running ? "Codex 正在维护服务器工程…" : (
      session.interrupted ? "上一轮维护已中断，可以继续发送消息。" : ""
    );
  }

  async function readSession() {
    const version = generation;
    loading = true;
    updateInput();
    try {
      const {session} = await request("/" + active);
      if (version === generation) render(session);
    } catch (error) {
      if (version === generation) status.textContent = error.message;
    } finally {
      if (version === generation) {
        loading = false;
        updateInput();
      }
    }
  }

  async function select(id) {
    if (sending || renaming || deleting || creating) return;
    closeNameEditor();
    closeDeleteConfirm();
    if (id !== active) input.value = "";
    attachments.select(id);
    active = id;
    generation++;
    running = false;
    rendering = "";
    messages.replaceChildren();
    status.textContent = "正在加载会话…";
    for (const button of list.querySelectorAll(".session-item")) {
      const selected = button.dataset.id === id;
      button.classList.toggle("active", selected);
      button.parentElement.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
      if (selected) button.parentElement.append(actions);
    }
    await readSession();
  }

  async function loadList(preferred) {
    const {sessions} = await request();
    closeNameEditor();
    closeDeleteConfirm();
    list.before(actions, nameForm);
    list.replaceChildren(...sessions.map(session => {
      const row = document.createElement("div");
      row.className = "server-codex-session";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "session-item";
      button.dataset.id = session.id;
      button.textContent = session.title;
      button.onclick = () => select(session.id);
      row.append(button);
      return row;
    }));
    const id = sessions.find(session => session.id === preferred)?.id || sessions[0]?.id;
    if (id) await select(id);
    else {
      active = undefined;
      attachments.select(active);
      generation++;
      loading = running = false;
      rendering = "";
      messages.replaceChildren();
      title.textContent = "服务器功能维护";
      input.value = "";
      status.textContent = "新建会话后开始维护。";
      updateInput();
    }
  }

  create.onclick = async () => {
    if (create.disabled) return;
    creating = true;
    updateInput();
    try {
      const {id} = await request("", {title: "新的维护会话"});
      creating = false;
      await loadList(id);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      creating = false;
      updateInput();
    }
  };

  rename.onclick = () => {
    if (rename.disabled) return;
    closeDeleteConfirm();
    actions.parentElement.append(nameForm);
    nameForm.parentElement.classList.toggle("editing", true);
    nameForm.hidden = false;
    updateInput();
    nameInput.value = title.textContent;
    nameInput.focus();
    nameInput.select();
  };
  nameCancel.onclick = () => { if (!renaming) closeNameEditor(true); };
  nameForm.onsubmit = async event => {
    event.preventDefault();
    if (nameSave.disabled || !active) return;
    const id = active;
    const name = nameInput.value.trim();
    if (!name || name.length > 100) {
      status.textContent = "会话名称需要填写，长度不能超过 100 个字符";
      return;
    }
    renaming = true;
    updateInput();
    try {
      const result = await request("/" + id + "/rename", {title: name});
      if (active === id) {
        generation++;
        loading = false;
        title.textContent = result.title;
      }
      const item = [...list.querySelectorAll(".session-item")].find(button => button.dataset.id === id);
      if (item) item.textContent = result.title;
      closeNameEditor(true);
    } catch (error) {
      if (active === id) status.textContent = error.message;
    } finally {
      renaming = false;
      updateInput();
      if (nameForm.hidden && active === id) rename.focus();
    }
  };

  remove.onclick = () => {
    if (remove.disabled) return;
    closeNameEditor();
    deleteConfirm.hidden = false;
    deleteConfirm.showPopover?.();
    remove.setAttribute("aria-expanded", "true");
    positionDeleteConfirm();
    deleteCancel.focus();
  };
  deleteCancel.onclick = () => { if (!deleting) closeDeleteConfirm(true); };
  deleteSubmit.onclick = async () => {
    if (deleteSubmit.disabled || !active) return;
    const id = active;
    deleting = true;
    generation++;
    loading = false;
    updateInput();
    try {
      await request("/" + id + "/delete", {});
      active = undefined;
      attachments.select(active);
      running = false;
      rendering = "";
      messages.replaceChildren();
      title.textContent = "服务器功能维护";
      input.value = "";
      closeDeleteConfirm();
      deleting = false;
      await loadList();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      deleting = false;
      updateInput();
    }
  };

  form.onsubmit = async event => {
    event.preventDefault();
    const draft = attachments.read();
    if (!draft?.message || send.disabled) return;
    const {message, images} = draft;
    sending = true;
    create.disabled = true;
    updateInput();
    try {
      await request("/" + active, images.length ? {message, images} : {message});
      attachments.clear();
      input.value = "";
      running = true;
      await readSession();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      sending = false;
      create.disabled = false;
      updateInput();
    }
  };

  page.setInterval(() => {
    if (running && !loading && !sending && !renaming && !deleting && !creating) void readSession();
  }, 2000);
  try {
    await loadList();
  } catch (error) {
    status.textContent = error.message;
  } finally {
    create.disabled = false;
  }
}

export function unmount() {
  scope?.dispose();
}
