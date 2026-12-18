// One reusable conversation card. Only explicit preview and confirmation can write.
export function mountBag(get, api, lock, collapseResult) {
  const card = get("bag"), log = get("log");
  const el = id => card.querySelector("#k1-bag-" + id);
  const uid = el("uid"), data = el("data"), status = el("status"), search = el("search");
  const panel = el("action"), compare = el("compare"), query = el("query");
  const examples = get("examples");
  const refresh = get("bag-refresh"), cache = get("bag-cache");
  function describeCache(info) {
    cache.textContent = "道具表 · " + info.count.toLocaleString() + " 种 · " +
      new Date(info.updated*1000).toLocaleString("zh-CN") + " 更新";
    cache.title = "游戏配置版本 " + info.version;
  }
  refresh.onclick = () => run(async () => {
    cache.textContent = "正在从游戏服同步道具表…";
    cache.title = "";
    try {
      const result = await api("bag/refresh");
      describeCache(result);
    } catch (error) {
      cache.textContent = "刷新失败，已有缓存保留。" + error.message;
      return;
    }
    if (catalog && !card.hidden) {
      cancel();
      await openCatalog();
    }
  });
  let pending = null;
  let catalog = null, page = 0, suggestedCount = "";
  const pageSize = 50;
  let mode, environment, busy = false, comparing = false, revision, items = [], snapshots = [];

  function node(tag, text) {
    const n = document.createElement(tag);
    n.textContent = text;
    return n;
  }
  function button(text, click, cls = "") {
    const b = node("button", text);
    b.type = "button";
    b.className = cls;
    b.onclick = click;
    return b;
  }
  function cancel() {
    panel.hidden = true;
    panel.replaceChildren();
  }
  function retire() {
    cancel();
    pending = null;
    if (!card.hidden && log.contains(card)) {
      const previous = card.closest(".k1-result") || card;
      const summary = node("div", previous.querySelector(":scope > summary")?.innerText ||
        "QA 工具 · 背包 " + (uid.value ? " · 玩家 " + uid.value : ""));
      summary.className = "chat-bubble assistant";
      previous.replaceWith(summary);
    }
    card.hidden = true;
  }
  function clear() {
    retire();
    reset();
    uid.value = "";
  }
  function reset() {
    cancel();
    catalog = null;
    items = [];
    snapshots = [];
    comparing = false;
    revision = null;
    data.hidden = true;
    search.value = "";
    status.textContent = "";
    el("rows").replaceChildren();
  }
  uid.oninput = reset;
  function configure(name, access, locked) {
    if (name !== environment || mode !== access) {
      clear();
      cache.textContent = cache.title = "";
      environment = name;
      mode = access;
      el("source").textContent = mode ? name + (mode === "read" ? " · 只读" : "") : "";
      status.textContent = mode ? "输入玩家 ID，读取该环境的消耗道具。" : "请选择已授权背包的环境并使用管理员账号。";
    }
    refresh.disabled = mode !== "write" || locked;
    get("bag-access").textContent = !mode ? "未授权" : mode === "read" ? "只读" : "可用";
    for (const b of examples.querySelectorAll("button")) b.disabled = !mode || locked;
    uid.disabled = query.querySelector("button").disabled = !mode || locked;
    data.inert = locked;
  }
  async function run(fn) {
    if (busy || !mode || uid.disabled) return;
    busy = true;
    lock(true);
    try { await fn(); }
    catch (error) { status.textContent = error.message; }
    finally { busy = false; lock(false); }
  }

  function difference() {
    const [before, after] = snapshots.map(s => new Map(s.items.map(i => [i.internal,i])));
    const result = [];
    for (const key of new Set([...before.keys(), ...after.keys()])) {
      const old = before.get(key), current = after.get(key);
      const from = old?.count || "0", count = current?.count || "0";
      const delta = BigInt(count) - BigInt(from);
      if (!delta) continue;
      const kind = !old ? "新增 " : !current ? "删除 " : "";
      result.push({...(current || old), from, count, delta:kind + (delta > 0 ? "+" : "") + delta});
    }
    return result;
  }
  function matches(list) {
    const query = search.value.trim().toLowerCase();
    if (!query) return list;
    const terms = query.split(/\s+/);
    const ranked = [[], [], [], []];
    for (const item of list) {
      const fields = [item.name.toLowerCase(), item.itemId.toLowerCase(), item.internal];
      if (fields.includes(query)) ranked[0].push(item);
      else if (fields.some(v=>v.startsWith(query))) ranked[1].push(item);
      else if (terms.every(term=>fields.some(v=>v.includes(term)))) ranked[2].push(item);
      else if (/^[\u3400-\u9fff]{2,}$/.test(query)) {
        let pos = 0;
        for (const ch of fields[0]) if (ch === query[pos]) pos++;
        if (pos === query.length) ranked[3].push(item);
      }
    }
    return ranked.flat();
  }
  function render() {
    const writable = mode === "write" && !comparing;
    const list = catalog || (comparing ? difference() : items);
    const rows = matches(list);
    const pages = Math.ceil(rows.length / pageSize);
    el("pages").hidden = !catalog || pages <= 1;
    el("prev").disabled = page === 0;
    el("next").disabled = page+1 >= pages;
    el("page").textContent = (page+1) + " / " + pages;
    el("catalog").hidden = !writable;
    el("catalog").textContent = catalog ? "返回背包" : "增加道具";
    el("snapshot").hidden = compare.hidden = !!catalog;
    search.setAttribute("aria-label",catalog ? "搜索全部道具" : "搜索背包");
    const headings = comparing ? ["道具 / Item ID","Internal ID","之前","之后","变化"] :
      ["道具 / Item ID","Internal ID",catalog ? "已持有" : "数量", ...(writable ? ["操作"] : [])];
    const head = document.createElement("tr");
    head.append(...headings.map(h => node("th",h)));
    el("head").replaceChildren(head);
    const body = document.createDocumentFragment();
    for (const item of catalog ? rows.slice(page*pageSize,(page+1)*pageSize) : rows) {
      const row = document.createElement("tr");
      const name = node("td",item.name);
      name.append(node("small",item.itemId));
      row.append(name, node("td",item.internal));
      if (comparing) row.append(node("td",item.from));
      row.append(node("td",item.count));
      if (comparing) row.append(node("td",item.delta));
      if (writable) {
        const ops = document.createElement("td");
        ops.append(button("增加",()=>action("add",item)));
        if (!catalog) ops.append(button("减少",()=>action("subtract",item)),
          button("删除",()=>action("delete",item),"bag-danger"));
        row.append(ops);
      }
      body.append(row);
    }
    el("rows").replaceChildren(body);
    el("clear").hidden = !writable || !!catalog || !items.length;
    compare.disabled = snapshots.length < 2;
    compare.textContent = comparing ? "返回背包" : "对比变化";
    const summary = !list.length ? (comparing ? "两次快照没有变化" : "背包为空") :
      !rows.length ? "没有匹配的道具" : "显示 " + rows.length + " / " + list.length + " 种道具";
    card.querySelector(".bag-scroll").scrollTop = 0;
    el("count").textContent = catalog ? "全部道具 · " + rows.length + " / " + list.length +
      (rows.length ? " 种" : " · 未找到匹配项，请更换关键词") : summary + " · 快照 " + snapshots.length + "/2 " + snapshots.map(s=>s.time).join(" → ");
  }
  async function read(snapshot, result = "") {
    cancel();
    data.hidden = true;
    status.textContent = result + " 正在读取背包…";
    try {
      const response = await api("bag/list",{uid:uid.value});
      catalog = null;
      revision = response.revision;
      items = response.items.sort((a,b)=>Number(BigInt(b.count)-BigInt(a.count)));
      if (snapshot) {
        snapshots.push({items,time:new Date().toLocaleTimeString()});
        snapshots = snapshots.slice(-2);
      }
      comparing = false;
      render();
      data.hidden = false;
      status.textContent = result + " 玩家 " + uid.value + (snapshot ? " · 快照已记录" : " · 背包已更新");
    } catch (e) {
      status.textContent = result + " 读取失败，" + e.message;
      throw new Error(status.textContent);
    }
  }
  async function openCatalog(text = "") {
    status.textContent = "正在加载全部道具…";
    let response;
    try { response = await api("bag/catalog"); }
    catch (error) {
      status.textContent = "当前仅显示已持有道具。" + error.message;
      return;
    }
    describeCache(response);
    const held = new Map(items.map(i=>[i.internal,i.count]));
    catalog = response.items.map(i=>({...i,count:held.get(i.internal) || "0"}));
    page = 0;
    suggestedCount = text.match(/(\d+)\s*个/)?.[1] || "";
    search.value = "";
    const target = /^(?:增加|添加)(?:背包里的)?道具$/.test(text.trim()) ? null : resolveItem(text, catalog);
    if (target) search.value = target.itemId;
    render();
    status.textContent = "玩家 " + uid.value + " · 选择要增加的道具，可按名称或 ID 搜索";
    if (target) action("add",target);
  }
  function resolveItem(text, list = items) {
    const normalized = text.toLowerCase().replace(/(?:玩家|角色|uid)\s*(?:id)?\s*[:：]?\s*\d+|\d+\s*个/g, "");
    if (!normalized.trim()) return null;
    const candidates = list.filter(i => [i.name,i.itemId,i.internal].some(value =>
      /^\d+$/.test(value) ? normalized.match(/\d+/g)?.includes(value) :
        value.length > 1 && normalized.includes(value.toLowerCase())));
    return candidates.length === 1 ? candidates[0] : null;
  }
  async function show(request) {
    if (!mode) return;
    cancel();
    log.append(card);
    card.hidden = false;
    if (request.uid && uid.value !== request.uid) {
      reset();
      uid.value = request.uid;
    }
    if (!uid.value || !uid.validity.valid) {
      pending = request;
      status.textContent = "请在对话框回复玩家 ID，或在卡片中填写。";
      return;
    }
    pending = null;
    const op = request.action;
    catalog = null;
    data.hidden = true;
    search.value = "";
    if (op === "compare") {
      if (snapshots.length < 2) {
        status.textContent = "需要同一玩家的两次快照。请先发送「记录背包快照」。";
        return;
      }
      comparing = true;
      render();
      data.hidden = false;
      status.textContent = "玩家 " + uid.value + " · 对比最近两次快照";
      return;
    }
    await read(op === "snapshot");
    if (op === "add" && mode === "write") return openCatalog(request.text);
    const target = resolveItem(request.text);
    if (op === "list" || op === "snapshot") {
      if (target && op === "list") { search.value = target.internal; render(); }
      return;
    }
    if (mode !== "write") {
      status.textContent = "当前环境仅授权读取背包。";
      return;
    }
    if (!items.length) return;
    if (op !== "clear" && !target) {
      status.textContent = "请在目标道具所在行点击「" + ({add:"增加",subtract:"减少",delete:"删除"})[op] + "」，核对后再预览。";
      return;
    }
    action(op,target);
    const amount = request.text.match(/(\d+)\s*个/);
    if (amount && panel.querySelector("input")) panel.querySelector("input").value = amount[1];
  }
  query.onsubmit = event => {
    event.preventDefault();
    run(()=>show({...pending,action:pending?.action || "list",text:pending?.text || "",uid:uid.value}));
  };
  search.oninput = () => { cancel(); page = 0; render(); };
  el("prev").onclick = () => { cancel(); page--; render(); };
  el("next").onclick = () => { cancel(); page++; render(); };
  el("catalog").onclick = () => run(async () => {
    cancel();
    if (!catalog) return openCatalog();
    catalog = null;
    search.value = "";
    status.textContent = "玩家 " + uid.value + " · 当前背包";
    render();
  });
  el("snapshot").onclick = () => run(()=>read(true));
  compare.onclick = () => { cancel(); comparing = !comparing; render(); };
  el("clear").onclick = () => action("clear");
  function action(kind, item) {
    cancel();
    const previous = card.closest(".k1-result");
    if (previous) previous.replaceWith(card);
    panel.hidden = false;
    const label = {add:"增加",subtract:"减少",delete:"删除全部",clear:"清空整个背包"}[kind];
    panel.append(node("p",label + (item ? " · " + item.name + " (" + item.itemId + ") · 当前 " + item.count : "（包括未显示的道具）")));
    const line = node("div","");
    line.className = "bag-line";
    panel.append(line);
    const count = document.createElement("input");
    if (kind === "add" || kind === "subtract") {
      count.type = "number";
      count.min = "1";
      count.max = kind === "add" ? "100000" : String(Math.min(100000, Number(item.count)));
      if (catalog) count.value = suggestedCount;
      count.required = true;
      count.placeholder = "数量 1–" + count.max;
      count.setAttribute("aria-label","变更数量");
      line.append(count);
    }
    line.append(button("预览操作", () => {
      if (count.isConnected && !count.reportValidity()) return;
      run(async () => {
        status.textContent = "正在核对背包…";
        const plan = await api("bag/prepare",{uid:uid.value,action:kind,internal:item?.internal,itemId:catalog ? item.itemId : undefined,count:count.value,revision});
        status.textContent = "请核对环境、玩家和数量。";
        panel.replaceChildren(node("p",plan.preview), button("确认写入测试服",()=>run(async () => {
          cancel();
          data.hidden = true;
          status.textContent = "正在提交，请勿重复操作…";
          let result;
          try { result = (await api("bag/execute",{token:plan.token})).result; }
          catch (e) { result = e.message + " 请核对背包，勿重复提交。"; }
          try { await read(false,result); }
          finally {
            collapseResult(card, "背包 · " + label + (item ? " " + item.name : "") + " · 玩家 " + uid.value,
              status.textContent);
          }
        }),"primary"),button("取消",cancel));
      });
    }),button("取消",cancel));
    panel.scrollIntoView({block:"nearest"});
    if (count.isConnected) count.focus();
  }
  return {configure, clear, retire, show, pending:()=>pending, active:()=>!!mode && !!uid.value && !card.hidden,
    available:()=>!!mode, visible:()=>!card.hidden};
}
