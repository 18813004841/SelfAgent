import { createPageScope } from "../shared/page-scope.js";

let scope;
const roleNames = { user: "普通用户", advanced: "高级用户", developer: "开发者", admin: "管理员" };

function fillRoles(select, role) {
  for (const [value, label] of Object.entries(roleNames)) select.add(new Option(label, value, value === role));
  select.value = role;
}

export async function mount(root) {
  const page = scope = createPageScope();
  const form = root.querySelector("#user-form");
  const submit = form.querySelector('button[type="submit"]');
  const message = root.querySelector("#user-msg");
  const status = root.querySelector("#users-status");
  const list = root.querySelector("#users-list");
  const tableRegion = list.closest(".users-table");
  const creationRole = form.querySelector("#u-role");
  fillRoles(creationRole, "user");

  async function request(url, method = "GET", body) {
    const options = { method };
    if (body) {
      options.headers = { "Content-Type": "application/json" };
      options.body = JSON.stringify(body);
    }
    const response = await page.fetch(url, options);
    const data = await response.json();
    if (!response.ok || !data.ok) throw new Error(data.error || `HTTP ${response.status}`);
    return data;
  }

  function renderUser(user) {
    const row = document.createElement("tr");
    const name = document.createElement("th");
    name.scope = "row";
    name.textContent = user.username;
    row.append(name);
    row.insertCell().textContent = user.display_name || "—";

    const select = document.createElement("select");
    select.setAttribute("aria-label", `${user.username}的角色`);
    fillRoles(select, user.role);
    row.insertCell().append(select);
    row.insertCell().textContent = user.enabled ? "启用" : "停用";
    const save = document.createElement("button");
    save.type = "button";
    save.textContent = "保存";
    save.setAttribute("aria-label", `保存${user.username}的角色`);
    row.insertCell().append(save);
    save.onclick = async () => {
      if (!select.value || save.disabled) return;
      save.disabled = select.disabled = true;
      status.textContent = `正在保存 ${user.username} 的角色…`;
      try {
        await request(`/api/users/${encodeURIComponent(user.id)}`, "PATCH", { role: select.value });
        status.textContent = `已保存 ${user.username} 的角色。`;
      } catch (error) {
        status.textContent = `保存失败：${error.message}`;
      } finally {
        save.disabled = select.disabled = false;
      }
    };
    return row;
  }

  async function refresh() {
    try {
      const { users } = await request("/api/users");
      list.replaceChildren(...users.map(renderUser));
      tableRegion.hidden = users.length === 0;
      status.textContent = users.length ? `共 ${users.length} 位用户` : "暂无用户";
    } catch (error) {
      status.textContent = `读取用户失败：${error.message}`;
    }
  }

  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = true;
    message.textContent = "正在创建用户…";
    try {
      await request("/api/users", "POST", {
        username: form.querySelector("#u-name").value,
        display_name: form.querySelector("#u-display").value,
        password: form.querySelector("#u-pass").value,
        role: creationRole.value,
      });
      message.textContent = "用户已创建。";
      form.reset();
      await refresh();
    } catch (error) {
      message.textContent = `创建失败：${error.message}`;
    } finally {
      submit.disabled = false;
    }
  };
  await refresh();
}

export function unmount() { scope?.dispose(); }
