import { createPageScope } from "../shared/page-scope.js";

const endpoint = "/api/server-maintenance/intelligent";
const states = {queued: "等待维护", running: "正在诊断修复", applying: "正在应用修改",
  completed: "修改已应用", no_changes: "处理结束，无修改", failed: "维护失败",
  interrupted: "维护中断", rolling_back: "正在回退", rolled_back: "已回退", recovery_required: "需要恢复"};
let scope;

export async function mount(root) {
  const page = scope = createPageScope();
  const status = root.querySelector("#maintenance-status");
  const list = root.querySelector("#maintenance-history");
  const toggle = root.querySelector("#maintenance-toggle");
  const refresh = root.querySelector("#maintenance-refresh");
  const previous = root.querySelector("#maintenance-previous");
  const nextPage = root.querySelector("#maintenance-next");
  let offset = 0;
  let enabled = false;
  let busy = false;
  let loading = false;
  let signature = "";
  let errors = 0;
  async function request(path = "", body) {
    const response = await page.fetch(endpoint + path, body === undefined ? {cache: "no-store"} : {
      method: "POST", headers: {"Content-Type": "application/json", "X-Workbench-Action": "intelligent-maintenance"},
      body: JSON.stringify(body),
    });
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || "维护请求失败");
    return data;
  }
  function text(parent, tag, value) {
    const element = document.createElement(tag);
    element.textContent = value;
    parent.append(element);
    return element;
  }
  async function load() {
    if (loading) return;
    loading = true;
    try {
      const data = await request(`?offset=${offset}`);
      previous.disabled = offset === 0;
      nextPage.disabled = !data.has_more;
      enabled = data.enabled;
      toggle.textContent = enabled ? "暂停自动维护" : "开启自动维护";
      toggle.disabled = busy;
      const next = JSON.stringify(data.items);
      if (next !== signature) {
        signature = next;
        list.replaceChildren();
        for (const item of data.items) {
          const card = document.createElement("article");
          card.className = "card";
          text(card, "h2", `${item.feature} · ${states[item.status] || item.status}`);
          text(card, "p", new Date(item.created_at * 1000).toLocaleString());
          const details = document.createElement("details");
          text(details, "summary", "异常与处理内容");
          text(details, "p", `维护编号：${item.id}；会话：${item.session_id || "尚未创建"}`);
          const description = text(details, "pre", `${item.incident}\n\n${item.summary || "等待处理结果…"}`);
          description.style.whiteSpace = "pre-wrap";
          description.style.overflowWrap = "anywhere";
          text(details, "p", `修改文件：${item.files.join("、") || "无"}`);
          card.append(details);
          const button = text(card, "button", item.status === "rolled_back" ? "已回退" : "回退本次修改");
          button.type = "button";
          button.disabled = !item.can_rollback || busy;
          button.addEventListener("click", () => {
            if (!window.confirm("回退这次维护修改的源码？存在后续修改的文件将拒绝回退。")) return;
            mutate(`/${item.id}/rollback`, {});
          }, {signal: page.signal});
          list.append(card);
        }
      }
      errors = 0;
      status.textContent = data.items.length ? `共显示 ${data.items.length} 条记录，每 5 秒刷新。` : "暂无维护记录。检测到工作台代码异常后会自动记录。";
    } catch (error) {
      errors++;
      status.textContent = error.message + (errors >= 3 ? "；自动刷新已暂停，请点击刷新重试。" : "");
    } finally {
      loading = false;
    }
  }
  async function mutate(path, body) {
    if (busy || loading) return;
    busy = true;
    toggle.disabled = true;
    refresh.disabled = true;
    const buttons = [...list.querySelectorAll("button")];
    buttons.forEach(button => { button.disabled = true; });
    try {
      await request(path, body);
      signature = "";
      busy = false;
      await load();
    } catch (error) {
      // Preserve the error while refreshing controls on the next poll.
      status.textContent = error.message;
      signature = "";
    } finally {
      busy = false;
      toggle.disabled = false;
      refresh.disabled = false;
    }
  }
  toggle.addEventListener("click", () => mutate("/settings", {enabled: !enabled}), {signal: page.signal});
  refresh.addEventListener("click", () => { if (!busy) { errors = 0; load(); } }, {signal: page.signal});
  previous.addEventListener("click", () => { if (!busy && !loading) { offset = Math.max(0, offset - 100); load(); } }, {signal: page.signal});
  nextPage.addEventListener("click", () => { if (!busy && !loading) { offset += 100; load(); } }, {signal: page.signal});
  await load();
  page.setInterval(() => { if (!busy && errors < 3) load(); }, 5000);
}

export function unmount() { scope?.dispose(); scope = null; }
