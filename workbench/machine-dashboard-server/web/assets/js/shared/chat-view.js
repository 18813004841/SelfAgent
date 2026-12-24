import {parseChatCard, createChatCard} from "./chat-cards.js";

// The host supplies the surrounding layout and any optional image picker.
export function createChatView({log, history = log, form, input, sendButton, status, attachments, inline = false}) {
  const button = sendButton || form?.querySelector("button[type=submit]");
  const drafts = new Map();
  const cards = new Map();
  let submitCard, currentKey;
  function request(spec, identity) {
    const key = currentKey();
    if (cards.get(key)?.identity === identity) return cards.get(key).node;
    const node = createChatCard(spec, async ({accept, answers, upload}) => {
      if (!log.contains(node) || currentKey() !== key || input.disabled || button?.disabled) return false;
      const label = spec.confirm ? (accept ? "上一项操作 · 已确认" : "上一项操作 · 已拒绝") : "表单 · 已提交 " + JSON.stringify(answers);
      const accepted = await submitCard({message:label, label, images:upload?.images || [], files:upload?.files || [], card:true}, key);
      if (accepted && cards.get(key)?.node === node) cards.delete(key);
      return accepted;
    }, attachments);
    cards.set(key,{identity,node});
    return node;
  }
  let owner, rendered;
  let previous = [];
  const following = () => history.scrollHeight - history.scrollTop - history.clientHeight < 32;

  function openImage(src, alt) {
    if (!src?.startsWith("data:image/")) return;
    const dialog = document.createElement("dialog");
    dialog.className = "chat-image-lightbox";
    const image = document.createElement("img");
    image.src = src;
    image.alt = alt || "对话图片";
    const close = document.createElement("button");
    close.type = "button";
    close.className = "chat-image-lightbox-close";
    close.setAttribute("aria-label", "关闭图片预览");
    close.textContent = "×";
    close.onclick = () => dialog.close();
    dialog.onclick = event => { if (event.target === dialog) dialog.close(); };
    dialog.onclose = () => dialog.remove();
    dialog.append(image, close);
    document.body.append(dialog);
    if (dialog.showModal) dialog.showModal();
    else dialog.hidden = false;
  }

  function images(values) {
    if (!Array.isArray(values)) return null;
    const valid = values.filter(value => typeof value === "string" && value.startsWith("data:image/"));
    if (!valid.length) return null;
    const gallery = document.createElement("div");
    gallery.className = "chat-message-images";
    valid.forEach((src, index) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "chat-message-image";
      button.title = "点击放大图片";
      const image = document.createElement("img");
      image.src = src;
      image.alt = `对话图片 ${index + 1}`;
      button.append(image);
      button.onclick = () => openImage(src, image.alt);
      gallery.append(button);
    });
    return gallery;
  }

  function bubble({role, text, summary, className, images: imageValues}) {
    const user = role === "user";
    const node = document.createElement(inline ? "span" : "div");
    node.className = className || (inline ? (user ? "chat-user" : "") : "chat-bubble " + (user ? "user" : "assistant"));
    if (summary) {
      const details = document.createElement("details");
      const heading = document.createElement("summary");
      heading.textContent = summary;
      details.append(heading, document.createTextNode(text || ""));
      node.append(details);
    } else {
      if (text) node.textContent = text;
      const gallery = images(imageValues);
      if (gallery) node.append(gallery);
    }
    return node;
  }

  function trace(events, expanded) {
    const box = bubble({role: "assistant"});
    box.className += " chat-progress";
    const details = document.createElement("details");
    details.open = expanded;
    const heading = document.createElement("summary");
    heading.textContent = `处理过程（${events.length} 条）`;
    details.append(heading, ...events.map(event => {
      const line = document.createElement("div");
      line.className = "assistant-trace";
      line.textContent = [event.type, event.status, event.text].filter(Boolean).join(" · ");
      return line;
    }));
    box.append(details);
    return {box, details};
  }

  function append(message) {
    const follow = message.role === "user" || following();
    const node = bubble(message);
    log.append(node);
    rendered = undefined;
    if (follow) history.scrollTop = history.scrollHeight;
    return node;
  }

  function render(messages, force = false) {
    const snapshot = JSON.stringify(messages);
    if (!force && snapshot === rendered) return;
    const follow = force || rendered === undefined || following();
    const turn = messages.findLastIndex(message => message.role === "user");
    // Retain earlier bubbles (including expanded details) as new events arrive.
    previous = messages.map((message, index) => {
      const active = index === messages.length - 1;
      const spec = submitCard && message.role === "assistant" && !inline &&
        parseChatCard(message.cardText ?? message.text);
      const signature = JSON.stringify(message) + (spec && active ? JSON.stringify([index,messages[index-1]?.text]) : "");
      const prior = previous[index];
      const current = index >= turn;
      if (prior?.current && !current && prior.details) prior.details.open = false;
      if (!force && prior?.signature === signature) {
        prior.current = current;
        return prior;
      }
      const nodes = [];
      if (message.role === "user") nodes.push(bubble(message));
      const process = message.progress?.length ? trace(message.progress, prior?.details?.open ?? false) : null;
      if (process) nodes.push(process.box);
      if (spec && (!spec.fields.some(f => f.type === "file") || attachments?.forCard)) {
        nodes.push(active ? request(spec, signature) : bubble({text:spec.title + " · 已结束"}));
      } else if (message.role !== "user" && (message.text || !message.progress?.length)) nodes.push(bubble(message));
      return {signature, nodes, current, details: process?.details};
    });
    log.replaceChildren(...previous.flatMap(entry => entry.nodes));
    rendered = snapshot;
    if (follow) history.scrollTop = history.scrollHeight;
  }

  function select(key) {
    if (owner === key) return;
    if (owner != null) drafts.set(owner, input.value);
    owner = key;
    input.value = drafts.get(key) || "";
    attachments?.select(key);
    previous = [];
    rendered = undefined;
  }

  function forget(key) {
    cards.delete(key);
    drafts.delete(key);
    attachments?.forget(key);
  }

  function bind(controller, getKey = () => owner ?? "default") {
    currentKey = getKey;
    submitCard = (draft,key) => controller.submit(draft,key);
    const submit = async event => {
      event.preventDefault();
      if (input.disabled || button?.disabled) return;
      const original = input.value;
      const message = original.trim();
      const draft = attachments ? attachments.read() : {message, images: [], label: message};
      const key = getKey();
      if (!draft?.message || key == null || !await controller.submit(draft, key)) return;
      if (key === getKey()) {
        if (input.value === original) input.value = "";
        attachments?.clear();
      } else forget(key);
    };
    if (form) form.onsubmit = submit;
    else button.onclick = submit;
  }

  function disabled(value) {
    input.disabled = value;
    if (button) button.disabled = value;
    attachments?.disabled(value);
  }

  return {bind, select, forget, append, render, disabled, setStatus(text) { status.textContent = text; }};
}
