import { showTip } from "./tips.js";

export function bindRestart(button) {
  button.hidden = false;
  button.onclick = async () => {
    if (!window.confirm("重启将短暂中断工作台连接。确定重启服务器和服务器侧 Local Agent？")) return;

    button.disabled = true;
    button.textContent = "重启中…";
    try {
      const response = await fetch("/api/workbench/restart", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Workbench-Action": "restart" },
        body: "{}",
        signal: AbortSignal.timeout(5000),
      });
      const result = await response.json();
      if (!response.ok || !result.ok) throw new Error(result.error || "重启请求失败");

      const deadline = Date.now() + 45000;
      while (Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        const status = await fetch("/api/workbench/restart", {
          cache: "no-store",
          signal: AbortSignal.timeout(3000),
        }).then(response => response.json()).catch(() => null);
        const restart = status?.restart;
        if (restart?.id !== result.id) continue;
        if (restart.phase === "failed") throw new Error(restart.error);
        if (restart.phase === "complete") {
          showTip("工作台服务器和 Local Agent 已重启", { type: "success" });
          return;
        }
      }
      throw new Error("等待重启结果超时，请检查服务器状态");
    } catch (error) {
      showTip(error.message, { type: "error", duration: 6000 });
    } finally {
      button.disabled = false;
      button.textContent = "重启服务器";
    }
  };
}
