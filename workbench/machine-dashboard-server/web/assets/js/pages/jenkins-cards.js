import {labels, element, button, groups, allowsEmpty} from "./jenkins-card-fields.js";
import {createChatController} from "../shared/chat-controller.js";
import {createChatView} from "../shared/chat-view.js";
const compact = text => text.toLowerCase().replace(/\s/g, "");

function editor(id = "", mode = "test") {
  const query = new URLSearchParams({id, mode});
  window.dispatchEvent(new CustomEvent("workbench:navigate", {detail: "jenkins-card-editor?" + query}));
}

function mountHistory(request) {
  const history = document.querySelector("#bc-history");
  const records = history.querySelector("#bc-records");
  const status = history.querySelector("#bc-history-status");
  const more = history.querySelector("#bc-more"), refresh = history.querySelector("#bc-refresh");
  const format = new Intl.DateTimeFormat("zh-CN", {dateStyle:"medium", timeStyle:"medium"});
  let cursor, version = 0;
  async function load(append = false) {
    if (!history.open) return;
    const current = ++version;
    refresh.disabled = more.disabled = true;
    status.textContent = "正在加载…";
    try {
      const url = "/api/jenkins/cards/history" + (append ? "?before=" + cursor : "");
      const data = await request(url, {cache:"no-store"});
      if (current !== version) return;
      if (!append) records.replaceChildren();
      for (const item of data.items) {
        const row = element("div", "", "bc-record");
        const time = element("time", format.format(new Date(item.submitted_at)));
        time.dateTime = item.submitted_at;
        const link = element("a", item.build_number ? "#" + item.build_number + " ↗" : "查看任务 ↗");
        link.href = item.build_number ? item.job + item.build_number + "/" : item.job;
        link.target = "_blank";
        link.rel = "noopener noreferrer";
        row.append(element("span", item.username), element("strong", item.card_name),
          element("span", labels[item.mode]), time, link);
        records.append(row);
        cursor = item.id;
      }
      more.hidden = !data.more;
      status.textContent = records.childElementCount ? "" : "暂无构建记录";
    } catch (error) {
      if (current === version) status.textContent = "历史加载失败，请刷新重试。" + error.message;
    } finally {
      if (current === version) refresh.disabled = more.disabled = false;
    }
  }
  document.querySelector("#bc-history-open").onclick = () => {
    records.replaceChildren();
    records.scrollTop = 0;
    more.hidden = true;
    history.showModal();
    load();
  };
  history.querySelector("#bc-history-close").onclick = () => history.close();
  history.onclose = () => { version++; };
  refresh.onclick = () => load();
  more.onclick = () => load(true);
  return load;
}

