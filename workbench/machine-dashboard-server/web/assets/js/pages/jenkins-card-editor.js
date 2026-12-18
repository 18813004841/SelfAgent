import {createPageScope} from "../shared/page-scope.js";
import {labels, button, groups} from "./jenkins-card-fields.js";

let activeScope;
export function unmount() { activeScope?.dispose(); }

export async function mount(root, params) {
  const scope = activeScope = createPageScope();
  const get = id => root.querySelector("#ce-" + id);
  const form = get("form"), status = get("status"), url = get("url"), summary = get("summary");
  const id = params.get("id"), drafts = {};
  let card, busy = false, dirty = false, mode = params.get("mode") === "release" ? "release" : "test";

  function back() {
    if (!busy && (!dirty || window.confirm("放弃尚未保存的修改？"))) document.querySelector("#page-back").click();
  }
  get("back").onclick = get("cancel").onclick = back;
  async function request(action, body, done) {
    if (busy) return;
    busy = true;
    const controls = [...form.querySelectorAll("button:enabled,input:enabled,textarea:enabled,select:enabled")];
    controls.forEach(node => { node.disabled = true; });
    status.textContent = "";
    summary.textContent = action === "/save" ? "正在保存…" : "正在读取…";
    try {
      const response = await scope.fetch("/api/jenkins/cards" + action, body ? {
        method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)
      } : {cache:"no-store"});
      const data = await response.json();
      if (scope.signal.aborted) return;
      if (!response.ok || !data.ok) throw new Error(data.error || "请求失败");
      summary.textContent = "";
      done(data);
    } catch (error) {
      summary.textContent = "";
      status.textContent = error.message;
      status.scrollIntoView({block:"nearest"});
    } finally {
      controls.forEach(node => { node.disabled = false; });
      busy = false;
      updateClear();
    }
  }

  function updateClear() {
    get("clear").disabled = busy || (!card?.modes[mode] && !url.value);
  }

  function updateCount() {
    const fields = card.modes[mode]?.fields || [];
    summary.textContent = labels[mode] + " · " + fields.length + " 项参数 · " +
      fields.filter(f => f.required).length + " 项需确认";
  }

  function render() {
    const current = card.modes[mode];
    get("modes").replaceChildren(...Object.entries(labels).map(([key, label]) => {
      const tab = button(label, () => { mode = key; render(); }, key === mode);
      tab.setAttribute("aria-pressed", key === mode);
      return tab;
    }));
    url.value = drafts[mode] ?? current?.url ?? "";
    updateClear();
    get("note").textContent = current ? "重新录入会替换当前模式的参数。" +
      (current.skipped.length ? " 已跳过敏感或不支持的参数：" + current.skipped.join("、") : "")
      : "测试包和正式包分别录入，至少配置一种模式。";
    get("params").hidden = !current;
    get("fields").replaceChildren(groups(current?.fields || [], true));
    updateCount();
  }

  form.oninput = () => { dirty = true; status.textContent = ""; };
  url.onkeydown = event => {
    if (event.key === "Enter" && !event.isComposing) {
      event.preventDefault();
      get("import").click();
    }
  };
  get("fields").onchange = updateCount;
  url.oninput = () => {
    if (url.value.trim() === (card.modes[mode]?.url || "")) delete drafts[mode];
    else drafts[mode] = url.value;
    updateClear();
  };
  get("clear").onclick = () => {
    if (card.modes[mode] && !window.confirm("清空" + labels[mode] + "的构建地址和全部参数？保存卡片后生效。")) return;
    delete drafts[mode];
    delete card.modes[mode];
    dirty = true;
    status.textContent = "";
    render();
    url.focus();
  };
  get("import").onclick = () => {
    if (!url.value.trim()) return url.focus();
    if (card.modes[mode] && !window.confirm("替换" + labels[mode] + "的默认值和需确认设置？")) return;
    request("/import", {url:url.value.trim()}, data => {
      card.modes[mode] = data.mode;
      dirty = true;
      delete drafts[mode];
      render();
    });
  };
  form.onsubmit = event => {
    event.preventDefault();
    const pending = Object.keys(drafts)[0];
    if (pending || !Object.keys(card.modes).length) {
      if (pending) mode = pending;
      render();
      summary.textContent = "请先录入" + labels[mode] + "参数";
      url.focus();
      return;
    }
    card.name = get("name").value.trim();
    card.aliases = get("aliases").value;
    card.group = get("group").value.trim();
    request("/save", card, () => {
      dirty = false;
      document.querySelector("#page-back").click();
    });
  };
  await request("", null, data => {
    if (!data.editable) throw new Error("仅开发者及管理员可编辑卡片");
    card = id ? data.cards.find(c => c.id === id) : {name:"", aliases:"", modes:{}};
    if (!card) throw new Error("卡片不存在，请返回后刷新");
    get("title").textContent = id ? "编辑卡片" : "新建卡片";
    get("name").value = card.name;
    get("aliases").value = card.aliases;
    get("group").value = card.group || "";
    const names = new Set(data.cards.map(item => item.group).filter(Boolean));
    get("groups").replaceChildren(...Array.from(names, name => new Option(name, name)));
    form.hidden = false;
    render();
    get("name").focus();
  });
}
