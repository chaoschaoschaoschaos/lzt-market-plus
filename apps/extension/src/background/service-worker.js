// Service worker LZT Market Plus:
// - роутер API-сообщений от content scripts и popup
// - фоновый мониторинг фильтров Snipe Assistant (chrome.alarms)
// - браузерные уведомления о новых лотах

import { CONFIG } from "../config.js";
import { api, handleApiMessage } from "../api/endpoints.js";
import { pruneCache } from "../api/client.js";

const SNIPE_ALARM = "lztplus-snipe";
const PRUNE_ALARM = "lztplus-prune-cache";
const OPTIONS_PAGE = "src/options/options.html";

chrome.action.onClicked.addListener(() => {
  chrome.tabs.create({ url: chrome.runtime.getURL(OPTIONS_PAGE) });
});

// ---------- Роутер сообщений ----------

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "api") {
    handleApiMessage(msg)
      .then(sendResponse)
      .catch((e) => sendResponse({ ok: false, data: { errors: [String(e)] } }));
    return true; // async response
  }
  if (msg?.type === "snipe:sync") {
    setupSnipeAlarm()
      .then(() => sendResponse({ ok: true }))
      .catch((e) => sendResponse({ ok: false, error: String(e) }));
    return true;
  }
  return false;
});

// ---------- Snipe Assistant ----------

async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return settings || {};
}

async function getWatches() {
  const { snipeWatches } = await chrome.storage.local.get("snipeWatches");
  return snipeWatches || [];
}

async function setupSnipeAlarm() {
  const settings = await getSettings();
  const watches = await getWatches();
  await chrome.alarms.clear(SNIPE_ALARM);
  if (settings.modules?.snipe === false) return;
  if (!watches.length) return;
  const period = Math.max(
    1,
    Number(settings.snipeIntervalMin) || CONFIG.SNIPE_DEFAULT_INTERVAL_MIN
  );
  chrome.alarms.create(SNIPE_ALARM, { periodInMinutes: period });
}

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === PRUNE_ALARM) {
    try {
      await pruneCache();
    } catch (e) {
      console.log("[LZT+] Ошибка чистки кэша:", e);
    }
    return;
  }
  if (alarm.name !== SNIPE_ALARM) return;
  try {
    await checkWatches();
  } catch (e) {
    console.log("[LZT+] Ошибка проверки фильтров:", e);
  }
});

async function checkWatches() {
  const watches = await getWatches();
  if (!watches.length) return;

  const { snipeSeen = {} } = await chrome.storage.local.get("snipeSeen");
  let changed = false;

  for (const watch of watches) {
    if (watch.paused) continue;
    const res = await api.search(watch.category, watch.params);
    if (!res.ok) continue;

    const items = Array.isArray(res.data?.items) ? res.data.items : [];
    const initialized = Object.prototype.hasOwnProperty.call(snipeSeen, watch.id);
    const seen = new Set((snipeSeen[watch.id] || []).map(String));
    const fresh = items.filter((it) => it?.item_id != null && !seen.has(String(it.item_id)));

    // Первый прогон только запоминает выдачу. После него уведомляем даже если
    // первоначальная выдача была пустой.
    if (initialized) {
      for (const it of fresh.slice(0, 3)) {
        notifyNewItem(watch, it);
      }
    }

    snipeSeen[watch.id] = items
      .filter((it) => it?.item_id != null)
      .slice(0, 100)
      .map((it) => String(it.item_id));
    changed = true;
  }

  if (changed) await chrome.storage.local.set({ snipeSeen });
}

function notifyNewItem(watch, item) {
  if (watch.notifyBrowser === false) return;

  const id = `lztplus-item-${item.item_id}`;
  chrome.notifications.create(id, {
    type: "basic",
    iconUrl: "/icons/icon128.png",
    title: `Новый лот: ${watch.name || watch.category}`,
    message: `${item.title || "Без названия"} — ${item.price} ₽`,
    priority: 2,
  });
}

chrome.notifications.onClicked.addListener((id) => {
  const m = id.match(/^lztplus-item-(\d+)$/);
  if (m) {
    chrome.tabs.create({ url: `https://lzt.market/${m[1]}/` });
    chrome.notifications.clear(id);
  }
});

// ---------- Инициализация ----------

chrome.runtime.onInstalled.addListener(async () => {
  const { settings } = await chrome.storage.local.get("settings");
  if (!settings) {
    await chrome.storage.local.set({
      settings: {
        modules: {
          priceIntel: true,
          snipe: true,
          seller: true,
          trustLens: true,
          purchases: true,
        },
        snipeIntervalMin: CONFIG.SNIPE_DEFAULT_INTERVAL_MIN,
      },
    });
  }
  setupSnipeAlarm();
  chrome.alarms.create(PRUNE_ALARM, { periodInMinutes: 24 * 60 });
});

chrome.runtime.onStartup.addListener(setupSnipeAlarm);