export function mountBuildChat(request, onSubmitted, scope) {
  const refreshHistory = mountHistory(request);
  const root = document.querySelector("#build-chat");
  const find = id => root.querySelector("#bc-" + id);
  const panel = find("panel"), status = find("status"), thread = find("thread");
  panel.classList.add("chat-request");
  const list = find("list"), ask = find("ask"), query = find("query");
  const view = createChatView({log: thread, input: query, form: ask, status});
  let cards = [], editable = false, busy = false;
  const api = (action = "", body) => request("/api/jenkins/cards" + action, body ? {
    method: "POST", headers: {"Content-Type": "application/json"}, body: JSON.stringify(body)
  } : {cache: "no-store"});

  function say(text, me = false) {
    return view.append({role: me ? "user" : "assistant", text});
  }

  async function perform(message, work) {
    if (busy) return;
    busy = true;
    status.textContent = message;
    const controls = [...root.querySelectorAll("button:enabled,input:enabled,textarea:enabled,select:enabled")];
    controls.forEach(node => { node.disabled = true; });
    try {
      await work();
    } catch (error) {
      status.textContent = error.message;
    } finally {
      controls.forEach(node => { node.disabled = false; });
      busy = false;
    }
  }

  function options(items = cards, preferred) {
    list.replaceChildren();
    const rows = new Map();
    for (const card of items) {
      const name = card.group || "未分组";
      if (!rows.has(name)) {
        const row = element("div", "", "bc-row");
        row.append(element("strong", name));
        rows.set(name, row);
      }
      rows.get(name).append(button(card.name, () => open(card, preferred)));
    }
    const ungrouped = rows.get("未分组");
    rows.delete("未分组");
    list.append(...rows.values());
    if (ungrouped) list.append(ungrouped);
  }

  function open(source, preferred = "test") {
    if (busy) return;
    const card = structuredClone(source);
    let active = card.modes[preferred] ? preferred : Object.keys(card.modes)[0];
    function render() {
      panel.replaceChildren();
      status.replaceChildren();
      const head = element("div", "", "bc-row");
      head.append(element("h3", card.name));
      if (editable) head.append(button("编辑卡片", () => editor(card.id, active)));
      head.append(button("收起", () => {
        panel.replaceChildren();
        status.replaceChildren();
      }));
      panel.append(head);
      const tabs = element("div", "", "bc-row");
      for (const [key, label] of Object.entries(labels)) {
        const tab = button(label, () => { active = key; render(); }, active === key);
        tab.disabled = !card.modes[key];
        tab.setAttribute("aria-pressed", active === key);
        tabs.append(tab);
      }
      panel.append(tabs);
      const mode = card.modes[active];
      const link = element("a", decodeURIComponent(mode.url), "bc-job");
      link.href = mode.url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      panel.append(link);
      if (mode.skipped.length) panel.append(element("p", "敏感或暂不支持的参数未录入，沿用 Jenkins 默认值：" + mode.skipped.join("、")));
      panel.append(groups(mode.fields.filter(f => f.required)));
      const extra = mode.fields.filter(f => !f.required);
      if (extra.length) {
        const details = element("details");
        details.append(element("summary", "参数详情 · 另有 " + extra.length + " 项可修改"), groups(extra));
        panel.append(details);
      }
      const task = {id: card.id, revision: card.revision, mode: active};
      function submit() {
        const missing = mode.fields.find(f => !allowsEmpty(f) && !f.value.trim());
        if (missing) {
          status.textContent = "请填写 " + missing.name;
          const row = panel.querySelector('.cc-field[data-field="' + CSS.escape(missing.name) + '"]');
          const details = row?.closest("details");
          if (details) details.open = true;
          row?.querySelector("input,textarea,select")?.focus();
          return;
        }
        if (active === "release" && !window.confirm("确认提交「" + card.name + "」正式包？")) return;
        perform("正在提交，请勿重复点击…", async () => {
          const values = Object.fromEntries(mode.fields.map(f => [f.name, f.value]));
          const result = await api("/run", {...task, values});
          const link = element("a", result.queue ? "查看队列" : "查看任务");
          link.href = result.queue || result.job;
          link.target = "_blank";
          link.rel = "noopener noreferrer";
          say(card.name + " · " + labels[active] + " 已提交").append(" ", link);
          panel.replaceChildren();
          status.textContent = result.warning || "";
          onSubmitted();
          refreshHistory();
        });
      }
      const actions = element("div", "", "bc-row");
      const runLabel = "运行" + labels[active];
      const rebuild = button("Rebuild", () => perform("正在读取上次参数…", async () => {
        const {values} = await api("/last-values", task);
        for (const field of mode.fields) field.value = values[field.name];
        render();
        status.textContent = "已回填上次参数，尚未提交。核对或修改后点击「" + runLabel + "」。";
      }));
      actions.append(button(runLabel, submit, true), rebuild,
        element("small", "Rebuild 仅回填智能打包上次提交的参数，会覆盖当前输入。", "muted"));
      panel.append(actions);
    }
    render();
  }

  function matchCard({message: text}) {
    if (busy) return false;
    say(text, true);
    const phrase = compact(text).replace(/正式包|测试包/g, "包");
    const hits = cards.filter(card => [card.name, ...card.aliases.split(/[,，、\n]/)]
      .map(compact).some(alias => alias && phrase.includes(alias)));
    const preferred = text.includes("正式") ? "release" : "test";
    options(hits.length ? hits : cards, preferred);
    panel.replaceChildren();
    status.replaceChildren();
    if (hits.length === 1) {
      if (!hits[0].modes[preferred] && /正式|测试/.test(text)) {
        say("该卡片未配置" + labels[preferred] + "，请重新选择。");
      } else open(hits[0], preferred);
    } else say(hits.length ? "匹配到多个任务，请选择卡片。" : "未找到匹配项，请选择已有卡片或换个名称。");
  }
  view.bind(createChatController({
    scope, send: matchCard, onError: error => view.setStatus(error.message),
  }));
  function load() {
    perform("正在加载卡片…", async () => {
      const data = await api();
      cards = data.cards;
      editable = data.editable === true;
      if (editable) {
        const add = button("＋ 新建卡片", () => editor());
        add.id = "bc-add";
        find("history-open").after(add);
      }
      options();
      status.replaceChildren();
      say(cards.length ? "想打什么包？输入需求，或直接选择卡片。" :
        editable ? "还没有卡片。新建卡片，用一次历史构建录入参数。" : "暂无卡片，请联系开发者录入。");
    }).then(() => {
      if (!thread.childElementCount) status.append(button("重新加载", load));
    });
  }
  load();
}
