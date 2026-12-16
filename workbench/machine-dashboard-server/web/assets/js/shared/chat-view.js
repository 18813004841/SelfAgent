// The host supplies the surrounding layout and any optional image picker.
export function createChatView({log, history = log, form, input, sendButton, status, attachments, inline = false}) {
  const button = sendButton || form?.querySelector("button[type=submit]");
  const drafts = new Map();
  let owner, rendered;
  let previous = [];
  const following = () => history.scrollHeight - history.scrollTop - history.clientHeight < 32;

  function bubble({role, text, summary, className}) {
    const user = role === "user";
    const node = document.createElement(inline ? "span" : "div");
    node.className = className || (inline ? (user ? "chat-user" : "") : "chat-bubble " + (user ? "user" : "assistant"));
    if (summary) {
      const details = document.createElement("details");
      const heading = document.createElement("summary");
      heading.textContent = summary;
      details.append(heading, document.createTextNode(text || ""));
      node.append(details);
    } else node.textContent = text || "";
    return node;
  }

  function trace(events) {
    const box = bubble({role: "assistant"});
    box.className += " chat-progress";
    const heading = document.createElement("strong");
    heading.textContent = "处理过程";
    box.replaceChildren(heading, ...events.map(event => {
      const line = document.createElement("div");
      line.className = "assistant-trace";
      line.textContent = [event.type, event.status, event.text].filter(Boolean).join(" · ");
      return line;
    }));
    return box;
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
    // Retain earlier bubbles (including expanded details) as new events arrive.
    previous = messages.map((message, index) => {
      const signature = JSON.stringify(message);
      if (!force && previous[index]?.signature === signature) return previous[index];
      const nodes = [];
      if (message.role === "user") nodes.push(bubble(message));
      if (message.progress?.length) nodes.push(trace(message.progress));
      if (message.role !== "user" && (message.text || !message.progress?.length)) nodes.push(bubble(message));
      return {signature, nodes};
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
    drafts.delete(key);
    attachments?.forget(key);
  }

  function bind(controller, getKey = () => owner ?? "default") {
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
