import { createPageScope } from "../shared/page-scope.js";
import { formatReviewLogData } from "../shared/review-log.js";
let scope;
const fetch = (...args) => scope.fetch(...args);
const setInterval = (...args) => scope.setInterval(...args);
let stopLogSelectionWatch = () => {};
async function initCodeReview() {
  const taskId = window.__selectedTaskId || "code-review-daily";
  window.__selectedTaskId = taskId;
  const msg = document.getElementById("review-config-msg"),
    log = document.getElementById("review-log");
  let skillsLoaded = false,
    extraLoaded = false;
  let lastLogText = null;
  let pendingLogText = null;
  function setLogText(nextText) {
    const wasAtBottom = log.scrollHeight - log.scrollTop - log.clientHeight <= 8;
    const previousScrollTop = log.scrollTop;
    log.textContent = nextText;
    log.scrollTop = wasAtBottom ? log.scrollHeight : Math.min(previousScrollTop, Math.max(0, log.scrollHeight - log.clientHeight));
  }
  function flushPendingLog() {
    const selection = window.getSelection();
    const selectingLog =
      selection &&
      selection.type === "Range" &&
      !selection.isCollapsed &&
      log.contains(selection.anchorNode) &&
      log.contains(selection.focusNode);
    if (!selectingLog && pendingLogText !== null) {
      setLogText(pendingLogText);
      lastLogText = pendingLogText;
      pendingLogText = null;
    }
  }
  document.addEventListener("selectionchange", flushPendingLog);
  stopLogSelectionWatch = () =>
    document.removeEventListener("selectionchange", flushPendingLog);
  const skills =
    document.getElementById("review-skill-paths") ||
    document.createElement("div");
  const project = document.getElementById("review-project-path");
  const projectChoose = document.getElementById("review-choose");
  let choosing = false;
  async function chooseDirectory(button, input, feedback) {
    if (choosing) {
      feedback.textContent = "请先完成已打开的目录选择";
      return;
    }
    choosing = true;
    button.disabled = true;
    button.textContent = "选择中…";
    feedback.textContent = "正在工作台服务器上打开目录窗口…";
    try {
      const response = await fetch("/api/scheduler-tasks/code-review/choose", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ current_path: project.value.trim() }),
        signal: AbortSignal.timeout(130000),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw Error(data.error || "无法打开目录窗口");
      if (data.project_path) {
        input.value = data.project_path;
        feedback.textContent = "已选择目录，请保存配置";
      } else {
        feedback.textContent = "已取消选择，原路径未变";
      }
    } catch (error) {
      feedback.textContent = error.name === "TimeoutError"
        ? "目录选择超时，请重试或手动输入路径"
        : "选择目录失败：" + error.message;
    } finally {
      choosing = false;
      button.disabled = false;
      button.textContent = "选择目录";
    }
  }
  function addSkill(path = "") {
    const row = document.createElement("div");
    row.className = "review-skill-row";
    const input = document.createElement("input");
    input.value = path;
    input.placeholder = "Skill 目录";
    const choose = document.createElement("button");
    choose.type = "button";
    choose.textContent = "选择目录";
    const feedback = document.createElement("small");
    feedback.setAttribute("role", "status");
    choose.onclick = () => chooseDirectory(choose, input, feedback);
    const remove = document.createElement("button");
    remove.type = "button";
    remove.textContent = "删除";
    remove.onclick = () => { row.remove(); feedback.remove(); };
    row.append(input, choose, remove);
    skills.append(row, feedback);
  }
  const skillAdd = document.getElementById("review-skill-add");
  if (skillAdd) skillAdd.onclick = () => addSkill();
  function render(x) {
    if (Object.prototype.hasOwnProperty.call(x, "feishu_webhook_configured"))
      document.getElementById("review-feishu-status").textContent = x.feishu_webhook_configured ? "已配置" : "未配置";
    if (Object.prototype.hasOwnProperty.call(x, "feishu_webhook"))
      document.getElementById("review-feishu-webhook").value = x.feishu_webhook || "";
    const extra = document.getElementById("review-extra-rules");
    if (!extraLoaded && extra) {
      extra.checked = !!x.allow_extra_rules;
      const threshold = document.getElementById("review-failure-threshold");
      if (threshold) threshold.value = x.failure_threshold || "high";
      extraLoaded = true;
    }
    if (!skillsLoaded) {
      const paths = Array.isArray(x.skill_paths)
        ? x.skill_paths
        : [x.skill_paths || "skills"];
      paths.forEach(addSkill);
      skillsLoaded = true;
    }
    const result = document.getElementById("review-result");
    const status = x.last_status || "未执行";
    result.textContent =
      "执行结果：" +
      ({
        succeeded: "成功",
        success: "成功",
        failed: "失败",
        running: "执行中",
        cancelled: "已取消",
        cancelling: "取消中",
      }[status] || status);
    result.className =
      "review-result " +
      (status === "succeeded" || status === "success"
        ? "success"
        : status === "failed"
          ? "failed"
          : status === "running"
            ? "running"
            : "");
    const success = document.getElementById("review-last-success");
    if (success) {
      const item = x.last_success;
      success.textContent = item
        ? `上次成功检查：${item.checked_at || "时间未知"}｜${item.sha || "SHA 未知"}｜${item.commit_message || "提交日志未知"}`
        : "上次成功检查：暂无";
      success.title = item
        ? `SHA：${item.sha || "未知"}\n提交日志：${item.commit_message || "未知"}\n提交时间：${item.commit_time || "未知"}\n检查时间：${item.checked_at || "未知"}`
        : "";
    }
    if (Object.prototype.hasOwnProperty.call(x, "project_path")) {
      document.getElementById("review-time").textContent =
        "每天 " + (x.run_at || "04:00");
      if (document.activeElement.id !== "review-project-path")
        document.getElementById("review-project-path").value =
          x.project_path || "";
      if (document.activeElement.id !== "review-branch")
        document.getElementById("review-branch").value = x.branch || "未配置";
    }
    const events = ((x.log && x.log.events) || [])
      .map(
        (e) =>
          `[${e.time}] ${e.kind === "execute" ? "执行任务" : e.kind === "progress" ? "进度更新" : "执行结果"} ${e.message}${e.data && Object.keys(e.data).length ? "\n" + formatReviewLogValue(e.data) : ""}`,
      )
      .join("\n");
    const nextLogText = events || "本次还没有执行日志";
    // 轮询时只有日志真正变化才改写 DOM，避免打断用户选中文本。
    if (lastLogText !== nextLogText) {
      const selection = window.getSelection();
      const selectingLog =
        selection &&
        selection.rangeCount > 0 &&
        log.contains(selection.anchorNode);
      if (!selectingLog) {
        setLogText(nextLogText);
        lastLogText = nextLogText;
      } else {
        pendingLogText = nextLogText;
      }
    }
  }

  function formatReviewLogValue(value) {
    if (typeof value === "string") {
      try { return JSON.stringify(JSON.parse(value), formatReviewLogData, 2); } catch (_) {
        const normalized = value
          .replace(/^GitError\(['"]?/, "GitError: ")
          .replace(/['"]\)?$/, "")
          .replaceAll("\\r\\n", "\n")
          .replaceAll("\\n", "\n")
          .replaceAll('\\"', '"')
          .replaceAll("\\'", "'");
        // Legacy records stored repr(error). Keep them readable while still
        // preserving the original message when it is not JSON.
        return normalized;
      }
    }
    if (value && typeof value === "object")
      return JSON.stringify(value, formatReviewLogData, 2);
    return String(value ?? "");
  }
  async function refresh(statusOnly = false) {
    const d = await fetch(
      "/api/scheduler-tasks/code-review/" +
        encodeURIComponent(taskId) +
        (statusOnly ? "?refresh=status" : ""),
      { cache: "no-store" },
    ).then((r) => r.json());
    if (!d.ok || !d.task) throw Error(d.error || "配置读取失败");
    render(d.task);
  }
  async function saveFeishu(clear = false) {
    const input = document.getElementById("review-feishu-webhook");
    const status = document.getElementById("review-feishu-status");
    const save = document.getElementById("review-feishu-save");
    const remove = document.getElementById("review-feishu-clear");
    const webhook = clear ? "" : input.value.trim();
    if (!clear && !webhook) { status.textContent = "请输入飞书通知地址"; return; }
    save.disabled = remove.disabled = true;
    status.textContent = "正在保存…";
    try {
      const response = await fetch("/api/scheduler-tasks/code-review/notification", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ webhook }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw Error(data.error || "保存失败");
      input.value = webhook;
      status.textContent = data.configured ? "已配置" : "未配置";
    } catch (error) { status.textContent = "保存失败：" + error.message; }
    finally { save.disabled = remove.disabled = false; }
  }
  document.getElementById("review-feishu-save").onclick = () => saveFeishu();
  document.getElementById("review-feishu-clear").onclick = () => saveFeishu(true);
  const projectFeedback = document.getElementById("review-choose-msg");
  projectChoose.onclick = () => chooseDirectory(projectChoose, project, projectFeedback);
  document.getElementById("review-save").onclick = async () => {
    msg.hidden = false;
    msg.textContent = "正在保存配置…";
    const save = document.getElementById("review-save");
    save.disabled = true;
    try {
      const response = await fetch("/api/scheduler-tasks/code-review/config", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          project_path: project.value.trim(),
          branch: document.getElementById("review-branch").value.trim(),
          skill_paths: [...skills.querySelectorAll("input")]
            .map((e) => e.value.trim())
            .filter(Boolean),
          allow_extra_rules: !!(
            document.getElementById("review-extra-rules") &&
            document.getElementById("review-extra-rules").checked
          ),
          failure_threshold:
            (document.getElementById("review-failure-threshold") &&
              document.getElementById("review-failure-threshold").value) ||
            "high",
          schedule_id: taskId,
        }),
      });
      const data = await response.json();
      if (!response.ok || !data.ok) throw Error(data.error || "请重试");
      projectFeedback.textContent = "";
      skills.querySelectorAll("small").forEach(el => { el.textContent = ""; });
      msg.textContent = "配置已保存";
      if (data.task) render(data.task);
    } catch (error) {
      msg.textContent = "保存失败：" + error.message;
    } finally {
      save.disabled = false;
    }
  };
  const stopButton = document.getElementById("review-stop");
  if (stopButton)
    stopButton.onclick = async () => {
      msg.hidden = false;
      msg.textContent = "正在终止...";
      try {
        const d = await fetch("/api/scheduler-tasks/code-review/stop", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ schedule_id: taskId }),
        }).then((r) => r.json());
        msg.textContent = d.ok ? "终止请求已发送" : "终止失败";
        if (d.task) render(d.task);
      } catch (e) {
        msg.textContent = "终止失败：" + e.message;
      }
    };
  const exportButton = document.getElementById("review-export");
  exportButton.onclick = async () => {
    msg.hidden = false;
    exportButton.disabled = true;
    try {
      let handle = null;
      if (window.showSaveFilePicker) {
        handle = await window.showSaveFilePicker({ suggestedName: "code-review-report.zip", startIn: "desktop", types: [{ description: "ZIP 压缩包", accept: { "application/zip": [".zip"] } }] });
      }
      msg.textContent = "正在生成执行报告…";
      const response = await fetch("/api/scheduler-tasks/code-review/export", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ schedule_id: taskId }),
      });
      if (!response.ok) {
        let error = "导出失败";
        try { error = (await response.json()).error || error; } catch (_) {}
        throw Error(error);
      }
      const blob = await response.blob();
      if (handle) {
        const file = await handle.createWritable();
        await file.write(blob);
        await file.close();
        msg.textContent = "执行报告已保存";
      } else {
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");
        link.href = url; link.download = "code-review-report.zip";
        document.body.appendChild(link); link.click(); link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        msg.textContent = "已开始下载；可在浏览器下载设置中选择桌面";
      }
    } catch (error) {
      msg.textContent = error.name === "AbortError" ? "已取消导出" : "导出失败：" + error.message;
    } finally { exportButton.disabled = false; }
  };
  const clearButton = document.getElementById("review-clear-history");
  if (clearButton)
    clearButton.onclick = async () => {
      const projectPath = document.getElementById("review-project-path").value.trim();
      const branch = document.getElementById("review-branch").value.trim();
      if (!confirm("确定清空该工程和分支的历史检查结果？")) return;
      msg.hidden = false;
      msg.textContent = "正在清空历史...";
      clearButton.disabled = true;
      try {
        const response = await fetch("/api/scheduler-tasks/code-review/clear-history", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ project_path: projectPath, branch, schedule_id: taskId }),
        });
        const data = await response.json();
        if (!response.ok || !data.ok) throw Error(data.error || "清空失败");
        msg.textContent = "历史检查结果已清空";
        if (data.task) render(data.task);
      } catch (error) {
        msg.textContent = "清空失败：" + error.message;
      } finally {
        clearButton.disabled = false;
      }
    };
  const runButton = document.getElementById("review-run");
  if (runButton)
    runButton.onclick = async () => {
      msg.hidden = false;
      msg.textContent = "正在执行...";
      runButton.disabled = true;
      try {
        const response = await fetch("/api/scheduler-tasks/code-review/run", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            project_path: document
              .getElementById("review-project-path")
              .value.trim(),
            branch: document.getElementById("review-branch").value.trim(),
            skill_paths: [...skills.querySelectorAll("input")]
              .map((e) => e.value.trim())
              .filter(Boolean),
            allow_extra_rules: !!(
              document.getElementById("review-extra-rules") &&
              document.getElementById("review-extra-rules").checked
            ),
            failure_threshold:
              (document.getElementById("review-failure-threshold") &&
                document.getElementById("review-failure-threshold").value) ||
              "high",
            schedule_id: taskId,
          }),
        });
        const d = await response.json();
        if (!response.ok || !d.ok)
          throw Error(d.error || d.message || "执行失败");
        msg.textContent = "执行已开始";
        if (d.task) render(d.task);
      } catch (e) {
        msg.textContent = "执行失败：" + e.message;
        setLogText(log.textContent + "\n" + msg.textContent);
      } finally {
        runButton.disabled = false;
      }
    };
  await refresh().catch((e) => {
    setLogText("配置读取失败：" + e.message);
  });
  setInterval(() => {
    if (!document.getElementById("review-log")) {
      return;
    }
    if (!document.hidden)
      refresh(true).catch((e) => {
        setLogText("状态读取失败：" + e.message);
      });
  }, 2000);
}
export async function mount() {
  scope = createPageScope();
  await initCodeReview();
}
export function unmount() {
  stopLogSelectionWatch();
  stopLogSelectionWatch = () => {};
  scope?.dispose();
}
