import { createPageScope } from "./page-scope.js";

export async function readAuthSession(scope) {
  const response = await scope.fetch("/api/auth/session", { cache: "no-store" });
  const data = await response.json();
  if (!response.ok || !data.ok) throw new Error("无法读取登录状态，请刷新页面重试。");
  return data;
}

export function bindAuthForm(form, status, {
  url, pending, failure, onSuccess, redirect, scope = createPageScope(),
  buttons = form.querySelectorAll('button[type="submit"]'),
}) {
  const submit = form.querySelector('button[type="submit"]');
  const lock = (disabled) => buttons.forEach(button => { button.disabled = disabled; });
  window.addEventListener("pageshow", event => {
    if (event.persisted) {
      lock(false);
      if (status.dataset.state === "pending") status.textContent = "";
    }
  }, { signal: scope.signal });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;

    lock(true);
    status.dataset.state = "pending";
    status.textContent = pending;
    let navigating = false;
    try {
      const response = await scope.fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new FormData(form))),
      });
      const data = await response.json();
      if (scope.signal.aborted) return;
      if (!response.ok || !data.ok) throw new Error(data.error || failure);
      if (redirect) {
        const destination = redirect(data);
        form.reset();
        location.assign(destination);
        navigating = true;
        return;
      }
      status.dataset.state = "success";
      onSuccess();
    } catch (error) {
      status.dataset.state = "error";
      status.textContent = error instanceof TypeError || error instanceof SyntaxError ? failure : error.message || failure;
    } finally {
      // 跳转期间保持禁用，浏览器从缓存返回时由 pageshow 恢复。
      if (!navigating) lock(false);
    }
  }, { signal: scope.signal });
  // 表单在脚本加载前保持禁用，避免浏览器提前执行默认提交。
  submit.disabled = false;
  return scope;
}
