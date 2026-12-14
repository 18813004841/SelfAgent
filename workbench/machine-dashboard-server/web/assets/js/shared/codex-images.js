const formats = ["image/png", "image/jpeg", "image/webp", "image/gif"];

export function imageComposer(input) {
  const required = input.required;
  const pick = document.createElement("button");
  pick.type = "button";
  pick.textContent = "添加图片";
  pick.title = "可多选，也可在输入框粘贴截图";
  const files = document.createElement("input");
  files.type = "file";
  files.multiple = true;
  files.accept = formats.join(",");
  files.hidden = true;
  const tray = document.createElement("div");
  tray.className = "codex-images";
  tray.setAttribute("aria-live", "polite");
  input.before(tray, pick, files);
  let items = [], owner;

  function render() {
    tray.replaceChildren(...items.map(item => {
      const remove = document.createElement("button");
      remove.type = "button";
      remove.title = "移除 " + item.name;
      remove.setAttribute("aria-label", remove.title);
      if (item.url) {
        const preview = document.createElement("img");
        preview.src = item.url;
        preview.alt = item.name;
        remove.append(preview, "×");
      } else remove.textContent = (item.error || "读取中…") + " ×";
      remove.onclick = () => {
        if (input.disabled) return;
        items = items.filter(other => other !== item);
        render();
      };
      return remove;
    }));
    input.required = required && !items.length;
  }

  function add(list) {
    if (input.disabled) return;
    for (const file of list) {
      const item = {name: file.name};
      items.push(item);
      if (!formats.includes(file.type)) {
        item.error = "仅支持 PNG、JPEG、WebP、GIF";
        continue;
      }
      const reader = new FileReader();
      reader.onloadend = () => {
        if (!items.includes(item)) return;
        item.url = reader.result;
        if (!item.url) item.error = "图片读取失败";
        render();
      };
      reader.readAsDataURL(file);
    }
    render();
  }
  pick.onclick = () => { if (!input.disabled) files.click(); };
  files.onchange = () => { add(files.files); files.value = ""; };
  input.onpaste = event => {
    const images = Array.from(event.clipboardData?.files || []).filter(file => file.type.startsWith("image/"));
    if (images.length) { event.preventDefault(); add(images); }
  };
  function clear() { items = []; render(); }
  return {
    clear,
    select(id) { if (id !== owner) { owner = id; clear(); } },
    read() {
      if (items.some(item => !item.url)) {
        tray.querySelector("button")?.focus();
        return null;
      }
      const images = items.map(item => item.url);
      const message = input.value.trim() || (images.length ? "请分析所附图片" : "");
      return {message, images, label: message + (images.length ? " [图片 × " + images.length + "]" : "")};
    },
  };
}
