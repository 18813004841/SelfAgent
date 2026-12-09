import { bindAuthForm } from "../shared/auth-form.js";

let scope;
export function mount(root = document) {
  scope = bindAuthForm(root.querySelector("#login-form"), root.querySelector("#login-msg"), {
    url: "/api/auth/login",
    pending: "正在登录…",
    failure: "登录失败，请重试。",
    onSuccess: () => { location.href = "/"; },
  });
}
export function unmount() { scope?.dispose(); }
