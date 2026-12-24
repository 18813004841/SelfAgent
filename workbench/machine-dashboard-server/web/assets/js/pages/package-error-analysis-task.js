import {createChatController} from "../shared/chat-controller.js";
import {createChatView} from "../shared/chat-view.js";
import {chatJson} from "../shared/chat-http.js";
import { imageComposer } from "../shared/codex-images.js";
import { createPageScope } from "../shared/page-scope.js";

const STAGES = ["parse", "archive", "worker", "analysis", "verify", "save_result"];
const LABELS = { parse: "解析输入和补全参数", archive: "读取归档日志", worker: "读取打包机日志", analysis: "分析日志", verify: "验证打包机根因", save_result: "保存分析结果" };
let scope;

// Older tasks have only the original human-readable lifecycle events.
export function progressForTask(task) {
  const stages = Object.fromEntries(STAGES.map(name => [name, "pending"]));
  for (const event of task?.events || []) {
    let node = event.data?.node, phase = event.data?.phase;
    if (!STAGES.includes(node) || !["start", "completed", "failed", "skipped"].includes(phase)) {
      node = STAGES.find(name => (event.message || "").startsWith(`${LABELS[name]}：`));
      const message = event.message || "";
      phase = message.includes("：开始") ? "start" : message.includes("：已跳过") ? "skipped" : message.includes("：结束，执行失败") ? "failed" : message.includes("：结束") ? "completed" : null;
    }
    if (node && phase) stages[node] = phase === "start" ? "active" : phase === "completed" ? "done" : phase;
  }
  // Tasks created before lifecycle events were introduced still have useful milestones.
  const text = (task?.events || []).map(event => event.message || "").join("\n");
  if (stages.parse === "pending" && text.includes("输入解析完成")) stages.parse = "done";
  if (stages.archive === "pending" && (text.includes("网盘日志查找完成") || text.includes("网盘日志为空") || text.includes("网盘日志读取失败"))) stages.archive = "done";
  if (stages.worker === "pending" && text.includes("使用网盘归档日志")) stages.worker = "skipped";
  if (stages.worker === "pending" && text.includes("使用在线 Worker 日志")) stages.worker = "done";
  if (task?.status === "completed") for (const name of STAGES) if (stages[name] === "pending") stages[name] = name === "worker" && stages.worker === "skipped" ? "skipped" : "done";
  if (task?.status === "completed" && stages.verify === "done" && !(task?.events || []).some(event => event.data?.node === "verify" || String(event.message || "").startsWith("验证打包机根因："))) stages.verify = "skipped";
  if (task?.status === "failed") {
    const active = STAGES.find(name => stages[name] === "active");
    if (active) stages[active] = "failed";
  }
  const done = STAGES.filter(name => stages[name] === "done").length;
  const skipped = STAGES.filter(name => stages[name] === "skipped").length;
  const percent = task ? Math.round((done + skipped) / STAGES.length * 100) : 0;
  return { stages, done, skipped, percent };
}

