// Входная точка content script. Определяет тип страницы и активирует модули.
// Общее пространство имён window.LZTPlus заполняется модулями до этого файла
// (порядок подключения задан в manifest.json).

(() => {
  const LZT = (window.LZTPlus = window.LZTPlus || { modules: {} });

  // ---------- Общие утилиты ----------

  LZT.api = function (method, ...args) {
    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: "api", method, args }, (res) => {
        if (chrome.runtime.lastError) {
          resolve({ ok: false, data: { errors: [chrome.runtime.lastError.message] } });
          return;
        }
        resolve(res || { ok: false, data: { errors: ["Нет ответа"] } });
      });
    });
  };

  LZT.el = function (tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text != null) node.textContent = text;
    return node;
  };

  LZT.formatPrice = function (value) {
    const num = Number(value);
    if (!Number.isFinite(num)) return "—";
    return num.toLocaleString("ru-RU") + " ₽";
  };

  LZT.getSettings = function () {
    return new Promise((resolve) => {
      chrome.storage.local.get("settings", ({ settings }) => {
        resolve(settings || { modules: {} });
      });
    });
  };

  // Определение типа страницы по URL
  LZT.detectPage = function () {
    const path = location.pathname.replace(/^\/market/, "");
    if (/^\/\d+\/?$/.test(path)) return "item";
    if (/^\/user\/\d+/.test(path)) return "profile";
    if (/\/(orders|purchased)/.test(path)) return "purchases";
    if (/^\/user\/items/.test(path) || /\/items\/?$/.test(path)) return "my-items";
    return "listing";
  };

  // Извлечение item_id из ссылки/карточки лота.
  // Не путать с /user/{id} и другими числовыми сегментами не-лотов.
  LZT.itemIdFromHref = function (href) {
    const s = String(href || "");
    if (/\/user\/\d+/.test(s)) return null;
    const m = s.match(/(?:lzt\.market|\/market)?\/(\d+)\/?(?:[?#]|$)/);
    return m ? m[1] : null;
  };

  // ---------- Активация модулей ----------

  async function boot() {
    const settings = await LZT.getSettings();
    const enabled = settings.modules || {};

    const toRun = [
      ["priceIntel", LZT.modules.priceIntel],
      ["snipe", LZT.modules.snipe],
      ["seller", LZT.modules.seller],
      ["trustLens", LZT.modules.trustLens],
      ["purchases", LZT.modules.purchases],
    ];

    const page = LZT.detectPage();
    for (const [key, mod] of toRun) {
      if (enabled[key] === false || !mod) continue;
      try {
        mod.init(page);
      } catch (e) {
        console.log(`[LZT+] Модуль ${key} упал:`, e);
      }
    }

    // Динамическая подгрузка лотов (бесконечный скролл / ajax).
    // Дебаунс: MutationObserver может стрелять сотни раз в секунду,
    // а тип страницы пересчитываем на каждый вызов (SPA-навигация).
    let debounceTimer = null;
    const observer = new MutationObserver(() => {
      if (debounceTimer) return;
      debounceTimer = setTimeout(() => {
        debounceTimer = null;
        const currentPage = LZT.detectPage();
        for (const [key, mod] of toRun) {
          if (enabled[key] === false || !mod?.onMutate) continue;
          try {
            mod.onMutate(currentPage);
          } catch {
            /* модуль сам логирует */
          }
        }
      }, 300);
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
