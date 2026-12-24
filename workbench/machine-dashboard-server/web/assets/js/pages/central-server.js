import {createPageScope} from "../shared/page-scope.js";
import {localApi} from "../shared/local-agent.js";
import {chatJson, chatStream} from "../shared/chat-http.js";
import {mountChatSessions} from "../shared/chat-sessions.js";

let scope;
const endpoint = "/api/central-ai/sessions";
const escapeHtml = text => String(text).replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;", "'":"&#39;"}[c]));

// Older clients store a small HTML wrapper. Decode only its known structure, never insert it into the DOM.
function decode(value) {
  return value.replace(/&(amp|lt|gt|quot|#39);/g, entity =>
    ({"&amp;":"&", "&lt;":"<", "&gt;":">", "&quot;":'"', "&#39;":"'"}[entity]));
}

function fromWire({role, html, text, progress}) {
  if (typeof html !== "string") return {role, text, progress};
  const events = [];
  const body = html.replace(/<small class="assistant-trace"><b>([^<]*)<\/b> ?([^<]*)<\/small>/g,
    (_, type, detail) => { events.push({type: decode(type), text: decode(detail)}); return ""; });
  return {role, text: decode(body.replace(/<div class="assistant-final-response">([^<]*)<\/div>/g, "$1")), progress: events};
}

function toWire({role, text, progress}) {
  const trace = (progress || []).map(event =>
    '<small class="assistant-trace"><b>' + escapeHtml(event.type) + '</b> ' + escapeHtml(event.text) + '</small>').join("");
  const body = escapeHtml(text || "");
  return {role, html: role === "user" ? body : trace + '<div class="assistant-final-response">' + body + '</div>'};
}

function sessionFromWire(item) {
  return {
    ...item, messages: (item.messages || []).map(fromWire),
    codex_session_id: item.codex_session_id || item.codexSessionId || "",
    time: item.time || (item.updated_at || "").slice(5, 16),
  };
}

function machineChat(page, workers, refresh) {
  const request = (suffix = "", body) => chatJson(page, endpoint + suffix, body);
  const update = (id, body) => request("/" + encodeURIComponent(id), body);
  const persist = session => update(session.id, {
    codex_session_id: session.codex_session_id, messages: session.messages.map(toWire),
  });
  async function list() {
    const result = await request();
    const sessions = (result.sessions || []).map(sessionFromWire);
    const stored = localStorage.getItem("central-ai-sessions");
    if (stored) {
      const legacy = JSON.parse(stored);
      for (const item of legacy) {
        if (!item?.id || sessions.some(session => session.id === item.id)) continue;
        const {session} = await request("", {id: item.id, title: item.title || "导入的会话"});
        const imported = sessionFromWire({...session, ...item});
        await persist(imported);
        sessions.push(imported);
      }
      localStorage.removeItem("central-ai-sessions");
    }
    return sessions;
  }
  return {
    list, refreshInterval: 5000,
    async create() {
      const {session} = await request("", {id: "session-" + Date.now(), title: "新的机器管理会话"});
      return sessionFromWire(session);
    },
    rename: async ({id}, title) => (await update(id, {title})).session.title,
    async remove(id) {
      const {deleted} = await request("/delete", {id});
      if (!deleted) throw Error("会话已被删除，请刷新列表。");
    },
    async send(session, {message, images, files, label}, notify) {
      const answer = {role: "assistant", text: "分析中…", progress: []};
      session.messages.push({role: "user", text: label}, answer);
      notify();
      let completed = false;
      try {
        await persist(session);
        await chatStream(page, "/api/central-ai/chat-stream", {
          message, images, ...(files.length && {files}), session_id: session.codex_session_id || undefined,
          context: {workers: workers().map(({machine_id, hostname, status, last_seen_at, meta}) => ({
            machine_id, hostname, status, last_seen_at, meta: {local_ips: meta?.local_ips || []},
          }))},
        }, async data => {
          if (data.type === "error") throw Error(data.error || "Codex 执行失败");
          if (data.type === "event") {
            const event = data.event || {};
            // Raw CLI diagnostics repeat on every resume and carry no turn progress.
            if (event.type === "output") return true;
            if (event.type === "thread.started" && event.thread_id) session.codex_session_id = event.thread_id;
            else {
              const item = event.item || event;
              const detail = item.text || item.name || item.tool_name || item.message || JSON.stringify(item);
              answer.progress.push({type: event.type || "codex.event", text: String(detail).slice(0, 1200)});
            }
          } else if (data.type === "complete") {
            if (!data.session_id) throw Error("服务未返回 Codex 会话 ID");
            session.codex_session_id = data.session_id;
            answer.text = data.reply || "";
            completed = true;
          } else return;
          notify();
          await persist(session);
          return !completed;
        });
        void refresh();
      } catch (error) {
        if (page.signal.aborted) return false;
        answer.text = completed ? answer.text + "\n会话保存失败：" + error.message : "请求失败：" + error.message;
        notify();
        try { await persist(session); }
        catch (saveError) { throw Error(answer.text + "\n保存失败：" + saveError.message); }
        return completed;
      }
    },
  };
}

export async function mount(root = document) {
  const page = scope = createPageScope();
  const api = (...args) => page.fetch(...args);
  let latestWorkers = [];
  const $ = id => document.getElementById(id);
  localStorage.removeItem("central-client-server");
  async function getCentralAddress() {
    const response = await api("/api/central-server/status", {cache:"no-store"});
    const server = await response.json();
    if (!response.ok || !server.ok) throw new Error(server.error || "无法获取中央服务器连接信息");
    return server.public_url || `http://${location.hostname}:${server.port}`;
  }
  function renderWorkers(workers=[]){ latestWorkers=workers; $("central-worker-count").textContent=`(${workers.filter(w=>w.status==="online").length})`; $("central-workers").innerHTML=workers.length?workers.map(w=>`<div class="worker-item"><span>▣</span><div class="machine"><b>${escapeHtml(w.hostname||w.machine_id)}</b><small>${escapeHtml((w.meta?.local_ips||[])[0]||"未上报 IP")}</small></div><span class="online">● ${w.status==="online"?"在线":"离线"}</span></div>`).join(""): `<div class="worker-item"><small>暂无已连接客户端</small></div>`; }
  async function refresh(){ try{
    const response=await api("/api/central-server/status",{cache:"no-store"}),server=await response.json();
    if(!response.ok || server.ok === false) throw Error(server.error||`状态查询失败（HTTP ${response.status}）`);
    $("central-server-status").textContent=server.running === true?"运行中":"已停止"; $("central-server-port").textContent=server.port||18765;
    // Local Agent only manages this browser's local client. Its absence must
    // not prevent the server-side worker list from being loaded.
    try {
      const client=await localApi("/api/central-client/status");
      $("central-client-status").textContent=client.running?"运行中":"已停止"; $("central-client-address").textContent=client.central_server_url||server.public_url||`http://${location.hostname}:${server.port}`;
      $("central-client-files").textContent=client.client_entry_exists?"已找到本机客户端文件":"本机未找到客户端文件"; $("central-client-dir").textContent=client.client_dir||"";
    } catch (localError) {
      $("central-client-status").textContent="本地接入服务未启动"; $("central-client-address").textContent=server.public_url||`http://${location.hostname}:${server.port}`;
      $("central-client-files").textContent="请运行 local_agent（不影响中央服务器查询）";
    }
    const connectionResponse=await api("/api/central-server/connections",{cache:"no-store"}); const snapshot=await connectionResponse.json();
    if(!connectionResponse.ok) throw Error(snapshot.error||`连接查询失败（HTTP ${connectionResponse.status}）`); renderWorkers(snapshot.workers||snapshot.result?.workers||[]);
  }catch(e){$("central-server-status").textContent="状态获取失败"; $("central-server-msg").textContent=e.message;} }
  $("central-server-start").onclick=async()=>{ $("central-server-msg").textContent="正在启动..."; try{const d=await api("/api/central-server/start",{method:"POST"}).then(r=>r.json()); if(!d.ok)throw Error(d.error); $("central-server-msg").textContent="中央服务器启动请求已发送";}catch(e){$("central-server-msg").textContent=`启动失败：${e.message}`;} await refresh();};
  $("central-server-stop").onclick=async()=>{ $("central-server-msg").textContent="正在关闭..."; await api("/api/central-server/stop",{method:"POST"}); await refresh(); };
  $("central-client-start").onclick=async()=>{ const button=$("central-client-start"); button.disabled=true; $("central-client-msg").textContent="正在启动..."; try{const address=await getCentralAddress(); await localApi("/api/central-client/start",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({central_server_url:address})}); $("central-client-msg").textContent="本机客户端启动请求已发送";}catch(e){$("central-client-msg").textContent=e.message;} finally{button.disabled=false;} await refresh();};
  $("central-client-stop").onclick=async()=>{try{await localApi("/api/central-client/stop",{method:"POST"});$("central-client-msg").textContent="本机客户端已关闭";}catch(e){$("central-client-msg").textContent=e.message;}await refresh();};
  $("central-client-open").onclick=async()=>{const button=$("central-client-open"); button.disabled=true; try{await localApi("/api/central-client/open",{method:"POST"}); $("central-client-update").textContent="已请求打开客户端目录";}catch(e){$("central-client-update").textContent=e.message === "not found" ? "本机 Local Agent 版本过旧，请在设置页下载更新并重启本机服务" : e.message;}finally{button.disabled=false;}};
  $("central-client-download").onclick=async()=>{const button=$("central-client-download"); button.disabled=true; $("central-client-update").textContent="正在下载客户端…"; try{const response=await api("/api/central-client/download",{cache:"no-store"}); if(!response.ok){let message=`下载失败（HTTP ${response.status}）`; try{const data=await response.json(); message=data.error||message;}catch{} throw new Error(message);} const blob=await response.blob(); const url=URL.createObjectURL(blob); const link=document.createElement("a"); link.href=url; link.download="central-client.zip"; document.body.appendChild(link); link.click(); link.remove(); setTimeout(()=>URL.revokeObjectURL(url),60000); $("central-client-update").textContent="客户端下载已开始";}catch(e){$("central-client-update").textContent=e.message;}finally{button.disabled=false;}};
  await Promise.all([
    mountChatSessions(root, page, {
      prefix: "central-ai", listId: "sessions", removeId: "close", emptyTitle: "暂无活动会话", textOnly: true,
      emptyStatus: "请新建会话开始咨询。", greeting: "你好，我可以帮助你查询已连接机器的状态、资源和日志。",
    }, machineChat(page, () => latestWorkers, refresh)),
    refresh(),
  ]);
  if (scope === page) scope.setInterval(refresh, 3000);
}
export function unmount(){scope?.dispose();}
