import { CONFIG } from "../config.js";

const MODULES = [
  {
    key: "priceIntel",
    title: "Price Intelligence",
    description: "Аналитика цены, AI-оценка и Steam-инвентарь.",
  },
  {
    key: "snipe",
    title: "Снайпер",
    description: "Отслеживание сохранённых фильтров.",
  },
  {
    key: "seller",
    title: "Панель продавца",
    description: "Быстрые действия для своих лотов.",
  },
  {
    key: "trustLens",
    title: "Trust Lens",
    description: "Проверка продавца при наведении.",
  },
  {
    key: "purchases",
    title: "Коды покупок",
    description: "Telegram, Steam Guard и гарантия.",
  },
];

const DEFAULT_SETTINGS = {
  modules: Object.fromEntries(MODULES.map((mod) => [mod.key, true])),
  snipeIntervalMin: CONFIG.SNIPE_DEFAULT_INTERVAL_MIN,
};

const els = {
  profile: document.getElementById("profile"),
  checkToken: document.getElementById("check-token"),
  token: document.getElementById("api-token"),
  tokenHint: document.getElementById("token-hint"),
  saveToken: document.getElementById("save-token"),
  modules: document.getElementById("modules-list"),
  enableAll: document.getElementById("enable-all"),
  interval: document.getElementById("interval"),
  intervalPreview: document.getElementById("interval-preview"),
  watches: document.getElementById("watches"),
  watchCount: document.getElementById("watch-count"),
  clearCache: document.getElementById("clear-cache"),
  resetSettings: document.getElementById("reset-settings"),
  serviceHint: document.getElementById("service-hint"),
};

function hasConfigToken() {
  return Boolean(CONFIG.API_TOKEN && CONFIG.API_TOKEN !== "PASTE_YOUR_TOKEN_HERE");
}

function mergeSettings(settings = {}) {
  return {
    ...DEFAULT_SETTINGS,
    ...settings,
    modules: {
      ...DEFAULT_SETTINGS.modules,
      ...(settings.modules || {}),
    },
  };
}

function apiCall(method, ...args) {
  return new Promise((resolve) => {
    chrome.runtime.sendMessage({ type: "api", method, args }, (res) => {
      if (chrome.runtime.lastError) {
        resolve({ ok: false, data: { errors: [chrome.runtime.lastError.message] } });
        return;
      }
      resolve(res || { ok: false });
    });
  });
}

async function getState() {
  const data = await chrome.storage.local.get(["settings", "snipeWatches", "apiToken"]);
  return {
    settings: mergeSettings(data.settings),
    snipeWatches: data.snipeWatches || [],
    apiToken: data.apiToken || "",
  };
}

async function saveSettings(settings) {
  await chrome.storage.local.set({ settings: mergeSettings(settings) });
}

function syncSnipe() {
  chrome.runtime.sendMessage({ type: "snipe:sync" });
}

function setHint(node, text, isError = false) {
  node.textContent = text;
  node.style.color = isError ? "var(--red)" : "var(--muted)";
}

async function clearCacheEntries() {
  const all = await chrome.storage.local.get(null);
  const keys = Object.keys(all).filter(
    (key) => key.startsWith("cache:") || key.startsWith("steam-store-price:")
  );
  if (keys.length) await chrome.storage.local.remove(keys);
  return keys.length;
}

async function renderProfile() {
  const { apiToken } = await getState();
  const canCheck = Boolean(apiToken || hasConfigToken());

  if (!canCheck) {
    els.profile.textContent = "Токен не задан.";
    els.profile.className = "error";
    return;
  }

  els.profile.textContent = "Проверяю токен...";
  els.profile.className = "";

  const res = await apiCall("me");
  if (res.ok && res.data?.user) {
    const user = res.data.user;
    const balance =
      user.balance != null ? ` · ${Number(user.balance).toLocaleString("ru-RU")} ₽` : "";
    els.profile.textContent = `${user.username || "Профиль"}${balance}`;
    els.profile.className = "ok";
  } else {
    const message = res.data?.errors?.[0] || "Токен не прошёл проверку.";
    els.profile.textContent = message;
    els.profile.className = "error";
  }
}

async function renderToken() {
  const { apiToken } = await getState();
  els.token.value = apiToken;
  els.token.placeholder = hasConfigToken()
    ? "Используется токен из src/config.js"
    : "Вставьте API-токен LZT Market";
  setHint(
    els.tokenHint,
    apiToken
      ? "Токен сохранён в chrome.storage.local."
      : hasConfigToken()
        ? "Сейчас используется токен из src/config.js."
        : "Токен пока не сохранён."
  );
}

