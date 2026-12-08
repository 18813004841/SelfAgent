const read = async () => { try { const r = await fetch("/api/package-error-analysis/tasks"); const d = await r.json(); return d.tasks || []; } catch { return []; } };
export async function mount() {
  const add = document.querySelector("#create-analysis-task"); const list = document.querySelector("#analysis-task-list"); const empty = document.querySelector("#analysis-empty");
  const render = async () => {
    const items = await read();
    empty.hidden = items.length > 0;
    list.replaceChildren(...items.map((task, index) => {
      const card = document.createElement("div");
      card.className = "analysis-task-card";
      const open = document.createElement("button");
      open.className = "analysis-task-open";
      open.innerHTML = `<span class="task-symbol">!</span><span class="task-card-main"><strong>打包报错分析 ${items.length - index}</strong><small>创建于 ${task.createdAt || ""}</small></span><span class="analysis-status ${task.status === "completed" ? "done" : ""}">${task.status}</span><span class="module-arrow">→</span>`;
      open.onclick = () => { window.__analysisTaskId = task.id; window.dispatchEvent(new CustomEvent("workbench:navigate", {detail:"package-error-analysis-task"})); };
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "analysis-task-delete";
      remove.textContent = "删除";
      remove.onclick = async event => {
        event.stopPropagation();
        remove.disabled = true;
        try {
          const response = await fetch("/api/package-error-analysis/delete", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({task_id: task.id})});
          const data = await response.json();
          if (!response.ok || !data.ok) throw new Error(data.error || "删除任务失败");
          await render();
        } catch (error) { remove.disabled = false; alert(error.message); }
      };
      card.append(open, remove);
      return card;
    }));
  };
  add.onclick = () => { window.__analysisTaskId = ""; window.dispatchEvent(new CustomEvent("workbench:navigate", {detail:"package-error-analysis-task"})); };
  await render();
}
export function unmount() {}
