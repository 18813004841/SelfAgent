import {createChatField} from "../shared/chat-cards.js";

export const labels = {test: "测试包", release: "正式包"};


export function element(tag, text = "", className = "") {
  const node = document.createElement(tag);
  node.className = className;
  node.textContent = text;
  return node;
}

export function button(title, click, primary = false) {
  const node = element("button", title, primary ? "primary" : "");
  node.type = "button";
  node.onclick = click;
  return node;
}


export function allowsEmpty(field) {
  return field.allowEmpty === true;
}

function parameter(field, editing) {
  if (!editing) {
    const type = {string:"text",text:"textarea",choice:"select",boolean:"boolean"}[field.kind];
    const {row,focus} = createChatField({
      id:field.name, label:field.name, type, options:field.choices, required:!allowsEmpty(field), prompt:false,
      default:type === "boolean" ? field.value === "true" : field.value,
    });
    row.dataset.field = field.name;
    focus.oninput = () => { field.value = type === "boolean" ? String(focus.checked) : focus.value; };
    if (type === "textarea") textActions(row,focus);
    return row;
  }
  const row = element("div", "", "bc-field");
  const label = element("label");
  const nullable = ["string", "text"].includes(field.kind) ||
    (field.kind === "choice" && field.choices.includes(""));
  label.append(element("span", field.name, "bc-caption"));
  row.dataset.field = field.name;
  const control = element(({text:"textarea", choice:"select"})[field.kind] || "input");
  if (field.kind === "choice") {
    for (const option of field.choices) control.add(new Option(option, option));
  }
  if (field.kind === "boolean") {
    control.type = "checkbox";
    control.setAttribute("role", "switch");
    control.checked = field.value === "true";
    const state = element("span", control.checked ? "开启" : "关闭");
    control.onchange = () => {
      field.value = String(control.checked);
      state.textContent = control.checked ? "开启" : "关闭";
    };
    const line = element("span", "", "bc-switch");
    line.append(control, state);
    label.append(line);
  } else {
    control.value = field.value;
    label.append(control);
    control.oninput = () => { field.value = control.value; };
  }
  row.append(label);
  const controls = element("div", "", "bc-flags");
  function flag(title, key) {
    const option = element("label", title, "bc-check");
    const box = element("input");
    box.type = "checkbox";
    box.setAttribute("aria-label", field.name + " " + title);
    box.checked = field[key];
    box.onchange = () => { field[key] = box.checked; };
    option.prepend(box);
    controls.append(option);
  }
  field.allowEmpty = allowsEmpty(field);
  flag("需确认", "required");
  if (nullable) flag("可为空", "allowEmpty");
  row.append(controls);
  if (field.kind === "text") textActions(row,control);
  return row;
}

function textActions(row,control) {
    control.rows = 20;
    control.spellcheck = false;
    const count = element("small", "", "muted");
    const update = () => { count.textContent = control.value.split("\n").length + " 行 · " + control.value.length + " 字符"; };
    update();
    control.addEventListener("input", update);
    const toggle = button("展开编辑", () => {
      const expanded = control.classList.toggle("bc-expanded");
      toggle.textContent = expanded ? "收起" : "展开编辑";
      toggle.setAttribute("aria-expanded", expanded);
      control.focus({preventScroll:true});
    });
    toggle.setAttribute("aria-expanded", "false");
    const actions = element("div", "", "bc-text-actions");
    actions.append(count, toggle);
    row.append(actions);
}

export function groups(fields, editing = false) {
  const fragment = document.createDocumentFragment();
  for (const [kind, title] of Object.entries({string:"单行文本", choice:"下拉选项", boolean:"开关", text:"多行文本"})) {
    const items = fields.filter(f => f.kind === kind);
    if (!items.length) continue;
    const section = element("section", "", "bc-group bc-" + kind);
    const heading = element("h3", title);
    heading.append(element("small", String(items.length)));
    const grid = element("div", "", editing ? "bc-grid" : "cc-body");
    for (const field of items) grid.append(parameter(field, editing));
    section.append(heading, grid);
    fragment.append(section);
  }
  return fragment;
}
