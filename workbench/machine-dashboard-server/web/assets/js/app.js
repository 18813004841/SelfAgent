const pageTitles = {
  home: "工作台",
  "koa-experts": "KOA 专家",
  "koa-gm": "K1 GM 专家",
  overview: "总览",
  scheduler: "定时任务",
  "code-review": "代码检查",
  tasks: "任务",
  "server-maintenance": "服务器开发维护",
  "server-codex": "服务器功能维护",
  "intelligent-maintenance": "智能维护历史",
  "project-37-maintenance": "37工程维护",
  frontend: "前端模块",
  "package-error-analysis": "打包报错分析",
  "package-error-analysis-task": "报错分析任务",
  store: "商城",
  "skin-store": "皮肤商城",
  manage: "管理",
  jenkins: "Jenkins 管理",
  "jenkins-card-editor": "打包卡片配置",
  "central-server": "中央服务器管理",
  "openai-agent": "OpenAiAgent 管理",
  "local-codex": "本地 Codex",
  "local-codex-task": "Codex 任务",
  settings: "设置",
  "test-scheduler": "测试任务",
  login: "登录",
  users: "用户管理",
  profile: "用户中心",
};
const pageModules = {
  "koa-gm": () => import("./pages/koa-gm.js"),
  overview: () => import("./pages/overview.js"),
  scheduler: () => import("./pages/scheduler.js"),
  "code-review": () => import("./pages/code-review.js"),
  tasks: () => import("./pages/tasks.js"),
  frontend: () => import("./pages/frontend.js"),
  "project-37-maintenance": () => import("./pages/project-37-maintenance.js"),
  "server-codex": () => import("./pages/server-codex.js"),
  "intelligent-maintenance": () => import("./pages/intelligent-maintenance.js"),
  "package-error-analysis": () => import("./pages/package-error-analysis.js"),
  "package-error-analysis-task": () => import("./pages/package-error-analysis-task.js"),
  store: () => import("./pages/store.js"),
  "skin-store": () => import("./pages/skin-store.js"),
  settings: () => import("./pages/settings.js"),
  manage: () => import("./pages/manage.js"),
  jenkins: () => import("./pages/jenkins.js"),
  "jenkins-card-editor": () => import("./pages/jenkins-card-editor.js"),
  "central-server": () => import("./pages/central-server.js"),
  "openai-agent": () => import("./pages/openai-agent.js"),
  "local-codex": () => import("./pages/local-codex.js"),
  "local-codex-task": () => import("./pages/local-codex-task.js"),
  "test-scheduler": () => import("./pages/test-scheduler.js"),
  login: () => import("./pages/login.js"),
  users: () => import("./pages/users.js"),
  profile: () => import("./pages/profile.js"),
};
let currentUser;
import { applySkin } from "./shared/skin.js";
import { configureAttachmentLimits } from "./shared/codex-images.js";
import { bindRestart } from "./shared/restart.js";
const levels = {user:1, advanced:2, developer:3, admin:4};
const maintenancePages = new Set(["local-codex", "local-codex-task", "openai-agent"]);
const maintenanceMessage = "维护中....";
function lacksModule(page) {
  if (!currentUser) return false;
  if (page === "jenkins-card-editor") return !currentUser.modules?.includes("manage") ||
    !(currentUser.is_admin || levels[currentUser.role] >= levels.developer);
  if (page === "users") return !currentUser.is_admin || !currentUser.modules?.includes("manage");
  if (["server-codex", "intelligent-maintenance"].includes(page)) return !currentUser.is_admin;
  const aliases = {"project-37-maintenance": "server-maintenance", "package-error-analysis": "frontend", "package-error-analysis-task": "frontend", "skin-store": "store", "local-codex-task": "local-codex", "test-scheduler": "scheduler"};
  if (["home", "profile", "jenkins", "login", "koa-experts", "koa-gm"].includes(page)) return false;
  const module = aliases[page] || page;
  if (Array.isArray(currentUser.modules)) return !currentUser.modules.includes(module);
  return ["central-server", "openai-agent", "server-maintenance"].includes(module) && (levels[currentUser.role] || 1) < 3;
}
function applyPermissions(root = document) {
  if (!currentUser) return;
  const level = levels[currentUser.role] || 1;
  root.querySelectorAll("[data-page]").forEach(el => {
    if (lacksModule(el.dataset.page)) {
      el.remove();
    } else if (maintenancePages.has(el.dataset.page)) {
      el.classList.add("is-maintenance");
      el.title = maintenanceMessage;
      const icon = el.querySelector(".home-icon, .module-arrow");
      if (icon && icon.textContent !== "🔒") icon.textContent = "🔒";
    }
  });
  root.querySelectorAll(".home-zone").forEach(zone => {
    if (!zone.querySelector(".home-card")) zone.remove();
  });
  if (level < 2) {
    root.querySelectorAll("#scheduler-start, #scheduler-stop, #schedule-add, #schedule-create, #review-save, #review-run, #review-stop, #review-clear-history, #review-choose, #review-skill-add, .review-skill-row button, [data-delete], .schedule-delete").forEach(el => { el.hidden = true; });
    root.querySelectorAll(".review-bar input, .review-skill input, .review-skill select").forEach(el => { el.disabled = true; });
  }
}
let activeModule;
let navigation = 0;
let entrance;
const pageHistory = [];
let restoringHistory = false;
function updateBackButton() {
  const button = document.querySelector("#page-back");
  if (!button) return;
  button.hidden = pageHistory.length <= 1;
}
export async function load(page, options = {}) {
  const parts = String(page).split("?");
  const name = parts[0];
  const query = parts[1] || "";
  if (!(name in pageTitles)) return;
  if (name === "jenkins-card-editor" && lacksModule(name)) return;
  if (maintenancePages.has(name)) {
    window.alert(maintenanceMessage);
    return;
  }
  document.querySelectorAll("#sidebar [data-page]").forEach(button => {
    const active = button.dataset.page === name;
    button.classList.toggle("active", active);
    button.setAttribute("aria-current", active ? "page" : "false");
  });
  if (!options.fromHistory && !restoringHistory) {
    const current = pageHistory[pageHistory.length - 1];
    if (current !== name) pageHistory.push(name);
  }
  updateBackButton();
  const version = ++navigation;
  entrance?.cancel();
  activeModule?.unmount();
  activeModule = undefined;
  const content = document.querySelector("#content");
  try {
    const template = document.getElementById(name + "-template");
    const response = template ? null : await fetch(`/pages/${name}.html`, { cache: "no-store" });
    if (response && !response.ok) throw new Error(`页面加载失败：${response.status}`);
    const html = template ? template.innerHTML : await response.text();
    const module = pageModules[name] ? await pageModules[name]() : undefined;
    if (version !== navigation) return;
    content.innerHTML = html;
    const pageRoot = content.firstElementChild;
    if (pageRoot && !pageRoot.dataset.uiId) pageRoot.dataset.uiId = `${name}.page`;
    applyPermissions(content);
    const empty = content.querySelector(".home-empty");
    if (empty) empty.hidden = Boolean(content.querySelector(".home-card"));
    document.querySelector("#home-entry").hidden = !currentUser || name === "home";
    document.querySelector("#title").textContent = pageTitles[name];
    document.title = `${pageTitles[name]} · SelfAgent 工作台`;
    if (options.moveFocus) {
      content.focus({ preventScroll: true });
      if (!window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
        entrance = content.animate(
          [{ opacity: 0.65, transform: "translateY(4px)" }, { opacity: 1, transform: "none" }],
          { duration: 200, easing: "ease-out" },
        );
      }
    }
    activeModule = module;
    await module?.mount(content, new URLSearchParams(query), {
      userId: currentUser?.id ?? currentUser?.username,
      canEditScheduleTime: levels[currentUser?.role] >= levels.developer,
    });
    if (version !== navigation) return;
    applyPermissions(content);
  } catch (error) {
    if (version !== navigation) return;
    activeModule?.unmount();
    content.textContent = `加载失败：${error.message}`;
    console.error(error);
  }
}
async function boot() {
  applySkin();
  const session = await fetch("/api/auth/session", {cache:"no-store"}).then(r=>r.json());
  if (!session.user) { document.querySelector("#sidebar").hidden=true; pageHistory.length = 0; await load("login"); return; }
  currentUser = session.user;
  configureAttachmentLimits(session.chat_attachment_limits);
  if (currentUser.is_admin) bindRestart(document.querySelector("#restart-server"));
  new MutationObserver(() => applyPermissions()).observe(document.querySelector("#content"), {childList:true, subtree:true});
  document.querySelector("#profile-name").textContent = session.user.display_name || session.user.username;
  document.querySelector("#profile-entry").hidden = false;
  document.querySelector("#settings-entry").hidden = lacksModule("settings");
  pageHistory.length = 0;
  await load("home");
}
document.querySelector("#page-back").onclick = () => {
  if (!pageHistory.length) return;
  pageHistory.pop();
  const previous = pageHistory[pageHistory.length - 1] || "home";
  restoringHistory = true;
  load(previous, { fromHistory: true, moveFocus: true }).finally(() => { restoringHistory = false; updateBackButton(); });
};
window.addEventListener("popstate", () => {});
window.addEventListener("workbench:navigate", (event) => load(event.detail, { moveFocus: true }));
document.addEventListener("click", (event) => {
  const button = event.target.closest("[data-page]");
  if (button && !lacksModule(button.dataset.page)) load(button.dataset.page, { moveFocus: true });
});
document.querySelector("#collapse").onclick = () => {
  const sidebar = document.querySelector(".sidebar");
  sidebar.classList.toggle("collapsed");
  document.querySelector("#collapse").textContent = sidebar.classList.contains(
    "collapsed",
  )
    ? "›"
    : "‹";
};
boot().catch(()=>load("login"));

