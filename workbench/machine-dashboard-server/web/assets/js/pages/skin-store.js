import { getSkins, getCurrentSkinId, setSkin } from "../shared/skin.js";

export async function mount(root) {
  const list = root.querySelector("#skin-list");
  const status = root.querySelector("#skin-status");
  const render = () => {
    const current = getCurrentSkinId();
    for (const button of list.querySelectorAll("[data-skin-id]")) {
      const selected = current === button.dataset.skinId;
      button.classList.toggle("primary", !selected);
      button.setAttribute("aria-pressed", String(selected));
      button.textContent = selected ? "使用中" : "使用皮肤";
    }
  };
  list.innerHTML = getSkins().map(skin => `<article class="skin-card card ${skin.className}" data-ui-id="skin-store.card.${skin.id}"><div class="skin-preview" aria-hidden="true"><i></i><i></i><i></i><span class="skin-preview-seal">${skin.id === "ink" ? "雅" : ""}</span></div><div class="skin-card-body"><div class="skin-card-heading"><h2>${skin.name}</h2></div><p>${skin.description}</p><button type="button" data-skin-id="${skin.id}" aria-label="使用 ${skin.name} 主题">使用皮肤</button></div></article>`).join("");
  list.addEventListener("click", event => {
    const button = event.target.closest("[data-skin-id]");
    if (!button || button.dataset.skinId === getCurrentSkinId()) return;
    setSkin(button.dataset.skinId);
    render();
    status.textContent = `已应用 ${button.closest("article").querySelector("h2").textContent} 主题。`;
  });
  render();
}
export function unmount() {}
