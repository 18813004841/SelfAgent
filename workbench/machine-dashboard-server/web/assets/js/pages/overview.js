import { createPageScope } from "../shared/page-scope.js";
let scope;
async function refresh(root, page) {
  const error = root.querySelector("#overview-error");
  const button = root.querySelector("#overview-refresh");
  const hostname = root.querySelector("#hostname");
  if (button.disabled) return;
  button.disabled = true;
  error.textContent = "正在刷新状态…";
  try {
    const response = await page.fetch("/api/machines", { cache: "no-store" });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const data = await response.json();
    if (!data.ok) throw new Error(data.error || "加载失败");
    const machine = data.machines?.[0];
    if (!machine) throw new Error("没有本机数据");
    hostname.textContent = machine.hostname;
    root.querySelector("#system").textContent = machine.os;
    const metricsResponse = await page.fetch(
      `/api/machine/${encodeURIComponent(machine.machine_id)}/metrics`,
      { cache: "no-store" },
    );
    if (!metricsResponse.ok) throw new Error(`HTTP ${metricsResponse.status}`);
    const { metrics } = await metricsResponse.json();
    root.querySelector("#memory").textContent =
      metrics.memory?.percent != null ? `${metrics.memory.percent}%` : "—";
    root.querySelector("#disk").textContent =
      (metrics.disks || []).map((x) => `${x.mount} ${x.percent}%`).join("、") ||
      "—";
    root.querySelector("#ip").textContent =
      (metrics.ips || []).join("、") || "—";
    error.textContent = "状态已更新。";
  } catch (e) {
    if (hostname.textContent === "正在读取机器信息…") hostname.textContent = "机器信息不可用";
    for (const id of ["memory", "disk", "ip"]) root.querySelector(`#${id}`).textContent = "—";
    error.textContent = `刷新失败：${e.message}`;
  } finally {
    button.disabled = false;
  }
}
export async function mount(root) {
  const page = createPageScope();
  scope = page;
  root.querySelector("#overview-refresh").onclick = () => refresh(root, page);
  await refresh(root, page);
}
export function unmount() {
  scope?.dispose();
}