export async function mount() {
  scope = createPageScope();
  const pageScope = scope;
  const q = s => document.querySelector(s);
  const input=q("#analysis-input"), log=q("#analysis-log"), title=q("#analysis-detail-title"), status=q("#analysis-detail-status"), state=q("#analysis-output-state"), msg=q("#analysis-message"), pct=q("#progress-percent"), caption=q("#progress-caption"), run=q("#run-analysis"), pause=q("#pause-analysis");
  const parsed = q("#analysis-parsed");
  const report = q("#analysis-report");
  const resultPanel = q("#analysis-result"), disclosure = q("#analysis-evidence");
  const evidenceLog = q("#analysis-evidence-log");
  const flowDisclosure = q("#analysis-flow-disclosure");
  const chatLog = q("#analysis-chat-log"), chatInput = q("#analysis-chat-input"), chatSend = q("#analysis-chat-send"), chatMsg = q("#analysis-chat-message");
  const chat = createChatView({
    log: chatLog, input: chatInput, sendButton: chatSend, status: chatMsg,
    form: q("#analysis-chat-form"), attachments: imageComposer(chatInput),
  });
  const api = (path, body, options) => chatJson(pageScope, "/api/package-error-analysis" + path, body, options);
  const read = async id => (await api("/tasks/" + encodeURIComponent(id))).task;
  let current, pausing = false, keepAlive;
  const controller = createChatController({
    scope: pageScope,
    async send({message, images, files, label}, id) {
      chat.append({role: "user", text: label});
      chat.setStatus("正在根据这次分析继续回答…");
      watch(id);
      try {
        // The POST stays open during pauses. A successful running snapshot renews its deadline.
        const {task} = await api("/chat", {task_id: id, message, images, ...(files.length && {files})}, {
          timeout: 90000, onWait: reset => { keepAlive = reset; },
        });
        controller.stop("task");
        render(task);
      } catch (error) {
        controller.stop("task");
        try {
          const task = await read(id);
          render(task);
          if (task.chat_running) watch(id);
        } catch {
          if (current.chat_running) watch(id);
        }
        throw error;
      } finally {
        keepAlive = undefined;
      }
    },
    onBusy: updateChat,
    onError: error => chat.setStatus(error.message),
  });
  chat.bind(controller, () => current?.id);

  function updateChat() {
    const ready = ["completed", "failed"].includes(current?.status) && current.codex_session_id && current.log_path;
    chat.disabled(!ready || !!current.chat_running || controller.busy(current.id));
    pause.hidden = !current?.chat_running;
    pause.textContent = current?.pause_requested ? "继续提问" : "暂停提问";
    pause.disabled = pausing;
  }
  let displayedTaskId, displayedTerminal;
  document.querySelectorAll(".analysis-fold .analysis-fold-title").forEach(button => {
    button.onclick = () => {
      const fold = button.parentElement;
      const collapsed = fold.classList.toggle("is-collapsed");
      button.setAttribute("aria-expanded", String(!collapsed));
    };
  });
  let evidence = [];
  const renderResult = result => {
    resultPanel.hidden = !result?.failed_step;
    evidence = Array.isArray(result?.evidence) ? result.evidence : [];
    evidenceLog.textContent = evidence.join("\n");
    if (resultPanel.hidden) return;

    q("#analysis-failure-reason").textContent = result.failure_reason || "未确认";
    q("#analysis-failed-step").textContent = result.failed_step;
    q("#analysis-repair-suggestion").textContent = result.repair_suggestion || "请根据该失败阶段检查对应构建模块。";
    const verification = result.machine_verification;
    const verificationRow = q("#analysis-verification-row");
    verificationRow.hidden = !verification?.summary;
    if (!verificationRow.hidden) q("#analysis-machine-verification").textContent = verification.summary;
    disclosure.hidden = evidence.length === 0;
  };
  let polling = false, busy = false;
  const renderProgress = task => {
    const progress = progressForTask(task);
    document.querySelectorAll(".progress-node").forEach(node => {
      const stage = progress.stages[node.dataset.step];
      for (const cls of ["done", "active", "skipped", "failed"]) node.classList.toggle(cls, stage === cls);
      const label = ({pending:"等待",active:"进行中",done:"已完成",skipped:"已跳过",failed:"失败"})[stage];
      node.setAttribute("aria-label", `${LABELS[node.dataset.step]}：${label}`);
      const statusLabel = node.querySelector(".flow-status");
      if (statusLabel) statusLabel.textContent = label;
    });
    const worker = progress.stages.worker;
    const archiveUsed = worker === "skipped";
    const workerUsed = ["active", "done", "failed"].includes(worker);
    const edgeStates = {
      "parse-archive": progress.stages.parse === "done",
      "archive-analysis": archiveUsed,
      "archive-worker": workerUsed,
      "worker-analysis": worker === "done",
      "analysis-verify": progress.stages.analysis === "done",
      "verify-save": progress.stages.verify === "done" || progress.stages.verify === "skipped",
    };
    document.querySelectorAll(".flow-links [data-edge]").forEach(edge => {
      edge.classList.toggle("taken", Boolean(edgeStates[edge.dataset.edge]));
      edge.classList.toggle("failed", edge.dataset.edge === "worker-failure" && worker === "failed");
    });
    const failure = q("#flow-failure");
    if (failure) {
      const failed = task?.status === "failed";
      failure.classList.toggle("failed", failed);
      failure.querySelector(".flow-status").textContent = failed ? "已记录失败" : "等待";
    }
    pct.textContent = `${progress.percent}%`;
    const active = STAGES.find(name => progress.stages[name] === "active");
    caption.textContent = task?.status === "failed" ? `流程失败 · ${progress.done} 个节点已完成` : task?.status === "completed" ? `分析完成 · ${progress.done} 个节点完成，${progress.skipped} 个跳过` : active ? `正在执行：${LABELS[active]} · ${progress.done} 个节点已完成` : `准备开始 · ${progress.done} 个节点已完成`;
  };
  const render = task => {
    const follow = log.dataset.taskId !== task?.id || log.scrollHeight - log.scrollTop - log.clientHeight < 24;
    renderProgress(task);
    renderResult(task?.result);
    const terminal = ["completed", "failed"].includes(task?.status);
    current = task;
    chat.select(task?.id);
    updateChat();
    if (displayedTaskId !== task?.id || displayedTerminal !== terminal) {
      flowDisclosure.open = !terminal;
      displayedTaskId = task?.id;
      displayedTerminal = terminal;
    }
    if (!task) { title.textContent="新建报错分析任务"; status.textContent="待提交"; state.textContent="等待输入"; log.textContent="提交后将显示日志定位、失败阶段和分析结果。"; chat.render([]); return; }
    title.textContent=`报错分析任务 ${task.id}`; status.textContent=task.status; status.classList.toggle("done", task.status === "completed");
    const storedInput = task.input_text || "";
    let storedParsed = null;
    if (storedInput.trim().startsWith("{")) { try { storedParsed = JSON.parse(storedInput); } catch { storedParsed = null; } }
    const parsedInput = task.result?.parsed_input || (storedParsed && typeof storedParsed === "object" ? storedParsed : null);
    const reportText = storedInput.trim().startsWith("{") ? "" : storedInput;
    input.hidden = terminal;
    report.hidden = !terminal || !reportText;
    report.textContent = reportText;
    if (!terminal && reportText) input.value = reportText;
    run.hidden = terminal;
    parsed.hidden = !parsedInput;
    parsed.replaceChildren(...Object.entries(parsedInput || {}).map(([key, value]) => {
      const row = document.createElement("div");
      const name = document.createElement("dt");
      name.textContent = key;
      const content = document.createElement("dd");
      content.textContent = value ?? "";
      row.append(name, content);
      return row;
    }));
    const events = (task.events || []).map(event => `[${event.time}] ${event.message}`).join("\n");
    const output = [events, task.error].filter(Boolean).join("\n\n");
    if (log.textContent !== output) log.textContent = output;
    log.dataset.taskId = task.id;
    if (follow) log.scrollTop = log.scrollHeight;
    state.textContent=task.status === "completed" ? "分析完成" : task.status === "failed" ? "分析失败" : "分析中…";
    const entries = [...(task.chat || [])];
    const start = entries.at(-1)?.event_start;
    if (task.chat_running && Number.isInteger(start) && start >= 0) {
      const progress = (task.events || []).slice(start).filter(event => event.message?.startsWith("Codex ")).slice(-8);
      if (progress.length) entries.push({role: "assistant", progress: progress.map(event => ({text: event.message}))});
    }
    chat.render(entries);
    chat.setStatus(task.chat_running ? (task.pause_requested ? "提问已暂停计时。" : "正在根据这次分析继续回答…")
      : terminal && (!task.codex_session_id || !task.log_path) ? "本次分析缺少可续聊的会话或日志。" : "");
  };

  const analyzing = task => !["completed", "failed"].includes(task.status);
  function watch(id) {
    polling = analyzing(current);
    run.disabled = polling;
    let snapshot = JSON.stringify(current);
    controller.watch("task", {
      immediate: false, interval: 800,
      read: () => read(id),
      apply(task) {
        if (task.chat_running) keepAlive?.();
        if (pausing) return true;
        const next = JSON.stringify(task);
        if (snapshot !== next) { render(task); snapshot = next; }
        polling = analyzing(task);
        run.disabled = polling;
        return polling || task.chat_running || controller.busy(id);
      },
      fail(error) {
        if (!polling) {
          chat.setStatus("追问状态读取失败：" + error.message);
          return error.retryable !== false;
        }
        polling = run.disabled = false;
        msg.textContent = error.message;
        state.textContent = "读取失败";
        return false;
      },
    });
  }

  run.onclick = async () => {
    if (busy || polling) return;
    const text = input.value.trim();
    if (!text) { msg.textContent = "请先输入打包报错信息"; return; }
    busy = run.disabled = true;
    msg.textContent = "";
    try {
      const {task} = await api("/tasks", {input: text});
      window.__analysisTaskId = task.id;
      render(task);
      if (analyzing(task)) watch(task.id);
    } catch (error) {
      msg.textContent = error.message;
      state.textContent = "分析失败";
    } finally {
      busy = false;
      run.disabled = polling;
    }
  };
  pause.onclick = async () => {
    if (pausing || !current?.chat_running) return;
    pausing = pause.disabled = true;
    const id = current.id;
    try {
      const {task} = await api("/pause", {task_id: id, paused: !current.pause_requested});
      if (current.chat_running) {
        render(task);
        if (task.chat_running) watch(id);
      }
    } catch (error) {
      if (current.chat_running) chat.setStatus(error.message);
    } finally {
      pausing = pause.disabled = false;
    }
  };
  updateChat();
  try {
    const task = window.__analysisTaskId ? await read(window.__analysisTaskId) : null;
    render(task);
    if (task && (analyzing(task) || task.chat_running)) watch(task.id);
  } catch (error) {
    msg.textContent = error.message;
    state.textContent = "读取失败";
  }
}
export function unmount() { scope?.dispose(); scope = undefined; }
