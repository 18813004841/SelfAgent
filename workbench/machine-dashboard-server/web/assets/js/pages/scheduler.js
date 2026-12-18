import { load } from "../app.js";
import { createPageScope } from "../shared/page-scope.js";

const pageSize = 20;
const statusLabels = {
  success: "成功", succeeded: "成功", failed: "失败",
  running: "执行中", cancelled: "已取消", cancelling: "取消中",
};
let scope;

async function request(page, url, body) {
  const options = body === undefined ? { cache: "no-store" } : {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  };
  const response = await page.fetch(url, options);
  const data = await response.json();
  if (!response.ok || data.ok === false) throw new Error(data.error || `HTTP ${response.status}`);
  return data;
}

function scheduleTime(item) {
  const time = item.run_time || item.schedule_expr;
  if (item.schedule_type === "daily") return `每天 ${time || "04:00"}`;
  if (item.schedule_type === "once") return `执行一次 ${time || ""}`;
  return `每 ${item.schedule_expr || "?"} 秒`;
}

export async function mount(root, _query, { canEditScheduleTime = false } = {}) {
  const page = createPageScope();
  scope = page;
  const byId = id => root.querySelector(`#${id}`);
  const state = byId("scheduler-status");
  const message = byId("scheduler-msg");
  const body = byId("other-schedules");
  const search = byId("schedule-search");
  const region = byId("schedule-table-region");
  const listStatus = byId("schedule-list-status");
  const retry = byId("schedule-retry");
  const clear = byId("schedule-clear");
  const prev = byId("schedule-prev");
  const next = byId("schedule-next");
  const busyDeletes = new Set();
  let schedules;
  let listError = "";
  let pageIndex = 0;
  let renderedSnapshot;
  let pendingRefresh;

  function renderList() {
    const keyword = search.value.trim().toLocaleLowerCase();
    const filtered = (schedules || []).filter(item =>
      String(item.name || "").toLocaleLowerCase().includes(keyword));
    const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
    pageIndex = Math.min(pageIndex, pageCount - 1);
    const displayed = filtered.slice(pageIndex * pageSize, (pageIndex + 1) * pageSize);
    const snapshot = JSON.stringify(displayed);
    if (snapshot !== renderedSnapshot) {
      const focus = body.contains(document.activeElement) ? document.activeElement.dataset : null;
      body.replaceChildren(...displayed.map(renderRow));
      renderedSnapshot = snapshot;
      if (focus?.task) {
        const replacement = [...body.querySelectorAll("button")].find(
          button => button.dataset.task === focus.task && button.dataset.action === focus.action && !button.disabled);
        (replacement || search).focus({ preventScroll: true });
      }
    }
    region.hidden = displayed.length === 0;
    retry.hidden = !listError;
    clear.hidden = !keyword || displayed.length > 0 || !schedules?.length;
    listStatus.hidden = !listError && displayed.length > 0;
    const text = listError ? `加载失败：${listError}${schedules ? "。以下为上次读取的数据。" : ""}` :
      !schedules ? "正在加载任务…" : !schedules.length ? "暂无定时任务。" : "没有符合搜索条件的任务。";
    if (listStatus.textContent !== text) listStatus.textContent = text;
    byId("schedule-pagination").hidden = !filtered.length;
    const pageLabel = byId("schedule-page");
    const pageText = `第 ${pageIndex + 1} / ${pageCount} 页 · 共 ${filtered.length} 条`;
    if (pageLabel.textContent !== pageText) pageLabel.textContent = pageText;
    prev.disabled = pageIndex === 0;
    next.disabled = pageIndex + 1 === pageCount;
  }

  function renderRow(item) {
    const row = document.createElement("tr");
    const name = document.createElement("th");
    name.scope = "row";
    name.textContent = item.name;
    row.append(name);
    const needsProject = item.scheduler_type === "code_review_scheduler" &&
      !String(item.param?.project_path || "").trim();
    row.insertCell().textContent = scheduleTime(item) + (needsProject ? " · 请在详情中配置工程路径" : "");
    row.insertCell().textContent = statusLabels[item.last_status] || item.last_status || "尚未构建";
    const actions = document.createElement("div");
    actions.className = "table-row-actions";
    const open = document.createElement("button");
    open.type = "button";
    open.textContent = "查看详情";
    open.setAttribute("aria-label", `查看 ${item.name} 的详情`);
    open.dataset.task = item.id;
    open.dataset.action = "open";
    open.onclick = () => {
      const type = item.scheduler_type || item.dispatcher;
      const target = type === "test_scheduler" ? "test-scheduler" :
        type === "code_review_scheduler" || item.tool_id === "code-review-agent" ? "code-review" : "";
      if (target) {
        window.__selectedTaskId = item.id;
        load(target, { moveFocus: true });
      } else {
        message.textContent = `不支持的任务类型：${type}`;
      }
    };
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "schedule-delete";
    remove.textContent = "删除";
    remove.setAttribute("aria-label", `删除 ${item.name}`);
    remove.dataset.task = item.id;
    remove.dataset.action = "delete";
    remove.disabled = busyDeletes.has(item.id);
    remove.onclick = async () => {
      if (busyDeletes.has(item.id) || !window.confirm(`确定删除「${item.name}」？`)) return;
      const hadFocus = document.activeElement === remove;
      busyDeletes.add(item.id);
      remove.disabled = true;
      try {
        await request(page, "/api/scheduler-tasks/delete", { id: item.id });
        if (pendingRefresh) await pendingRefresh;
        schedules = (schedules || []).filter(schedule => schedule.id !== item.id);
        renderList();
        if (editor.dataset.task === String(item.id)) editor.hidden = true;
        message.textContent = "任务已删除。";
        await refresh();
      } catch (error) {
        message.textContent = `删除失败：${error.message}`;
      } finally {
        busyDeletes.delete(item.id);
        const current = [...body.querySelectorAll(".schedule-delete")].find(button => button.dataset.task === String(item.id));
        if (current) current.disabled = false;
        if (hadFocus && document.activeElement === document.body) (current || search).focus();
      }
    };
    actions.append(open);
    if (canEditScheduleTime && ["daily", "once"].includes(item.schedule_type)) {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.textContent = "修改时间";
      edit.setAttribute("aria-label", `修改 ${item.name} 的执行时间`);
      edit.dataset.task = item.id;
      edit.dataset.action = "edit";
      edit.onclick = () => {
        if (editSave.disabled || save.disabled) return;
        create.hidden = true;
        editor.hidden = false;
        editor.dataset.task = item.id;
        byId("schedule-edit-title").textContent = `修改时间 · ${item.name}`;
        editTime.value = item.run_time || item.schedule_expr;
        editStatus.textContent = "";
        editTime.focus();
      };
      actions.append(edit);
    }
    actions.append(remove);
    row.insertCell().append(actions);
    return row;
  }

  async function updateStatus() {
    try {
      const result = await request(page, "/api/scheduler/status");
      state.textContent = result.waiting ? "启动中，等待调度权" : result.running ? "运行中" : "已停止";
      state.dataset.state = result.running ? "running" : "stopped";
    } catch {
      state.textContent = "状态未知";
      state.dataset.state = "unknown";
    }
  }

  async function updateList() {
    try {
      const result = await request(page, "/api/schedules");
      schedules = (result.schedules || []).filter(
        item => (item.dispatcher || "scheduler") === "scheduler" && item.enabled !== 0);
      listError = "";
    } catch (error) {
      listError = error.message;
    }
    renderList();
  }

  function refresh() {
    pendingRefresh ??= Promise.all([updateStatus(), updateList()]).finally(() => { pendingRefresh = undefined; });
    return pendingRefresh;
  }

  search.oninput = () => { pageIndex = 0; renderList(); };
  clear.onclick = () => { search.value = ""; search.oninput(); search.focus(); };
  retry.onclick = async () => {
    retry.disabled = true;
    try {
      await refresh();
      if (retry.hidden && document.activeElement === document.body) search.focus();
    } finally {
      retry.disabled = false;
    }
  };
  prev.onclick = () => { pageIndex--; renderList(); if (prev.disabled) region.focus(); };
  next.onclick = () => { pageIndex++; renderList(); if (next.disabled) region.focus(); };
  byId("schedule-density").onchange = event => {
    byId("schedule-table").dataset.density = event.target.value;
  };

  const create = byId("schedule-create");
  const type = byId("schedule-type");
  const add = byId("schedule-add");
  const createStatus = byId("schedule-create-msg");
  const save = byId("schedule-save");
  const editor = byId("schedule-edit");
  const editTime = byId("schedule-edit-time");
  const editSave = byId("schedule-edit-save");
  const editCancel = byId("schedule-edit-cancel");
  const editStatus = byId("schedule-edit-msg");

  function closeEditor() {
    editor.hidden = true;
    const trigger = [...body.querySelectorAll('[data-action="edit"]')]
      .find(button => button.dataset.task === editor.dataset.task);
    (trigger || search).focus();
  }
  editCancel.onclick = closeEditor;
  editor.onsubmit = async event => {
    event.preventDefault();
    if (!canEditScheduleTime || editSave.disabled) return;
    editTime.disabled = editSave.disabled = editCancel.disabled = add.disabled = true;
    editStatus.textContent = "正在保存…";
    try {
      const result = await request(page, "/api/scheduler-tasks/update", {
        id: editor.dataset.task, run_time: editTime.value,
      });
      message.textContent = `执行时间已更新为 ${result.run_time}。${result.warning || ""}`;
      closeEditor();
      if (pendingRefresh) await pendingRefresh;
      await refresh();
    } catch (error) {
      editStatus.textContent = `保存失败：${error.message}`;
    } finally {
      editTime.disabled = editSave.disabled = editCancel.disabled = add.disabled = false;
    }
  };

  add.onclick = async () => {
    editor.hidden = true;
    if (!create.hidden) { type.focus(); return; }
    create.hidden = false;
    save.disabled = true;
    createStatus.textContent = "正在读取任务类型…";
    try {
      let types;
      try {
        types = (await request(page, "/api/scheduler-tasks/types")).types;
      } catch {
        types = [];
      }
      if (!types?.length) types = [
        { scheduler_type: "test_scheduler", name: "测试任务" },
        { scheduler_type: "code_review_scheduler", name: "代码检查器" },
      ];
      type.replaceChildren(...types.map(item => new Option(item.name, item.scheduler_type)));
      createStatus.textContent = "";
      if (!create.hidden) type.focus();
    } finally {
      save.disabled = false;
    }
  };
  byId("schedule-cancel").onclick = () => { create.hidden = true; add.focus(); };
  save.onclick = async () => {
    if (save.disabled) return;
    save.disabled = true;
    createStatus.textContent = "正在创建任务…";
    try {
      const result = await request(page, "/api/scheduler-tasks/create", {
        scheduler_type: type.value,
        name: byId("schedule-name").value,
        run_time: byId("schedule-time").value,
        run_type: 1,
        param: {},
      });
      message.textContent = "任务已创建。" + (result.warning || "");
      create.hidden = true;
      add.focus();
      if (pendingRefresh) await pendingRefresh;
      await refresh();
    } catch (error) {
      createStatus.textContent = `创建失败：${error.message}`;
    } finally {
      save.disabled = false;
    }
  };
  const start = byId("scheduler-start");
  const stop = byId("scheduler-stop");
  for (const [button, action, label] of [[start, "start", "启动"], [stop, "stop", "关闭"]]) {
    button.onclick = async () => {
      if (button.disabled) return;
      start.disabled = stop.disabled = true;
      message.textContent = `正在${label}调度器…`;
      try {
        await request(page, `/api/scheduler/${action}`, {});
        message.textContent = `${label}请求已发送。`;
        if (pendingRefresh) await pendingRefresh;
        await refresh();
      } catch (error) {
        message.textContent = `${label}失败：${error.message}`;
      } finally {
        start.disabled = stop.disabled = false;
      }
    };
  }
  await refresh();
  page.setInterval(refresh, 3000);
}

export function unmount() { scope?.dispose(); }
