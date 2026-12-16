import { mountPermissions } from "./jenkins-permissions.js";
import { mountBuildChat } from "./jenkins-cards.js";
import { button, element, labels } from "./jenkins-card-fields.js";
import { createPageScope } from "../shared/page-scope.js";
let scope;

function mountAccount(request) {
  const heading = document.querySelector("#jenkins-list-heading");
  const dialog = element("dialog"), form = element("form");
  dialog.id = "jenkins-account";
  dialog.setAttribute("aria-labelledby", "jenkins-account-title");
  const title = element("h2", "Jenkins 账号配置");
  title.id = "jenkins-account-title";
  const nameLabel = element("label", "Jenkins 账号"), passwordLabel = element("label", "密码");
  const username = element("input"), password = element("input");
  username.autocomplete = "off";
  username.required = true;
  username.maxLength = 128;
  password.type = "password";
  password.autocomplete = "new-password";
  password.maxLength = 4096;
  nameLabel.append(username);
  passwordLabel.append(password);
  const status = element("p");
  status.setAttribute("role", "status");
  const actions = element("div", "", "account-actions");
  const save = element("button", "保存配置", "primary");
  save.type = "submit";
  actions.append(button("关闭", () => dialog.close()), save);
  form.append(title, element("p", "所有已确认的 Jenkins 实例共用此账号。保存后，后续操作立即使用新配置。", "muted"),
    nameLabel, passwordLabel, status, actions);
  dialog.append(form);
  let busy = false, account;
  function updatePassword() {
    password.required = !account?.configured || username.value.trim() !== account.username;
    password.placeholder = password.required ? "请输入密码" : "已配置，留空保留原密码";
  }
  username.oninput = updatePassword;
  async function sync(saving) {
    if (busy) return;
    busy = true;
    username.disabled = password.disabled = save.disabled = true;
    status.textContent = saving ? "正在保存…" : "正在读取…";
    try {
      const data = await request("/api/jenkins/account", saving ? {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({username:username.value.trim(), password:password.value})
      } : {cache:"no-store"});
      account = data.account;
      username.value = account.username;
      updatePassword();
      status.textContent = saving ? "已保存，后续请求将使用此账号。" :
        !account.configured ? "尚未配置密码" : account.managed ? "服务账号已配置" : "当前使用原服务端配置，保存后优先使用此处的账号。";
    } catch (error) {
      status.textContent = error.message;
    } finally {
      busy = false;
      password.value = "";
      username.disabled = password.disabled = save.disabled = !account;
    }
  }
  form.onsubmit = event => { event.preventDefault(); sync(true); };
  dialog.onclose = () => { password.value = ""; };
  heading.append(button("账号配置", () => {
    if (busy) return;
    account = null;
    form.reset();
    dialog.showModal();
    sync(false);
  }), dialog);
}

const states = {QUEUED:"排队中", RUNNING:"构建中", SUCCESS:"成功", FAILURE:"失败",
  ABORTED:"已中止", CANCELLED:"已取消", UNSTABLE:"不稳定", NOT_BUILT:"未构建", UNKNOWN:"暂无法查询"};

function buildRow(item, user, pending, stop) {
  const row = element("div", "", "jenkins-build");
  row.dataset.state = item.state;
  const link = element("a", item.build_number ? "#" + item.build_number : "查看任务");
  link.href = item.job + (item.build_number ? item.build_number + "/" : "");
  link.target = "_blank";
  link.rel = "noopener noreferrer";
  const submitted = new Date(item.submitted_at);
  const time = element("time", submitted.toLocaleTimeString("zh-CN", {hour:"2-digit", minute:"2-digit"}));
  time.title = submitted.toLocaleString("zh-CN");
  row.append(element("strong", item.card_name), element("span", labels[item.mode]),
    element("span", item.username), time, link, element("b", states[item.state] || item.state));
  if (item.state === "RUNNING") {
    const bar = element("progress");
    bar.max = 100;
    bar.setAttribute("aria-label", item.card_name + " 预计构建进度");
    if (item.percent != null) bar.value = item.percent;
    const elapsed = Math.floor(item.elapsed / 60) + "分" + item.elapsed % 60 + "秒";
    row.append(bar, element("span", (item.percent == null ? "" : "约 " + item.percent + "% · ") + elapsed));
  }
  if (["QUEUED", "RUNNING"].includes(item.state) && (user?.is_admin || user?.username === item.username)) {
    const title = item.state === "QUEUED" ? "取消排队" : "停止构建";
    const action = element("button", pending ? "处理中…" : title, "jenkins-stop");
    action.type = "button";
    action.disabled = pending;
    action.onclick = () => stop(item, title);
    row.append(action);
  }
  return row;
}

