import { createPageScope } from "../shared/page-scope.js";

let scope;
const taskStates = {
  queued: "等待分析", pending: "等待分析", running: "分析中", completed: "已完成", failed: "分析失败",
};
function taskTitle(task) {
  const info = task.result?.parsed_input;
  const build = info?.bundle || (info?.build_number ? `构建 #${info.build_number}` : "");
  const label = [info?.platform, build].filter(Boolean).join(" · ");
  return label || `分析任务 ${String(task.id).replace(/^analysis_/, "")}`;
}

export async function mount(root) {
  const page = scope = createPageScope();
  const add = root.querySelector("#create-analysis-task");
  const list = root.querySelector("#analysis-task-list");
  const empty = root.querySelector("#analysis-empty");
  const status = root.querySelector("#analysis-list-status");
  const retry = root.querySelector("#analysis-list-retry");
  const count = root.querySelector("#analysis-task-count");
  let loading = false;

  function openTask(id) {
    window.__analysisTaskId = id;
    window.dispatchEvent(new CustomEvent("workbench:navigate", { detail: "package-error-analysis-task" }));
  }

  async function request(url, options) {
    const response = await page.fetch(url, options);
    const data = await response.json();
    if (!response.ok || data.ok === false) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  }

  function updateCount() {
    const total = list.childElementCount;
    count.textContent = `${total} 条`;
    empty.hidden = total > 0;
  }

  function makeCard(task) {
    const title = taskTitle(task);
    const card = document.createElement("li");
    card.className = "analysis-task-card";
    const open = document.createElement("button");
    open.className = "analysis-task-open";
    open.type = "button";
    const summary = document.createElement("span");
    summary.className = "task-card-main";
    const name = document.createElement("strong");
    name.textContent = title;
    summary.append(name);
    if (task.createdAt) {
      const time = document.createElement("small");
      time.textContent = task.createdAt;
      summary.append(time);
    }
    if (task.status === "failed" && task.result?.failed_step) {
      const step = document.createElement("small");
      step.textContent = `失败阶段：${task.result.failed_step}`;
      summary.append(step);
    }
    const badge = document.createElement("span");
    badge.className = "package-task-status";
    badge.dataset.state = task.status || "";
    badge.textContent = taskStates[task.status] || task.status || "状态未知";
    const detail = document.createElement("span");
    detail.className = "package-task-detail";
    detail.textContent = "查看详情 →";
    open.append(summary, badge, detail);
    open.onclick = () => openTask(task.id);

    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "analysis-task-delete";
    remove.textContent = "删除";
    remove.setAttribute("aria-label", `删除${title}`);
    remove.onclick = async () => {
      if (remove.disabled || !window.confirm(`确定删除「${title}」？`)) return;
      remove.disabled = true;
      try {
        await request("/api/package-error-analysis/delete", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ task_id: task.id }),
        });
        const next = card.nextElementSibling || card.previousElementSibling;
        card.remove();
        updateCount();
        (next?.querySelector(".analysis-task-open") || add).focus();
        status.textContent = "任务已删除。";
      } catch (error) {
        status.textContent = `删除失败：${error.message}`;
      } finally {
        remove.disabled = false;
      }
    };
    card.append(open, remove);
    return card;
  }

  async function render() {
    if (loading) return;
    loading = true;
    retry.disabled = true;
    status.textContent = "正在读取任务…";
    try {
      const { tasks } = await request("/api/package-error-analysis/tasks");
      list.replaceChildren(...tasks.map(makeCard));
      updateCount();
      if (!retry.hidden) (list.querySelector(".analysis-task-open") || add).focus();
      retry.hidden = true;
      status.textContent = "";
    } catch (error) {
      status.textContent = `读取任务失败：${error.message}`;
      retry.hidden = false;
    } finally {
      loading = false;
      retry.disabled = false;
    }
  }

  add.onclick = () => openTask("");
  retry.onclick = render;
  await render();
}

export function unmount() { scope?.dispose(); }
