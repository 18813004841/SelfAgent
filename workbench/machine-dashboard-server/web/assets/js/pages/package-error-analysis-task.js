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
  const logDisclosure = q("#analysis-log-disclosure");
  const flowDisclosure = q("#analysis-flow-disclosure");
  const chatLog = q("#analysis-chat-log"), chatInput = q("#analysis-chat-input"), chatSend = q("#analysis-chat-send"), chatMsg = q("#analysis-chat-message");
  const attachments = imageComposer(chatInput);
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
    pause.hidden = !task?.chat_running;
    pause.textContent = task?.pause_requested ? "继续提问" : "暂停提问";
    pause.disabled = false;
    if (displayedTaskId !== task?.id || displayedTerminal !== terminal) {
      flowDisclosure.open = !terminal;
      displayedTaskId = task?.id;
      displayedTerminal = terminal;
    }
    if (!task) { title.textContent="新建报错分析任务"; status.textContent="待提交"; state.textContent="等待输入"; log.textContent="提交后将显示日志定位、失败阶段和分析结果。"; chatSend.disabled = true; chatInput.disabled = true; chatLog.replaceChildren(); return; }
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
    attachments.select(task.id);
    const ready = ["completed", "failed"].includes(task.status) && task.codex_session_id && task.log_path;
    const chatRunning = Boolean(task.chat_running);
    chatSend.disabled = !ready || chatRunning || chatSend.dataset.busy === "1";
    chatInput.disabled = chatSend.disabled;
    chatInput.readOnly = chatRunning;
    if (chatRunning) chatMsg.textContent = "正在根据这次分析继续回答…";
    const progress = (task.events || []).filter(event => (event.message || "").startsWith("Codex ")).slice(-8);
    const entries = [...(task.chat || [])];
    if (chatRunning && progress.length) entries.push({role:"assistant", text: progress.map(event => event.message).join("\n")});
    chatLog.replaceChildren(...entries.map(item => {
      const row = document.createElement("div");
      row.className = `analysis-chat-item ${item.role === "user" ? "user" : "assistant"}`;
      const who = document.createElement("strong");
      who.textContent = item.role === "user" ? "我" : "分析助手";
      const body = document.createElement("p");
      body.textContent = item.text || "";
      row.append(who, body);
      return row;
    }));
  };
  const read = async id => {
    const r=await pageScope.fetch(`/api/package-error-analysis/tasks/${encodeURIComponent(id)}`), d=await r.json();
    if(!r.ok||!d.ok) throw new Error(d.error||"无法读取分析任务");
    const snapshot = JSON.stringify({status:d.task.status, error:d.task.error, events:d.task.events, result:d.task.result, chat:d.task.chat, chat_running:d.task.chat_running, pause_requested:d.task.pause_requested});
    if (snapshot !== read.snapshot) { read.snapshot = snapshot; render(d.task); }
    return d.task;
  };
  const poll = id => {
    if (polling) return;
    polling = true; run.disabled = true;
    let checking = false;
    const timer = pageScope.setInterval(async () => {
      if (checking) return;
      checking = true;
      try {
        const task = await read(id);
        if (["completed", "failed"].includes(task.status)) { window.clearInterval(timer); polling=false; run.disabled=false; }
      } catch (e) { window.clearInterval(timer); polling=false; run.disabled=false; msg.textContent=e.message; state.textContent="读取失败"; }
      finally { checking=false; }
    }, 800);
  };
  run.onclick=async()=>{
    if (busy || polling) return;
    const text=input.value.trim(); if(!text){msg.textContent="请先输入打包报错信息";return;}
    busy=true; run.disabled=true; msg.textContent="";
    try {
      const r=await pageScope.fetch("/api/package-error-analysis/tasks",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({input:text})}), d=await r.json();
      if(!r.ok||!d.ok) throw new Error(d.error||"任务创建失败");
      window.__analysisTaskId=d.task.id; render(d.task);
      if (!["completed", "failed"].includes(d.task.status)) poll(d.task.id);
    } catch(e){msg.textContent=e.message;state.textContent="分析失败";}
    finally { busy=false; if (!polling) run.disabled=false; }
  };
  chatSend.onclick = async () => {
    if (chatSend.disabled) return;
    const draft = attachments.read();
    if (!draft) return;
    const {message: text, images, label} = draft;
    if (!text || !window.__analysisTaskId) { chatMsg.textContent = text ? "请先完成一次分析" : "请输入问题"; return; }
    const row = document.createElement("div");
    row.className = "analysis-chat-item user";
    const who = document.createElement("strong");
    who.textContent = "我";
    const body = document.createElement("p");
    body.textContent = label;
    row.append(who, body);
    chatLog.append(row);
    chatLog.scrollTop = chatLog.scrollHeight;
    chatInput.value = "";
    chatInput.disabled = true;
    chatInput.readOnly = true;
    chatSend.dataset.busy = "1"; chatSend.disabled = true; chatMsg.textContent = "正在根据这次分析继续回答…";
    const timer = pageScope.setInterval(() => { read(window.__analysisTaskId).catch(() => {}); }, 800);
    try {
      const r = await pageScope.fetch("/api/package-error-analysis/chat", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({task_id: window.__analysisTaskId, message: text, images})});
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || "继续分析失败");
      delete chatSend.dataset.busy;
      attachments.clear();
      chatMsg.textContent = ""; render(d.task);
    } catch (e) {
      chatInput.disabled = chatInput.readOnly = false;
      chatInput.value = text;
      chatMsg.textContent = e.message;
    }
    finally {
      window.clearInterval(timer);
      delete chatSend.dataset.busy;
      chatSend.disabled = !(window.__analysisTaskId && chatInput && !chatInput.disabled);
    }
  };
  pause.onclick = async () => {
    if (!window.__analysisTaskId) return;
    pause.disabled = true;
    try {
      const paused = pause.textContent === "暂停提问";
      const r = await pageScope.fetch("/api/package-error-analysis/pause", {method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify({task_id: window.__analysisTaskId, paused})});
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || "更新暂停状态失败");
      render(d.task);
    } catch (e) { msg.textContent = e.message; pause.disabled = false; }
  };
  const watchChat = id => {
    const timer = pageScope.setInterval(async () => {
      try {
        const current = await read(id);
        if (!current.chat_running) window.clearInterval(timer);
      } catch (e) { window.clearInterval(timer); chatMsg.textContent = e.message; }
    }, 800);
  };
  try { if (!window.__analysisTaskId) render(null); else { const task=await read(window.__analysisTaskId); if (!["completed", "failed"].includes(task.status)) poll(task.id); else if (task.chat_running) watchChat(task.id); } }
  catch(e){msg.textContent=e.message;state.textContent="读取失败";}
}
export function unmount() { if (scope) scope.dispose(); scope = undefined; }
