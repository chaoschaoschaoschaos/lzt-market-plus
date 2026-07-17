// Snipe Assistant: saves the current search as a watchlist filter.

(() => {
  const LZT = (window.LZTPlus = window.LZTPlus || { modules: {} });
  let lastInjectedKey = "";

  const CHANNELS = {
    browser: {
      key: "notifyBrowser",
      label: "Уведомлять в браузере",
      shortLabel: "Уведомлять в браузере",
      toast: "Браузерные уведомления включены",
    },
    telegram: {
      key: "notifyTelegram",
      label: "Уведомлять в ТГ",
      shortLabel: "Уведомлять в Telegram",
      toast: "Telegram-уведомления добавлены в фильтр",
    },
  };

  function currentFilter() {
    const path = location.pathname.replace(/^\/market/, "");
    const seg = path.split("/").filter(Boolean)[0];
    if (!seg || /^\d+$/.test(seg) || seg === "user") return null;

    const params = {};
    for (const [key, value] of new URLSearchParams(location.search)) {
      params[key] = value;
    }

    return { category: seg, params };
  }

  function filterKey(filter) {
    const params = Object.entries(filter.params || {}).sort(([a], [b]) => a.localeCompare(b));
    return JSON.stringify({ category: filter.category, params });
  }

  function watchName(filter) {
    return `${filter.category}${Object.keys(filter.params).length ? " + фильтры" : ""}`;
  }

  function toast(text) {
    const node = LZT.el("div", "lztp-toast", text);
    document.body.appendChild(node);
    setTimeout(() => node.remove(), 4000);
  }

  function setButtonDone(button) {
    button.classList.add("lztp-btn--active");
    button.textContent = "Добавлено";
  }

  function normalizeText(node) {
    return (node?.textContent || "").replace(/\s+/g, " ").trim();
  }

  function isVisible(node) {
    const rect = node.getBoundingClientRect();
    return rect.width > 0 && rect.height > 0;
  }

  function findElementByText(pattern) {
    const directNodes = document.querySelectorAll(
      "button, a, [role='button'], input[type='button'], input[type='submit'], [class*='button' i], [class*='btn' i]"
    );
    const directMatch = [...directNodes].find((node) => isVisible(node) && pattern.test(normalizeText(node)));
    if (directMatch) return directMatch;

    const candidates = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_ELEMENT);

    while (walker.nextNode()) {
      const node = walker.currentNode;
      const text = normalizeText(node);
      if (!text || !pattern.test(text) || !isVisible(node)) continue;

      const rect = node.getBoundingClientRect();
      if (rect.width > 320 || rect.height > 72) continue;
      candidates.push({ node, area: rect.width * rect.height });
    }

    candidates.sort((a, b) => a.area - b.area);
    return candidates[0]?.node || null;
  }

  function findActionRow(node) {
    let current = node?.parentElement;

    while (current && current !== document.body) {
      const rect = current.getBoundingClientRect();
      const style = getComputedStyle(current);
      const looksLikeActionRow =
        rect.width >= 260 &&
        rect.height <= 96 &&
        ["flex", "inline-flex", "grid", "block"].includes(style.display) &&
        current.children.length <= 12;

      if (looksLikeActionRow) return current;
      current = current.parentElement;
    }

    return node?.parentElement || null;
  }

  function ancestors(node) {
    const list = [];
    let current = node;

    while (current && current !== document.body) {
      list.push(current);
      current = current.parentElement;
    }

    return list;
  }

  function findSharedActionRow(first, second) {
    if (!first || !second) return null;

    const secondAncestors = new Set(ancestors(second));
    const common = ancestors(first).find((node) => secondAncestors.has(node));
    if (!common) return null;

    let current = common;
    while (current && current !== document.body) {
      const rect = current.getBoundingClientRect();
      const text = normalizeText(current);
      const containsActions = /Сохранить поиск/i.test(text) && /Массовая покупка/i.test(text);

      if (containsActions && rect.width >= 260 && rect.height <= 96) return current;
      current = current.parentElement;
    }

    return null;
  }

  function findFilterPlacement() {
    const saveSearch = findElementByText(/Сохранить поиск/i);
    if (saveSearch) {
      const massBuy = findElementByText(/Массовая покупка/i);
      const actionRow = findSharedActionRow(saveSearch, massBuy) || findActionRow(saveSearch);

      return {
        target: actionRow,
        mode: "append-action-row",
        compact: true,
      };
    }

    const allFilters = findElementByText(/Все фильтры/i);
    if (allFilters) {
      return {
        target: findActionRow(allFilters),
        mode: "append",
        compact: true,
      };
    }

    const filterForm = [...document.querySelectorAll("form")].find((form) => {
      const text = normalizeText(form);
      return /Цена от|Все фильтры|Сбросить|Показан/i.test(text) && isVisible(form);
    });

    if (filterForm) {
      return {
        target: filterForm,
        mode: "append",
        compact: false,
      };
    }

    return null;
  }

  async function saveWatch(filter, channel, button) {
    const { snipeWatches = [] } = await chrome.storage.local.get("snipeWatches");
    const key = filterKey(filter);
    const channelConfig = CHANNELS[channel];
    const existingIndex = snipeWatches.findIndex((watch) => watch.filterKey === key);
    const existing = existingIndex >= 0 ? snipeWatches[existingIndex] : null;

    const watch = {
      ...(existing || {}),
      id: existing?.id || `w_${Date.now()}`,
      name: existing?.name || watchName(filter),
      filterKey: key,
      category: filter.category,
      params: filter.params,
      notifyBrowser: existing?.notifyBrowser ?? false,
      notifyTelegram: existing?.notifyTelegram ?? false,
      createdAt: existing?.createdAt || Date.now(),
      updatedAt: Date.now(),
    };

    watch[channelConfig.key] = true;

    if (existingIndex >= 0) {
      snipeWatches[existingIndex] = watch;
    } else {
      snipeWatches.push(watch);
    }

    await chrome.storage.local.set({ snipeWatches });
    chrome.runtime.sendMessage({ type: "snipe:sync" });
    setButtonDone(button);
    toast(`${channelConfig.toast}: «${watch.name}»`);
  }

  function createActionButton(filter, channel, compact = false) {
    const channelConfig = CHANNELS[channel];
    const button = LZT.el(
      "button",
      `lztp-btn ${channel === "browser" ? "lztp-btn--primary" : "lztp-btn--secondary"}`,
      compact ? channelConfig.shortLabel : channelConfig.label
    );
    button.type = "button";
    button.addEventListener("click", () => saveWatch(filter, channel, button));
    return button;
  }

  function inject() {
    const filter = currentFilter();
    if (!filter) return;
    const key = filterKey(filter);

    const placement = findFilterPlacement();
    if (!placement?.target) return;

    const existing = document.querySelector(".lztp-snipe-bar");
    const existingIsInline = existing?.classList.contains("lztp-snipe-bar--inline");
    const existingInTarget = existing && (existing.parentElement === placement.target || placement.target.contains(existing));
    if (existing?.dataset.filterKey === key && lastInjectedKey === key && existingIsInline === placement.compact && existingInTarget) return;
    if (existing) existing.remove();

    const bar = LZT.el("div", "lztp-snipe-bar");
    if (placement.compact) bar.classList.add("lztp-snipe-bar--inline");
    bar.dataset.filterKey = key;

    const copy = LZT.el("div", "lztp-snipe-bar__copy");
    copy.appendChild(LZT.el("span", "lztp-snipe-bar__label", "LZT+ Watchlist"));
    copy.appendChild(LZT.el("span", "lztp-snipe-bar__hint", "Следить за текущим поиском"));

    const actions = LZT.el("div", "lztp-snipe-bar__actions");
    actions.appendChild(createActionButton(filter, "browser", placement.compact));
    actions.appendChild(createActionButton(filter, "telegram", placement.compact));

    bar.appendChild(copy);
    bar.appendChild(actions);

    if (placement.mode === "append-action-row") {
      placement.target.appendChild(bar);
    } else if (placement.mode === "after-action") {
      placement.target.parentElement?.insertBefore(bar, placement.target.nextSibling);
    } else if (placement.mode === "after") {
      placement.target.insertAdjacentElement("afterend", bar);
    } else if (placement.mode === "append") {
      placement.target.appendChild(bar);
    } else {
      placement.target.insertAdjacentElement("afterbegin", bar);
    }

    lastInjectedKey = key;
  }

  LZT.modules.snipe = {
    init(page) {
      if (page === "listing") inject();
    },
    onMutate(page) {
      if (page === "listing") inject();
    },
  };
})();