export async function mount() {
  scope = createPageScope();
  const form = document.querySelector("#jenkins-form"), ip = document.querySelector("#jenkins-ip"),
    scheme = document.querySelector("#jenkins-scheme"), port = document.querySelector("#jenkins-port"),
    save = document.querySelector("#jenkins-save"), cancel = document.querySelector("#jenkins-cancel"),
    message = document.querySelector("#jenkins-message"), list = document.querySelector("#jenkins-list"),
    status = document.querySelector("#jenkins-list-status"), title = document.querySelector("#jenkins-form-title");
  let editing = null, refreshing = false, refreshAgain = false, busy = false;
  let builds = [], polling = false, pollAgain = false;
  let currentUser;
  const stopping = new Set();
  const stopStatus = document.querySelector("#jenkins-stop-status");
  async function stopBuild(item, title) {
    const target = item.build_number ? "#" + item.build_number : "队列 #" + item.queue_id;
    const description = [item.card_name, labels[item.mode], target, item.username].join(" · ");
    if (stopping.has(item.id) || !window.confirm(`确定要${title}吗？\n${description}\n${new URL(item.job).host}`)) return;
    stopping.add(item.id);
    stopStatus.textContent = "";
    paintBuilds();
    try {
      const data = await request("/api/jenkins/cards/stop", {
        method:"POST", headers:{"Content-Type":"application/json"},
        body:JSON.stringify({id:item.id, state:item.state})
      });
      stopStatus.textContent = description + " · " + data.message;
    } catch (error) {
      stopStatus.textContent = description + " · " + error.message;
    } finally {
      await pollBuilds();
      stopping.delete(item.id);
      paintBuilds();
    }
  }
  function paintBuilds() {
    for (const slot of list.querySelectorAll(".jenkins-builds")) {
      const matches = builds.filter(item => item.job.startsWith(slot.dataset.base));
      slot.replaceChildren(...matches.map(item => buildRow(item, currentUser, stopping.has(item.id), stopBuild)));
    }
  }
  async function pollBuilds() {
    if (polling) { pollAgain = true; return; }
    polling = true;
    const notice = document.querySelector("#jenkins-progress-status");
    try {
      const data = await request("/api/jenkins/cards/progress", {cache:"no-store"});
      builds = data.items;
      paintBuilds();
      notice.textContent = "";
    } catch (error) {
      notice.textContent = "构建进度未更新：" + error.message;
    } finally {
      polling = false;
      if (pollAgain) { pollAgain = false; pollBuilds(); }
    }
  }
  const users = document.querySelector("#jenkins-users"), targets = document.querySelector("#jenkins-register-targets"),
    registerForm = document.querySelector("#jenkins-register-form"), registerMessage = document.querySelector("#jenkins-register-message"),
    registerResults = document.querySelector("#jenkins-register-results"), registerSubmit = document.querySelector("#jenkins-register-submit");
  let registerBusy = false;
  async function initUsers() {
    try {
      const session = await request("/api/auth/session", {cache:"no-store"});
      currentUser = session.user;
      users.hidden = false;
      document.querySelector("#jenkins-permissions-tab").hidden = !session.user?.is_admin;
      document.querySelectorAll("[data-jenkins-manage]").forEach(section => { section.hidden = !session.user?.modules?.includes("manage"); });
      if (session.user?.modules?.includes("manage")) {
        mountBuildChat(request, pollBuilds, scope);
        pollBuilds();
        scope.setInterval(pollBuilds, 10000);
      }
      if (session.user?.is_admin) {
        if (session.user.modules?.includes("manage")) mountAccount(request);
        mountPermissions(scope);
      }
    } catch { users.hidden = true; }
  }
  function renderTargets(items) {
    const selected = new Set([...targets.querySelectorAll("input:checked")].map(input => input.value));
    targets.replaceChildren();
    if (!items.length) { targets.textContent = "请先添加 Jenkins"; return; }
    for (const item of items) {
      const label = document.createElement("label"), input = document.createElement("input");
      input.type = "checkbox"; input.value = item.ip; input.checked = selected.has(item.ip); input.disabled = registerBusy;
      label.append(input, document.createTextNode(` ${item.ip}`)); targets.append(label);
    }
  }
  registerForm.onsubmit = async event => {
    event.preventDefault(); if (registerBusy) return;
    const ips = [...targets.querySelectorAll("input:checked")].map(input => input.value),
      password = document.querySelector("#jenkins-register-password"), confirm = document.querySelector("#jenkins-register-confirm");
    if (!ips.length) { registerMessage.textContent = "请选择 Jenkins"; return; }
    if (password.value !== confirm.value) { registerMessage.textContent = "两次输入的密码不一致"; return; }
    registerBusy = true; registerSubmit.disabled = true; registerMessage.textContent = "正在注册，请稍候..."; registerResults.replaceChildren();
    try {
      const body = {ips, username:document.querySelector("#jenkins-register-username").value.trim(), fullname:document.querySelector("#jenkins-register-fullname").value.trim(), email:document.querySelector("#jenkins-register-email").value.trim(), password:password.value};
      const data = await request("/api/jenkins/register", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)});
      for (const result of data.results) { const li = document.createElement("li"); li.textContent = `${result.ip}：${result.message}`; registerResults.append(li); }
      registerMessage.textContent = "处理完成，请查看各实例结果。";
    } catch (error) { registerMessage.textContent = `请求失败：${error.message}。请先检查目标 Jenkins 中的账号，再决定是否重试。`; }
    finally { password.value = ""; confirm.value = ""; registerBusy = false; registerSubmit.disabled = false; targets.querySelectorAll("input").forEach(input => { input.disabled = false; }); }
  };
  function reset() {
    editing = null; form.reset(); title.textContent = "添加 Jenkins";
    save.textContent = "添加"; cancel.hidden = true;
  }
  async function request(url, options) {
    const response = await scope.fetch(url, options);
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || `请求失败 (${response.status})`);
    return data;
  }
  function render(items) {
    list.replaceChildren();
    renderTargets(items);
    status.textContent = items.length ? "" : "暂无 Jenkins，使用上方表单添加。";
    for (const item of items) {
      const row = document.createElement("div"); row.className = "jenkins-row";
      const link = document.createElement("a"); link.href = item.url; link.target = "_blank";
      link.rel = "noopener noreferrer"; link.className = "jenkins-link";
      const name = document.createElement("strong"); name.textContent = item.ip;
      const info = document.createElement("span");
      const online = { online: "在线", offline: "离线", unknown: "未知" };
      const connected = { connected: "已连接", disconnected: "未连接", unknown: "未知" };
      info.textContent = `Jenkins：${online[item.online]} · 中央服务器：${connected[item.connected]} · ${item.scheme.toUpperCase()}:${item.port}`;
      const edit = document.createElement("button"); edit.type = "button"; edit.textContent = "修改";
      edit.onclick = () => { editing = item.ip; ip.value = item.ip; scheme.value = item.scheme; port.value = item.port; title.textContent = "修改 Jenkins"; save.textContent = "保存"; cancel.hidden = false; message.textContent = ""; ip.focus(); };
      const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "删除";
      remove.onclick = async () => {
        if (busy || !window.confirm(`确定删除 ${item.ip}？`)) return;
        busy = true; remove.disabled = true; save.disabled = true;
        try { await request("/api/jenkins/delete", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({ip:item.ip})}); if (editing === item.ip) reset(); message.textContent = "已删除"; await refresh(); }
        catch (error) { message.textContent = `删除失败：${error.message}`; }
        finally { busy = false; remove.disabled = false; save.disabled = false; }
      };
      link.append(name, info); row.append(link, edit, remove); list.append(row);
      const slot = element("div", "", "jenkins-builds");
      slot.dataset.base = item.url;
      list.append(slot);
    }
    paintBuilds();
  }
  async function refresh() {
    if (refreshing) { refreshAgain = true; return; }
    refreshing = true;
    try { const data = await request("/api/jenkins", {cache:"no-store"}); render(data.servers); }
    catch (error) { status.textContent = `加载失败：${error.message}`; }
    finally { refreshing = false; if (refreshAgain) { refreshAgain = false; await refresh(); } }
  }
  cancel.onclick = reset;
  form.onsubmit = async event => {
    event.preventDefault(); if (busy) return;
    busy = true; save.disabled = true; message.textContent = "正在保存...";
    try {
      const body = {ip:ip.value.trim(), scheme:scheme.value, port:port.value};
      if (editing !== null) body.old_ip = editing;
      await request("/api/jenkins/save", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)});
      reset(); message.textContent = "已保存"; await refresh();
    } catch (error) { message.textContent = `保存失败：${error.message}`; }
    finally { busy = false; save.disabled = false; }
  };
  await initUsers();
  scope.setInterval(refresh, 15000);
  await refresh();
}
export function unmount() { scope?.dispose(); }
