import { createPageScope } from "../shared/page-scope.js";
import { readAuthSession } from "../shared/auth-form.js";

const roleNames = { user: "普通用户", advanced: "高级用户", developer: "开发者", admin: "管理员" };
let scope;

export async function mount(root = document) {
  const page = createPageScope();
  scope = page;
  const msg = root.querySelector("#profile-msg");
  const buttons = root.querySelectorAll(".profile-card button");
  root.querySelector("#profile-logout").addEventListener("click", async () => {
    buttons.forEach(button => { button.disabled = true; });
    try {
      const response = await page.fetch("/api/auth/logout", { method: "POST" });
      if (!response.ok || !(await response.json()).ok) throw new Error();
      location.replace("/login");
    } catch {
      buttons.forEach(button => { button.disabled = false; });
      msg.textContent = "退出登录失败，请重试。";
    }
  }, { signal: page.signal });

  try {
    const { user } = await readAuthSession(page);
    if (page.signal.aborted) return;
    if (!user) {
      location.replace("/login");
      return;
    }
    root.querySelector("#profile-username").textContent = user.username;
    root.querySelector("#profile-display").textContent = user.display_name || "—";
    root.querySelector("#profile-role").textContent = roleNames[user.role] || user.role;
  } catch {
    msg.textContent = "无法读取账号信息，请刷新页面重试。";
  }
}
export function unmount() { scope?.dispose(); }
