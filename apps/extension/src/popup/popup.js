// Popup LZT Market Plus: профиль, тумблеры модулей, фильтры снайпера.

const MODULES = [
  ["priceIntel", "Price Intelligence — анализ цен"],
  ["snipe", "Снайпер — отслеживание фильтров"],
  ["seller", "Панель продавца"],
  ["trustLens", "Trust Lens — проверка продавца"],
  ["purchases", "Коды покупок"],
];

function apiCall(method, ...args) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "api", method, args }, (res) => {
      resolve(res || { ok: false });
    });
  });
}

async function getState() {
  const { settings = { modules: {} }, snipeWatches = [] } =
    await chrome.storage.local.get(["settings", "snipeWatches"]);
  settings.modules = settings.modules || {};
  return { settings, snipeWatches };
}

async function renderProfile() {
  const node = document.getElementById("profile");
  const res = await apiCall("me");
  if (res.ok && res.data?.user) {
    const u = res.data.user;
    const balance = u.balance != null ? ` · ${Number(u.balance).toLocaleString("ru-RU")} ₽` : "";
    node.textContent = `${u.username || "Профиль"}${balance}`;
    node.className = "header__profile ok";
  } else {
    node.textContent = "Токен не работает — проверьте src/config.js";
    node.className = "header__profile error";
  }
}

async function renderToggles() {
  const { settings } = await getState();
  const wrap = document.getElementById("toggles");
  wrap.innerHTML = "";

  for (const [key, label] of MODULES) {
    const row = document.createElement("label");
    row.className = "toggle";

    const span = document.createElement("span");
    span.textContent = label;

    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = settings.modules[key] !== false;
    input.addEventListener("change", async () => {
      const state = await getState();
      state.settings.modules[key] = input.checked;
      await chrome.storage.local.set({ settings: state.settings });
      chrome.runtime.sendMessage({ type: "snipe:sync" });
    });

    row.appendChild(span);
    row.appendChild(input);
    wrap.appendChild(row);
  }
}

function bindInterval() {
  const interval = document.getElementById("interval");
  interval.addEventListener("change", async () => {
    const state = await getState();
    state.settings.snipeIntervalMin = Math.max(1, Number(interval.value) || 5);
    await chrome.storage.local.set({ settings: state.settings });
    chrome.runtime.sendMessage({ type: "snipe:sync" });
  });
}

async function renderSnipe() {
  const { settings, snipeWatches } = await getState();

  document.getElementById("interval").value = settings.snipeIntervalMin || 5;

  // Всегда очищаем список: иначе после удаления последнего фильтра
  // в попапе остаётся «застрявшая» строка.
  const wrap = document.getElementById("watches");
  wrap.innerHTML = "";
  if (!snipeWatches.length) return;

  function channelLabel(watch) {
    const channels = [];
    if (watch.notifyBrowser !== false) channels.push("браузер");
    if (watch.notifyTelegram) channels.push("ТГ");
    return channels.length ? channels.join(" + ") : "канал не выбран";
  }

  for (const watch of snipeWatches) {
    const row = document.createElement("div");
    row.className = "watch";

    const name = document.createElement("span");
    name.className = "watch__name";
    name.textContent = watch.name || watch.category;
    name.title = `${channelLabel(watch)} · ${JSON.stringify(watch.params)}`;

    const remove = document.createElement("button");
    remove.className = "watch__remove";
    remove.textContent = "×";
    remove.title = "Удалить фильтр";
    remove.addEventListener("click", async () => {
      const { snipeWatches: list = [] } = await chrome.storage.local.get("snipeWatches");
      await chrome.storage.local.set({
        snipeWatches: list.filter((w) => w.id !== watch.id),
      });
      chrome.runtime.sendMessage({ type: "snipe:sync" });
      renderSnipe();
    });

    row.appendChild(name);
    row.appendChild(remove);
    wrap.appendChild(row);
  }
}

renderProfile();
renderToggles();
bindInterval();
renderSnipe();