async function saveToken() {
  const value = els.token.value.trim();
  if (value) {
    await chrome.storage.local.set({ apiToken: value });
    setHint(els.tokenHint, "Токен сохранён.");
  } else {
    await chrome.storage.local.remove("apiToken");
    setHint(
      els.tokenHint,
      hasConfigToken()
        ? "Локальный токен удалён, используется src/config.js."
        : "Токен удалён."
    );
  }
  await clearCacheEntries();
  await renderProfile();
}

async function renderModules() {
  const { settings } = await getState();
  els.modules.innerHTML = "";

  for (const mod of MODULES) {
    const row = document.createElement("label");
    row.className = "module";

    const text = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = mod.title;
    const description = document.createElement("span");
    description.textContent = mod.description;
    text.append(title, description);

    const control = document.createElement("span");
    control.className = "switch";
    const input = document.createElement("input");
    input.type = "checkbox";
    input.checked = settings.modules[mod.key] !== false;
    const slider = document.createElement("span");
    control.append(input, slider);

    input.addEventListener("change", async () => {
      const state = await getState();
      state.settings.modules[mod.key] = input.checked;
      await saveSettings(state.settings);
      syncSnipe();
    });

    row.append(text, control);
    els.modules.appendChild(row);
  }
}

function channelLabel(watch) {
  const channels = [];
  if (watch.notifyBrowser !== false) channels.push("браузер");
  if (watch.notifyTelegram) channels.push("ТГ");
  return channels.length ? channels.join(" + ") : "канал не выбран";
}

async function renderSnipe() {
  const { settings, snipeWatches } = await getState();
  els.interval.value = settings.snipeIntervalMin || CONFIG.SNIPE_DEFAULT_INTERVAL_MIN;
  els.intervalPreview.textContent = `${els.interval.value} мин`;
  els.watchCount.textContent = String(snipeWatches.length);
  els.watches.innerHTML = "";

  if (!snipeWatches.length) {
    const empty = document.createElement("div");
    empty.className = "empty";
    empty.textContent = "Сохранённых фильтров нет.";
    els.watches.appendChild(empty);
    return;
  }

  for (const watch of snipeWatches) {
    const row = document.createElement("div");
    row.className = "watch";

    const info = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = watch.name || watch.category || "Фильтр";
    const params = document.createElement("span");
    params.textContent = watch.paused
      ? `Приостановлен · ${channelLabel(watch)}`
      : `${channelLabel(watch)} · ${JSON.stringify(watch.params || {})}`;
    info.append(title, params);

    const actions = document.createElement("div");
    actions.className = "watch__actions";

    const pause = document.createElement("button");
    pause.className = "button button--ghost";
    pause.type = "button";
    pause.textContent = watch.paused ? "Возобновить" : "Пауза";
    pause.addEventListener("click", async () => {
      const { snipeWatches: list = [] } = await chrome.storage.local.get("snipeWatches");
      const next = list.map((item) =>
        item.id === watch.id ? { ...item, paused: !item.paused } : item
      );
      await chrome.storage.local.set({ snipeWatches: next });
      syncSnipe();
      renderSnipe();
    });

    const remove = document.createElement("button");
    remove.className = "button button--danger";
    remove.type = "button";
    remove.textContent = "Удалить";
    remove.addEventListener("click", async () => {
      const { snipeWatches: list = [] } = await chrome.storage.local.get("snipeWatches");
      await chrome.storage.local.set({
        snipeWatches: list.filter((item) => item.id !== watch.id),
      });
      syncSnipe();
      renderSnipe();
    });

    actions.append(pause, remove);
    row.append(info, actions);
    els.watches.appendChild(row);
  }
}

async function bindEvents() {
  els.checkToken.addEventListener("click", renderProfile);
  els.saveToken.addEventListener("click", saveToken);
  els.token.addEventListener("keydown", (event) => {
    if (event.key === "Enter") saveToken();
  });

  els.enableAll.addEventListener("click", async () => {
    const state = await getState();
    state.settings.modules = { ...DEFAULT_SETTINGS.modules };
    await saveSettings(state.settings);
    syncSnipe();
    renderModules();
  });

  els.interval.addEventListener("change", async () => {
    const state = await getState();
    state.settings.snipeIntervalMin = Math.max(1, Number(els.interval.value) || 1);
    await saveSettings(state.settings);
    els.intervalPreview.textContent = `${state.settings.snipeIntervalMin} мин`;
    syncSnipe();
  });

  els.clearCache.addEventListener("click", async () => {
    const count = await clearCacheEntries();
    setHint(els.serviceHint, count ? `Кэш очищен: ${count}.` : "Кэш уже пуст.");
  });

  els.resetSettings.addEventListener("click", async () => {
    await saveSettings(DEFAULT_SETTINGS);
    syncSnipe();
    await renderModules();
    await renderSnipe();
    setHint(els.serviceHint, "Настройки модулей сброшены.");
  });
}

async function boot() {
  await bindEvents();
  await renderToken();
  await renderModules();
  await renderSnipe();
  await renderProfile();
}

boot();
