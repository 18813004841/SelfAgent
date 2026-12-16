import {createChatView} from "./chat-view.js";
import {imageComposer} from "./codex-images.js";

// Only static control IDs are interpolated. Session data is always assigned as text.
export function createSessionView(root, scope, {prefix, listId = "list", removeId = "delete", textOnly}, handlers) {
  const get = id => root.querySelector("#" + prefix + "-" + id);
  const list = get(listId);
  const controls = document.createElement("div");
  controls.innerHTML = `
      <div id="${prefix}-actions" class="chat-session-actions" hidden>
          <button type="button" id="${prefix}-rename" title="重命名" aria-label="重命名当前会话" disabled>✎</button>
          <button type="button" id="${prefix}-${removeId}" title="删除会话" aria-label="删除当前会话" aria-controls="${prefix}-delete-confirm" aria-expanded="false" aria-haspopup="dialog" disabled>×</button>
        </div>
      <form id="${prefix}-name-form" class="chat-name-form" hidden>
        <input id="${prefix}-name" aria-label="会话名称" maxlength="100" required>
        <button type="submit" title="保存名称" aria-label="保存名称">✓</button>
        <button type="button" id="${prefix}-name-cancel" title="取消重命名" aria-label="取消重命名">×</button>
      </form>
      <div id="${prefix}-delete-confirm" class="chat-delete-confirm" popover="manual" role="dialog" aria-label="删除会话确认" hidden>
        <p>确定删除当前会话及其消息记录？删除后无法恢复。</p>
        <button type="button" id="${prefix}-delete-submit" class="chat-delete-submit">确认删除</button>
        <button type="button" id="${prefix}-delete-cancel">取消</button>
      </div>`;
  list.before(controls);
  const actions = get("actions"), title = get("title"), status = get("status");
  const create = get("new"), rename = get("rename"), remove = get(removeId);
  if (removeId === "close") {
    remove.title = "结束会话";
    remove.setAttribute("aria-label", "结束并删除当前会话");
  }
  const nameForm = get("name-form"), nameInput = get("name"), nameCancel = get("name-cancel");
  const nameSave = nameForm.querySelector("button[type=submit]");
  const deleteConfirm = get("delete-confirm"), deleteSubmit = get("delete-submit"), deleteCancel = get("delete-cancel");
  const input = get("input");
  const view = createChatView({
    log: get("messages"), input, form: get("form"), status, attachments: imageComposer(input, {textOnly}),
  });
  let locked = false;
  let lastList;

  function update({active, loading, busy, sending, running}) {
    locked = busy;
    view.disabled(!active || loading || busy || sending || running);
    actions.hidden = !active || !nameForm.hidden;
    rename.disabled = !active || busy || sending;
    remove.disabled = deleteSubmit.disabled = !active || loading || busy || sending || running;
    create.disabled = busy;
    nameInput.disabled = nameSave.disabled = nameCancel.disabled = deleteCancel.disabled = busy;
  }

  function closeNameEditor(restoreFocus = false) {
    nameForm.hidden = true;
    nameForm.parentElement?.classList.toggle("editing", false);
    actions.hidden = false;
    if (restoreFocus) rename.focus();
  }

  function closeDeleteConfirm(restoreFocus = false) {
    deleteConfirm.hidePopover?.();
    deleteConfirm.hidden = true;
    remove.setAttribute("aria-expanded", "false");
    if (restoreFocus) remove.focus();
  }

  function positionDeleteConfirm() {
    if (deleteConfirm.hidden) return;
    const anchor = remove.getBoundingClientRect();
    const popup = deleteConfirm.getBoundingClientRect();
    const right = anchor.right + 8;
    const preferredLeft = right + popup.width <= window.innerWidth - 8
      ? right : anchor.left - popup.width - 8;
    const left = Math.max(8, Math.min(preferredLeft, window.innerWidth - popup.width - 8));
    const top = Math.max(8, Math.min(anchor.top, window.innerHeight - popup.height - 8));
    deleteConfirm.style.left = left + "px";
    deleteConfirm.style.top = top + "px";
  }

  document.addEventListener("pointerdown", event => {
    if (!locked && !deleteConfirm.hidden && !deleteConfirm.contains(event.target) && !remove.contains(event.target)) {
      closeDeleteConfirm();
    }
  }, {signal: scope.signal});
  document.addEventListener("keydown", event => {
    if (event.key !== "Escape" || event.isComposing) return;
    if (!deleteConfirm.hidden && !locked) {
      event.preventDefault();
      closeDeleteConfirm(true);
    } else if (!nameForm.hidden && !locked) {
      event.preventDefault();
      closeNameEditor(true);
    }
  }, {signal: scope.signal});
  window.addEventListener("resize", positionDeleteConfirm, {signal: scope.signal});
  document.addEventListener("scroll", positionDeleteConfirm, {capture: true, signal: scope.signal});

  function sessions(items, id) {
    const signature = JSON.stringify(items.map(({id, title, time, state}) => [id, title, time, state]));
    if (signature !== lastList) {
      lastList = signature;
      list.before(actions, nameForm);
      list.replaceChildren(...items.map(item => {
        const row = document.createElement("div");
        row.className = "chat-session";
        const button = document.createElement("button");
        button.type = "button";
        button.className = "session-item";
        button.dataset.id = item.id;
        button.textContent = item.title;
        if (item.state || item.time) {
          const meta = document.createElement("small");
          meta.textContent = [item.state, item.time].filter(Boolean).join(" · ");
          button.append(meta);
        }
        button.onclick = () => handlers.select(item.id);
        row.append(button);
        return row;
      }));
    }
    for (const button of list.querySelectorAll(".session-item")) {
      const selected = button.dataset.id === id;
      button.classList.toggle("active", selected);
      button.parentElement.classList.toggle("active", selected);
      button.setAttribute("aria-pressed", String(selected));
      if (selected && actions.parentElement !== button.parentElement) button.parentElement.append(actions);
    }
  }

  create.onclick = async () => {
    if (!create.disabled && await handlers.create()) input.focus();
  };
  rename.onclick = () => {
    if (rename.disabled) return;
    closeDeleteConfirm();
    actions.parentElement.append(nameForm);
    nameForm.parentElement.classList.toggle("editing", true);
    nameForm.hidden = false;
    actions.hidden = true;
    nameInput.value = title.textContent;
    nameInput.focus();
    nameInput.select();
  };
  nameCancel.onclick = () => { if (!locked) closeNameEditor(true); };
  nameForm.onsubmit = async event => {
    event.preventDefault();
    if (nameSave.disabled) return;
    const name = nameInput.value.trim();
    if (!name || name.length > 100) {
      status.textContent = "会话名称需要填写，长度不能超过 100 个字符";
      return;
    }
    if (await handlers.rename(name)) closeNameEditor(true);
  };
  remove.onclick = () => {
    if (remove.disabled) return;
    closeNameEditor();
    deleteConfirm.hidden = false;
    deleteConfirm.showPopover?.();
    remove.setAttribute("aria-expanded", "true");
    positionDeleteConfirm();
    deleteCancel.focus();
  };
  deleteCancel.onclick = () => { if (!locked) closeDeleteConfirm(true); };
  deleteSubmit.onclick = async () => {
    if (!deleteSubmit.disabled && await handlers.remove()) closeDeleteConfirm();
  };

  return {
    ...view, sessions, update,
    editing: () => !nameForm.hidden || !deleteConfirm.hidden,
    heading(text) { title.textContent = text; },
    resetEditors() { closeNameEditor(); closeDeleteConfirm(); },
  };
}
