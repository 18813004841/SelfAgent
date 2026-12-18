import {mountBag} from "./k1-bag.js";
import {createChatController} from "../shared/chat-controller.js";
import {createChatView} from "../shared/chat-view.js";
import {createChatCardFrame, createChatField} from "../shared/chat-cards.js";

export function mountExpert(root, scope, userId) {
  const get = id => root.querySelector("#k1-" + id);
  const status = get("status"), log = get("log"), input = get("input");
  const details = document.createElement("div");
  details.id = "k1-details";
  let environment = "", writing = false, saving = false;
  const url = get("url"), addresses = get("addresses"), saved = get("address-status");
  const toggle = get("toggle");
  const refreshButton = get("refresh");
  let syncing = false, selected = "";
  function serverLabel(endpoint) {
    if (!endpoint) return "";
    const parsed = new URL(endpoint);
    if (parsed.port !== "8092" || parsed.pathname !== "/index.php") return endpoint;
    return parsed.protocol === "http:" ? parsed.hostname : parsed.protocol + "//" + parsed.hostname;
  }
  const editing = () => url.value.trim() !== serverLabel(selected);
  function renderTargets() {
    const endpoint = !editing() && selected ? new URL(selected) : null;
    const empty = editing() ? "保存服务器地址后生效" : "未选择服务器";
    get("phpray-target").textContent = endpoint ? selected : empty;
    get("bag-target").textContent = endpoint ? endpoint.host : empty;
    get("php").inert = editing();
  }
  const environmentKey = userId == null ? null : "k1.current-env:" + encodeURIComponent(userId);
  get("examples").onclick = event => {
    const example = event.target.dataset.example;
    if (!example || input.disabled) return;
    input.value = example;
    input.focus();
    const gap = example.indexOf("  ");
    if (gap >= 0) input.setSelectionRange(gap+1,gap+1);
  };

  function collapseResult(card, title, result) {
    if (!card.isConnected) return;
    const folded = node("details", "");
    folded.className = "k1-result";
    const summary = node("summary", "");
    summary.append(node("strong", title), node("span", result));
    folded.append(summary);
    card.replaceWith(folded);
    folded.append(card);
    summary.focus({preventScroll:true});
    summary.scrollIntoView({block:"nearest"});
  }
  const bag = mountBag(get, api, locked => {
    lockSettings(locked);
    view.disabled(locked);
  }, collapseResult);
  function updateRefresh(busy = syncing) {
    syncing = busy;
    renderTargets();
    const reason = editing() ? "请先保存修改后的地址" : !options?.admin ? "仅管理员可刷新缓存" :
      !environment ? "请选择已授权环境" :
      selected !== options.environmentUrls[environment] ? "请先保存修改后的地址" : "";
    refreshButton.disabled = url.disabled || busy || !!reason;
    bag.configure(environment, reason ? null : options?.bags?.[environment], url.disabled);
    refreshButton.title = reason || (busy ? "正在刷新 PhpRay 缓存" : "刷新当前环境的 PhpRay 缓存");
    refreshButton.setAttribute("aria-busy", String(busy));
  }
  refreshButton.onclick = () => {
    if (!refreshButton.disabled) sync().catch(error => say(error.message));
  };
  let active = -1;
  function closeList() {
    addresses.hidden = true;
    url.setAttribute("aria-expanded", "false");
    url.removeAttribute("aria-activedescendant");
    active = -1;
  }
  function lockSettings(locked) {
    if (locked) closeList();
    url.disabled = toggle.disabled = get("save").disabled = locked;
    updateRefresh();
  }
  function fillAddresses() {
    const all = new Set([options.defaultAddress, ...options.addresses, ...Object.values(options.environmentUrls)]);
    addresses.replaceChildren(...Array.from(all, (address, i) => {
      const row = node("div", "");
      row.setAttribute("role", "row");
      row.dataset.address = address;
      const option = node("div", serverLabel(address));
      option.id = "k1-address-" + i;
      option.title = address;
      option.setAttribute("role", "gridcell");
      option.onclick = () => choose(address);
      row.append(option);
      if (options.addresses.includes(address)) {
        const cell = node("div", "");
        cell.setAttribute("role", "gridcell");
        const remove = node("button", "删除");
        remove.type = "button";
        remove.setAttribute("aria-label", "删除 " + address);
        remove.onclick = () => removeAddress(address);
        cell.append(remove);
        row.append(cell);
      }
      return row;
    }));
  }
  async function removeAddress(address) {
    if (saving || url.disabled || !window.confirm("确定从我的收藏中删除这个地址？\n" + address)) return;
    saving = true;
    lockSettings(true);
    view.disabled(true);
    saved.textContent = "正在删除…";
    try {
      const data = await api("address/delete", {url:address});
      options.addresses = data.addresses;
      fillAddresses();
      const builtIn = address === options.defaultAddress || Object.values(options.environmentUrls).includes(address);
      if (selected === address && !builtIn && !environment) {
        const fallback = options.addresses.find(item => !Object.values(options.environmentUrls).includes(item));
        await selectAddress(fallback || options.defaultAddress);
      }
      saved.textContent = (data.deleted ? "已删除收藏。" : "该收藏已不存在。") +
        (builtIn ? "默认或已授权地址仍可选择。" : "");
    } catch (error) {
      saved.textContent = error.message;
    } finally {
      saving = false;
      lockSettings(false);
      view.disabled(false);
      url.focus();
    }
  }
  function highlight(index) {
    const items = Array.from(addresses.children);
    active = (index + items.length) % items.length;
    addresses.hidden = false;
    url.setAttribute("aria-expanded", "true");
    items.forEach((item, i) => item.setAttribute("aria-selected", String(i === active)));
    url.setAttribute("aria-activedescendant", items[active].firstElementChild.id);
    items[active].scrollIntoView({block:"nearest"});
  }
  function openList() {
    highlight(Math.max(0, Array.from(addresses.children).findIndex(item => item.dataset.address === selected)));
  }
  toggle.onclick = () => {
    url.focus();
    if (addresses.hidden) openList();
    else closeList();
  };
  url.onkeydown = event => {
    if (event.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (addresses.hidden) openList();
      else highlight(active + (event.key === "ArrowDown" ? 1 : -1));
    } else if (!addresses.hidden && event.key === "Enter") {
      event.preventDefault();
      choose(addresses.children[active].dataset.address);
    } else if (!addresses.hidden && event.key === "Tab" && !event.shiftKey && addresses.querySelector("button")) {
      event.preventDefault();
      (addresses.children[active].querySelector("button") || addresses.querySelector("button")).focus();
    } else if (event.key === "Escape" || event.key === "Tab") closeList();
  };
  addresses.onkeydown = event => {
    if (event.key === "Escape") { closeList(); url.focus(); }
  };
  addresses.onfocusout = event => {
    if (!addresses.contains(event.relatedTarget)) closeList();
  };
  document.addEventListener("pointerdown", event => {
    if (!get("settings").contains(event.target)) closeList();
  }, {signal:scope.signal});
  function displayAddress(address, message = "") {
    selected = address;
    url.value = serverLabel(address);
    url.title = url.value;
    updateRefresh();
    saved.textContent = message + (environment ? "当前环境：" + environment :
      "未使用已授权环境，当前仅查询源码示例。");
  }
  async function selectAddress(address, message = "") {
    const name = options.environments.find(key => options.environmentUrls[key] === address) || "";
    if (name !== environment || selected !== address) await change(name, address);
    displayAddress(address, message);
  }
  url.oninput = () => {
    closeList();
    url.title = url.value;
    updateRefresh();
    saved.textContent = editing() ? "编辑中，保存后生效。" : environment ? "当前环境：" + environment : "当前仅查询源码示例。";
  };
  async function choose(address) {
    if (url.disabled) return;
    lockSettings(true);
    view.disabled(true);
    try { await selectAddress(address); }
    catch (error) { saved.textContent = error.message; }
    finally { lockSettings(false); view.disabled(false); url.focus(); }
  }
  get("settings").onsubmit = async event => {
    event.preventDefault();
    if (saving || url.disabled) return;
    saving = true;
    lockSettings(true);
    view.disabled(true);
    saved.textContent = "正在保存…";
    try {
      const data = await api("address", editing() ? {serverAddress:url.value.trim()} : {url:selected});
      options.addresses = data.addresses;
      fillAddresses();
      await selectAddress(data.url, data.created ? "已保存。" : "地址已存在，已选中。");
    } catch (error) {
      saved.textContent = error.message;
    } finally {
      saving = false;
      lockSettings(false);
      view.disabled(false);
    }
  };
  const view = createChatView({log, form:get("form"), input:get("input"), status});
  let options, version, context = "", generation = 0, poll, sequence = 0, refresh = 0;
  const say = (text, role="assistant") => view.append({role, text});
  const info = text => { status.textContent = text; };
  function node(tag, text) {
    const el = document.createElement(tag);
    el.textContent = text;
    return el;
  }
  function button(label, fn) {
    const el = node("button", label);
    el.type = "button";
    el.onclick = () => { if (!writing && !saving && !controller.busy()) run(el, fn); };
    return el;
  }
  async function run(el, fn) {
    if (el.disabled) return;
    el.disabled = true;
    info("");
    try { await fn(); }
    catch (error) { info(error.message); }
    finally { el.disabled = false; }
  }
  async function api(op, fields={}) {
    if (editing() && !["options","address","address/delete","list"].includes(op)) {
      throw new Error("请先保存服务器地址或重新选择服务器。");
    }
    const start = generation;
    const response = await scope.fetch("/api/k1-gm/" + op, op === "options" ? {} : {
      method:"POST", headers:{"Content-Type":"application/json","X-Workbench-Action":"k1-gm"},
      body:JSON.stringify({environment, targetUrl:selected, version, ...fields})
    });
    const data = await response.json().catch(() => ({}));
    if (generation !== start) throw new Error("环境已切换，旧响应已忽略");
    if (!response.ok || !data.ok) throw new Error(data.error || "请求失败");
    return data;
  }
  function reset() {
    sequence++;
    context = "";
    bag.clear();
    log.replaceChildren();
    details.replaceChildren();
    const source = environment ? "当前环境：" + environment + "。" : "当前使用源码示例，仅供查询。";
    say(source + "直接描述需求，我会从 QA 工具和 PhpRay 中匹配方法。" +
      (options.environments.length ? "发送「切换环境」可更换数据来源。" : ""));
  }

  function choices(items, params, selected) {
    const group = node("div", "");
    group.className = "k1-task";
    const slot = node("div", "");
    group.append(slot);
    const display = item => {
      slot.replaceChildren(methodCard(item, params));
      slot.scrollIntoView({block:"nearest"});
    };
    details.append(group);
    display(selected);
    if (items.length === 1) return;
    const box = node("div", "");
    box.className = "k1-line";
    box.append(node("small", "切换方法"));
    for (const item of items) {
      box.append(button(item.title, async () => {
        const ticket = ++sequence;
        const result = await api("detail", {id:item.id});
        if (ticket === sequence && slot.isConnected) display(result.item);
      }));
    }
    group.append(box);
  }

  function retireCards() {
    if (!details.childElementCount) return;
    const titles = Array.from(details.children, group =>
      group.querySelector(".k1-result > summary")?.innerText || group.querySelector("h3")?.textContent || "");
    const summary = node("div", titles.join("、"));
    summary.className = "chat-bubble assistant";
    details.replaceWith(summary);
    details.replaceChildren();
  }

  const controller = createChatController({
    scope,
    onBusy:(_, busy) => {
      view.disabled(busy);
      lockSettings(busy || !options.defaultAddress);
      info(busy ? "正在查找 GM 方法和参数…" : "");
      if (!busy) input.focus({preventScroll:true});
    },
    onError:error => say(error.message),
    async send({message}) {
      sequence++;
      retireCards();
      const pending = bag.pending(), active = bag.active();
      if (active) bag.retire();
      else bag.clear();
      if (message === "清空对话") return reset();
      if (/^\s*(?:ssh(?:\.exe)?(?:\s|$)|date\s+-u(?:\s|$))/i.test(message)) {
        context = "";
        say("已识别本机终端命令", "user");
        say("暂不支持该功能");
        log.scrollTop = log.scrollHeight;
        return;
      }
      say(message, "user");
      if (message === "切换环境") {
        say("请选择数据来源。切换后将清空当前对话。");
        const row = node("div", "");
        row.className = "k1-line";
        for (const name of [...options.environments, ""]) {
          row.append(button(name || "源码参考 · 只读", () => change(name)));
        }
        log.append(row);
      } else if (message === "同步目录") {
        if (!environment || !options.admin) return say("请联系管理员在已配置的环境中同步目录。");
        await sync();
      } else {
        const reply = pending && message.trim().match(/^(?:玩家(?:ID)?|UID)?\s*[:：]?\s*([1-9]\d{0,18})$/i);
        if (reply) {
          await bag.show({...pending,uid:reply[1]});
          get("bag").scrollIntoView({block:"start"});
          return;
        }
        const data = await api("ask", {message, context, allowBag:bag.available(), bagActive:active});
        context = /^(再|继续|刚才|还是|改为|同样|那就)/.test(message) ? (context+" "+message).slice(-500) : message;
        if (data.intents.some(part => !part.items.length)) context = "";
        if (data.intents.filter(part=>part.bag).length > 1) {
          say("请一次发送一个背包操作，以便核对玩家和道具。");
        } else if (data.intents.every(part => !part.items.length && !part.bag)) {
          say(data.intents[0]?.answer || "暂不支持该功能");
        } else for (const part of data.intents) {
          if (part.bag) {
            say((part.aiSelected ? "AI 匹配" : "QA 工具") + " · " + part.bag.label);
            await bag.show(part.bag);
            continue;
          }
          if (!part.items.length) {
            say(part.answer || "暂不支持该功能");
            continue;
          }
          if (part.aiSelected) say("AI 匹配 · PhpRay");
          const {item} = await api("detail", {id:part.items[0].id});
          log.append(details);
          choices(part.items, data.params, item);
        }
      }
      if (bag.visible()) get("bag").scrollIntoView({block:"start"});
      else log.scrollTop = log.scrollHeight;
    }
  });
  view.bind(controller);
  function editor(item) {
    const edit = node("details", "");
    const aliases = node("input", "");
    aliases.value = item.aliases;
    aliases.maxLength = 250;
    aliases.setAttribute("aria-label","搜索别名");
    const checks = options.categories.map(tag => {
      const label = node("label", tag);
      const check = document.createElement("input");
      check.type = "checkbox";
      check.value = tag;
      check.checked = item.tags.includes(tag);
      label.prepend(check);
      return label;
    });
    edit.append(node("summary","编辑分类与搜索别名"), ...checks, aliases,
      button("保存分类", async () => {
        const tags = [...edit.querySelectorAll(":checked")].map(el => el.value);
        await api("edit",{id:item.id, tags, aliases:aliases.value});
        await load();
        info("已保存，之后同步将保留人工分类。");
      }));
    return edit;
  }
  function parameterPanel(panel, item, params, executable, state) {
    panel.classList.add("k1-fields");
    const names = {uid:"玩家ID", uids:"玩家ID", chapter_id:"目标章节号", itemId:"道具ID", itemNum:"道具数量", count:"数量",
      level:"等级", num:"数量", map_x:"横坐标", map_y:"纵坐标", x:"横坐标", y:"纵坐标",
      room_id:"房间ID", building_id:"建筑ID", vision:"视野"};
    // Only server-approved action fields may be passed to prepare. Signatures are for local examples.
    const args = executable ? item.fields.map(name => ({name})) : item.parameters.length ? item.parameters :
      (item.signature.match(/\(([^)]*)\)/)?.[1] || "").split(",").map(name => ({name:name.trim()})).filter(p => p.name);
    const fields = Object.create(null);
    for (const {name, default:initial} of args) {
      const title = Object.hasOwn(names,name) ? names[name] : name;
      const key = name === "uids" ? "uid" : ["itemNum","num"].includes(name) ? "count" : name;
      const placeholder = initial ? "默认 " + initial : name === "uids" ? "多个玩家ID用逗号分隔" :
        executable && name === "chapter_id" ? "请输入 1–40" :
        executable && name === "level" ? "1–100" : executable && name === "count" ? "1–100000" : "请输入" + title;
      // Keep IDs as strings, including 19-digit identifiers.
      const {row,focus:input} = createChatField({id:name, label:title, type:"text", placeholder,
        required:!initial, default:Object.hasOwn(params,key) ? params[key] : ""});
      input.name = name;
      if (name === "uid") input.inputMode = "numeric";
      panel.append(row);
      fields[name] = input;
    }
    if (!executable) {
      panel.append(node("small",item.readOnlyReason || "此方法未开放执行，填写的参数只在本页预览。"));
      if (args.length) {
        const sample = node("code","");
        panel.oninput = () => {
          const values = args.map(p => fields[p.name].value.trim() || p.default || p.name);
          sample.textContent = item.id + "(" + values.join(", ") + ")";
        };
        panel.oninput();
        panel.append(sample);
      }
      return;
    }
    const preview = node("div","");
    panel.append(node("small", "目标环境：" + environment + "。预览后需单独确认，才会写入测试服。"));
    panel.oninput = () => preview.replaceChildren();
    panel.append(button("预览操作", async () => {
      preview.replaceChildren();
      for (const field of Object.values(fields)) {
        if (!field.reportValidity()) return;
      }
      const values = Object.fromEntries(Object.entries(fields).map(([k,v]) => [k,v.value.trim()]));
      const plan = await api("prepare",{id:item.id, values});
      if (!panel.isConnected || item.fields.some(k => fields[k].value.trim() !== values[k])) return;
      preview.append(node("p",plan.preview),button("确认写入测试服", async () => {
        state.textContent = "执行中";
        panel.replaceChildren(node("p",plan.preview),node("p","正在等待测试服返回，请勿重复提交…"));
        writing = true;
        lockSettings(true);
        view.disabled(true);
        try {
          const data = await api("execute",{id:item.id, token:plan.token});
          state.textContent = "已返回";
          panel.lastElementChild.textContent = data.result;
        } catch (error) {
          state.textContent = "待核实";
          panel.lastElementChild.textContent = error instanceof TypeError
            ? "工作台连接中断，执行结果未知。请先核对游戏状态，勿重复提交。" : error.message;
        } finally {
          writing = false;
          lockSettings(!options.defaultAddress);
          view.disabled(false);
          const group = panel.closest(".k1-task");
          if (group?.isConnected) {
            group.querySelector(":scope > .k1-line")?.remove();
            collapseResult(group, item.title + " · " + state.textContent, panel.lastElementChild.textContent);
          }
        }
      }),button("取消", () => preview.replaceChildren()));
    }),preview);
  }
  function methodCard(item, params) {
    const executable = !!(environment && options.admin && item.fields.length && !item.readOnlyReason);
    const {panel:card,header,body,status:state} = createChatCardFrame(
      item.fields.length ? item.title : item.description || item.title, executable ? "可执行" : "仅查询");
    card.classList.add("k1-method");
    if (item.fields.length && item.description) header.title = item.description;
    parameterPanel(body,item,params,executable,state);
    if (options.admin && environment) card.append(editor(item));
    const meta = node("details","");
    meta.append(node("summary","方法详情"), node("code", item.signature),
      node("small",[item.id,item.inherited && "继承方法",item.accessible === false && "访问受限",item.origin,...item.tags].filter(Boolean).join(" · ")));
    card.append(meta);
    return card;
  }
  async function sync() {
    if (syncing) return say("正在同步目录，请稍候。");
    const start = generation;
    closeList();
    updateRefresh(true);
    try {
      await api("sync");
      say("正在同步目录，完成后会在这里通知你。");
      await load(true);
    } catch (error) {
      if (generation === start) {
        updateRefresh(false);
        throw error;
      }
    }
  }

  async function load(notify = false) {
    const ticket = ++refresh;
    scope.clearInterval(poll);
    let data;
    try { data = await api("list", {statusOnly:true}); }
    catch (error) {
      if (ticket !== refresh) return;
      updateRefresh(false);
      throw error;
    }
    if (ticket !== refresh) return;
    if (version !== data.version) { sequence++; retireCards(); }
    version = data.version;
    updateRefresh(data.status === "同步中");
    if (syncing) {
      poll = scope.setInterval(() => load(true).catch(e => say(e.message)), 1500);
    } else if (!data.total) {
      say(data.status + "。暂无可用方法。" + (options.admin ? "发送「同步目录」获取工具。" : "请联系管理员同步目录。"));
    } else if (notify) {
      const files = data.changes?.files;
      const notes = [];
      if (files?.failed?.length) notes.push("读取失败，已有缓存仅供查询：" + files.failed.join(".php、") + ".php。");
      if (files?.empty?.length) notes.push("未返回方法：" + files.empty.join(".php、") + ".php。");
      say(data.status + "，当前可查询 " + data.fileCount + " 个文件中的 " + data.total + " 个方法。" + notes.join(""));
    }
  }

  async function change(name, address = options.environmentUrls[name] || "") {
    generation++;
    refresh++;
    scope.clearInterval(poll);
    environment = name;
    try {
      if (environmentKey) {
        if (name) sessionStorage.setItem(environmentKey, name);
        else sessionStorage.removeItem(environmentKey);
      }
    } catch { /* Browser storage may be disabled. */ }
    closeList();
    syncing = false;
    displayAddress(address);
    version = undefined;
    reset();
    if (environment) await load();
  }
  async function start() {
    view.disabled(true);
    info("正在连接 K1 GM 专家…");
    try {
      options = await api("options");
      if (options.defaultAddress) {
        fillAddresses();
        reset();
        let last;
        try { last = environmentKey && sessionStorage.getItem(environmentKey); } catch {}
        if (last && options.environments.includes(last) && options.environmentUrls[last]) await change(last);
        else await selectAddress(options.addresses[0] || options.defaultAddress);
        lockSettings(false);
      } else {
        url.value = "http://koa-qa.kingsgroup.cn:8092/index.php";
        saved.textContent = "请重启工作台服务器以启用地址保存。";
        await change(options.environments[0] || "");
      }
      info("");
      view.disabled(false);
    } catch (error) {
      info(error.message);
      log.append(button("重新连接", start));
    }
  }
  start();
}
