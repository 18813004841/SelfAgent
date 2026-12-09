import { bindAuthForm } from "../shared/auth-form.js";

let scope;
export function mount(root = document) {
  const form = root.querySelector("#register-form");
  const status = root.querySelector("#register-msg");
  scope = bindAuthForm(form, status, {
    url: "/api/auth/register",
    pending: "正在注册…",
    failure: "注册失败，请重试。",
    onSuccess: () => {
      form.reset();
      status.textContent = "注册成功，请返回登录。";
    },
  });
}
export function unmount() { scope?.dispose(); }
