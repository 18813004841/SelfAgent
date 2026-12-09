import { createPageScope } from "./page-scope.js";

export function bindAuthForm(form, status, { url, pending, failure, onSuccess }) {
  const scope = createPageScope();
  const submit = form.querySelector('button[type="submit"]');
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (submit.disabled) return;

    submit.disabled = true;
    status.dataset.state = "pending";
    status.textContent = pending;
    try {
      const response = await scope.fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(Object.fromEntries(new FormData(form))),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw new Error(data.error || failure);
      status.dataset.state = "success";
      onSuccess();
    } catch (error) {
      status.dataset.state = "error";
      status.textContent = error.message || failure;
    } finally {
      submit.disabled = false;
    }
  }, { signal: scope.signal });
  return scope;
}
