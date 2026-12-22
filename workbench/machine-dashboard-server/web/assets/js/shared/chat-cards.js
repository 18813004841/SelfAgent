// Text replies are data only. Only the MCP adapter can provide a native approval.
const cardTypes = new Set(["text","version","path","url","number","date","time","datetime-local",
  "textarea","json","list","boolean","select","radio","multi","file"]);
let cardSequence = 0;

export function parseChatCard(text) {
  if (typeof text !== "string" || text.length > 24000) return;
  const match = /^\s*(~~~|```)chat-card\s+([\s\S]+?)\s*\1\s*$/.exec(text);
  if (!match) return;
  try {
    const card = JSON.parse(match[2]);
    if (typeof card.title !== "string" || !card.title.trim() || card.title.length > 120 ||
        (card.description != null && typeof card.description !== "string")) return;
    if (card.type === "confirm") {
      if (!card.description?.trim() || card.fields?.length) return;
      return {title:card.title, description:card.description, confirm:true, fields:[]};
    }
    if (card.type !== "form" || !Array.isArray(card.fields) || !card.fields.length || card.fields.length > 20) return;
    const ids = new Set();
    let files = 0;
    for (const f of card.fields) {
      if (typeof f.id !== "string" || !f.id.trim() || ids.has(f.id) || typeof f.label !== "string" ||
          !f.label.trim() || !cardTypes.has(f.type) || (f.showIf && !ids.has(f.showIf.id))) return;
      if (f.required != null && typeof f.required !== "boolean") return;
      if (f.type === "file" && ++files > 1) return;
      if (["radio","multi","select"].includes(f.type) &&
          (!Array.isArray(f.options) || !f.options.length || f.options.length > 100 ||
           f.options.some(o => typeof o !== "string" || !o.trim()))) return;
      ids.add(f.id);
    }
    return {title:card.title, description:card.description, fields:card.fields};
  } catch { return; }
}

function cardElement(tag, cls, text) {
  const node = document.createElement(tag);
  if (cls) node.className = cls;
  if (text != null) node.textContent = text;
  return node;
}

function cardIcon(kind) {
  const paths = {
    shield:"M12 2L4 5v6c0 5 3 9 8 11 5-2 8-6 8-11V5Z M8.5 12l2.3 2.3 4.7-5",
    check:"M5 12l4.5 4.5L19 7",
    arrow:"M4 12h15m-6-6 6 6-6 6",
  };
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns,"svg");
  svg.setAttribute("viewBox","0 0 24 24");
  svg.setAttribute("aria-hidden","true");
  const path = document.createElementNS(ns,"path");
  path.setAttribute("d",paths[kind]);
  svg.append(path);
  return svg;
}

export function createChatField(field, attachments) {
  const {type, label, options, required = true} = field;
  const row = cardElement("div","cc-field");
  const id = "chat-field-" + ++cardSequence;
  row.dataset.type = type;
  const title = label.trim().replace(/[:：]+$/, "").trimEnd();
  const grouped = type === "multi" || type === "radio";
  const caption = cardElement(grouped ? "span" : "label","cc-caption",title);
  caption.append(required ? "：" : cardElement("span","cc-optional","（选填）："));
  caption.id = id + "-title";
  const error = cardElement("div","cc-error");
  error.id = id + "-error";
  error.setAttribute("role","alert");
  row.append(caption);
  let read, focus, composer;
  if (["multi","radio","boolean"].includes(type)) {
    const group = cardElement("div","cc-choices");
    if (grouped) {
      group.setAttribute("role",type === "radio" ? "radiogroup" : "group");
      group.setAttribute("aria-labelledby",caption.id);
    }
    const controls = (type === "boolean" ? ["启用"] : options).map(value => {
      const item = cardElement("label");
      const input = cardElement("input");
      input.type = type === "radio" ? "radio" : "checkbox";
      if (type === "boolean") input.setAttribute("role","switch");
      input.name = id;
      input.value = value;
      input.checked = type === "boolean" ? field.default === true :
        type === "multi" ? Array.isArray(field.default) && field.default.includes(value) : field.default === value;
      input.setAttribute("aria-describedby",error.id);
      if (type === "boolean") {
        const state = cardElement("span");
        state.setAttribute("aria-hidden","true");
        const update = () => { state.textContent = input.checked ? "已开启" : "已关闭"; };
        input.addEventListener("change",update);
        update();
        item.append(input,state);
      } else item.append(input,cardElement("span","",value));
      group.append(item);
      return input;
    });
    focus = controls[0];
    if (!grouped) {
      focus.id = id;
      caption.htmlFor = id;
    }
    read = () => {
      if (type === "boolean") return focus.checked;
      const selected = controls.filter(c => c.checked).map(c => c.value);
      return type === "radio" ? selected[0] || "" : selected;
    };
    row.append(group);
  } else if (type === "file") {
    const anchor = cardElement("input");
    anchor.hidden = true;
    const upload = cardElement("div","cc-upload");
    upload.append(anchor);
    row.append(upload);
    composer = attachments.forCard(anchor);
    focus = row.querySelector("button");
    focus.id = id;
    caption.htmlFor = id;
    focus.setAttribute("aria-describedby",error.id);
    focus.setAttribute("aria-labelledby",caption.id);
    read = () => {
      const draft = composer.read();
      if (!draft) throw Error("请等待读取完成或移除无效附件");
      return [...draft.files.map(f => f.name), ...draft.images.map((_,i) => "图片 " + (i+1))];
    };
  } else {
    const multiline = ["textarea","json","list"].includes(type);
    const input = cardElement(type === "select" ? "select" : multiline ? "textarea" : "input","cc-control");
    focus = input;
    input.id = id;
    caption.htmlFor = id;
    input.setAttribute("aria-describedby",error.id);
    input.required = required;
    if (type === "select") {
      if (!options.includes("") && field.prompt !== false) input.add(new Option("请选择",""));
      for (const option of options) input.add(new Option(option,option));
    } else {
      if (!multiline) input.type = ["version","path"].includes(type) ? "text" : type;
      input.autocomplete = "off";
      input.placeholder = field.placeholder || ({version:"例如 1.2.0",url:"https://example.com/app.apk",list:"每行一项",path:"输入路径",json:"请输入 JSON"}[type] || (title.length <= 16 ? "请输入" + title : "请输入内容"));
      if (type === "number") {
        input.step = field.step ?? "any";
        for (const key of ["min","max"]) if (Number.isFinite(field[key])) input[key] = field[key];
      }
    }
    if (field.default != null && type !== "password") {
      input.value = type === "json" && typeof field.default === "object" ? JSON.stringify(field.default,null,2) :
        type === "list" && Array.isArray(field.default) ? field.default.join("\n") : String(field.default);
    }
    read = () => {
      const value = input.value.trim();
      if (input.validity.badInput) throw Error("请输入有效值");
      if (!value) return "";
      if (type === "url") {
        let url;
        try { url = new URL(value); } catch {}
        if (!url || !["http:","https:"].includes(url.protocol) || url.username || url.password || /\s/.test(value))
          throw Error("请输入不含账号密码的 HTTP 或 HTTPS 地址");
      }
      if (!input.validity.valid) throw Error(input.validationMessage);
      if (type === "version" && (!/\d/.test(value) || /\s/.test(value))) throw Error("请检查版本号，例如 1.2.0");
      if (type === "json") {
        try { return JSON.parse(value); } catch { throw Error("请检查 JSON 格式"); }
      }
      if (type === "list") return value.split(/\r?\n/).map(v => v.trim()).filter(Boolean);
      return type === "number" ? input.valueAsNumber : value;
    };
    row.append(input);
  }
  row.append(error);
  function warn(message) {
    error.textContent = message;
    focus.setAttribute("aria-invalid",String(!!message));
  }
  return {field,row,read,focus,warn,composer};
}

export function createChatCardFrame(title, state, decision = false) {
  const panel = cardElement("section","chat-request");
  if (decision) panel.classList.add("cc-decision");
  const header = cardElement("div","cc-header");
  if (decision) {
    const icon = cardElement("span","cc-icon");
    icon.append(cardIcon("shield"));
    header.append(icon);
  }
  const status = cardElement("span","cc-status",state);
  status.setAttribute("role","status");
  header.append(cardElement("h3","",title),status);
  const body = cardElement("div","cc-body");
  panel.append(header,body);
  return {panel,header,body,status};
}

export function createChatCard(spec, respond, attachments) {
  const approval = spec.approval;
  const decision = approval || spec.confirm;
  const {panel,body,status} = createChatCardFrame(spec.title,
    approval ? "待授权" : decision || spec.ready ? "待确认" : "待填写", decision);
  if (spec.description) body.append(cardElement("div","cc-description",spec.description));
  if (spec.detail) body.append(cardElement("pre","cc-detail",spec.detail));
  const fields = spec.fields.map(f => createChatField(f,attachments));
  body.append(...fields.map(f => f.row));
  function update() {
    const values = new Map();
    for (const control of fields) {
      const {field,row,read} = control;
      const condition = field.showIf;
      row.hidden = !!condition && (!values.has(condition.id) || values.get(condition.id) !== condition.value);
      if (!row.hidden && field.type !== "file") {
        try { values.set(field.id,read()); } catch {}
      }
    }
  }
  for (const control of fields) {
    control.row.oninput = () => { control.warn(""); update(); };
  }
  update();
  const failure = cardElement("div","cc-error");
  failure.setAttribute("role","alert");
  const actions = cardElement("div","cc-actions");
  const note = approval ? "仅本次请求" : spec.native ? "回复当前工具请求" : "发送到当前对话";
  actions.append(cardElement("span","cc-note",note));
  const pending = status.textContent;
  let busy = false;
  async function submit(accept) {
    if (busy || body.hidden) return;
    const answers = Object.create(null);
    let upload, invalid;
    failure.textContent = "";
    if (accept) for (const control of fields) {
      if (control.row.hidden) continue;
      const {field,read,warn,composer} = control;
      try {
        const value = read();
        if (field.required !== false && (value === "" || (Array.isArray(value) && !value.length))) throw Error("请填写或选择此项");
        answers[field.id] = value;
        if (composer) upload = composer.read();
        warn("");
      } catch (error) {
        warn(error.message);
        invalid ||= control.focus;
      }
    }
    if (invalid) return invalid.focus();
    busy = true;
    const controls = body.querySelectorAll("button,input,select,textarea");
    controls.forEach(c => c.disabled = true);
    status.textContent = "提交中…";
    try {
      if (await respond({accept,answers,upload}) === false) throw Error("未能发送，请检查会话状态后重试");
      body.hidden = true;
      body.replaceChildren();
      status.textContent = !accept ? "已拒绝" : approval ? "已授权" : decision ? "已确认" : "已提交";
      panel.classList.add("cc-done");
    } catch (error) {
      busy = false;
      status.textContent = pending;
      failure.textContent = error.message || "提交失败，请重试";
      controls.forEach(c => c.disabled = false);
    }
  }
  function action(label,accept) {
    const button = cardElement("button",accept ? "cc-primary" : "",label);
    button.type = "button";
    if (accept && decision) button.prepend(cardIcon("check"));
    if (accept && !decision && !spec.ready) button.append(cardIcon("arrow"));
    button.onclick = () => submit(accept);
    actions.append(button);
  }
  if (decision) action("拒绝",false);
  else if (!spec.ready) {
    const later = cardElement("button","","稍后填写");
    const resume = cardElement("button","cc-resume","继续填写");
    later.type = resume.type = "button";
    resume.hidden = true;
    later.onclick = () => {
      body.hidden = true;
      resume.hidden = false;
      resume.focus();
    };
    resume.onclick = () => {
      resume.hidden = true;
      body.hidden = false;
      fields.find(item => !item.row.hidden)?.focus.focus();
    };
    actions.append(later);
    panel.append(resume);
  }
  action(spec.ready || (approval ? "授权" : decision ? "确认" : "确认提交"),true);
  body.append(failure,actions);
  return panel;
}

export function nativeChatCard(request, send) {
  const {method,params = {}} = request;
  const command = method === "item/commandExecution/requestApproval";
  if (command || method === "item/fileChange/requestApproval") {
    const {command:line,cwd,reason,threadId,turnId,itemId,...scope} = params;
    const detail = [line, cwd && "工作目录 " + cwd, Object.keys(scope).length && JSON.stringify(scope,null,2)]
      .filter(Boolean).join("\n");
    return createChatCard({native:true, approval:true, fields:[],
      title:command ? "执行命令" : "修改文件", description:reason,
      detail:detail || JSON.stringify(params,null,2)}, ({accept}) => send({decision:accept ? "accept" : "decline"}));
  }
  const questions = params.questions;
  if (method !== "item/tool/requestUserInput" || !Array.isArray(questions) || !questions.length)
    return cardElement("div","chat-request","暂不支持该请求，请暂停并在 Codex 中处理。");
  const ready = questions.length === 1 && questions[0].options?.length === 1 &&
    questions[0].options[0].label === "已准备好，继续分析";
  const fields = ready ? [] : questions.map(q => {
    const options = q.options?.map(o => o.label);
    const label = q.question || q.header || q.id;
    const inferred = /版本号/.test(label) ? "version" : /下载地址|网址|URL/i.test(label) ? "url" : "text";
    const type = q.isSecret ? "password" : q.isOther ? "text" :
      options?.length ? (q.type === "multi" ? "multi" : options.length <= 4 ? "radio" : "select") :
      cardTypes.has(q.type) && !["file","select","radio","multi"].includes(q.type) ? q.type : inferred;
    return {id:q.id,label,type,options,placeholder:q.isOther ? options?.join(" / ") : ""};
  });
  return createChatCard({native:true,title:ready ? "等待你完成操作" : "补充信息",fields,
    ready:ready && questions[0].options[0].label,description:ready && questions[0].question || ""},
    ({answers}) => send({answers:Object.fromEntries(questions.map(q => {
      const value = ready ? q.options[0].label : answers[q.id];
      return [q.id,{answers:(Array.isArray(value) ? value : [value]).map(v => typeof v === "object" ? JSON.stringify(v) : String(v))}];
    }))}));
}
