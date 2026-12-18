let cardSequence = 0;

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
