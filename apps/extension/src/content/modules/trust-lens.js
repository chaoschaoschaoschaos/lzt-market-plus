// Trust Lens: попап со статистикой продавца при наведении на его ник.
// Данные из GET /user/{id}/items (метаданные продавца), кэш 30 мин в SW.

(() => {
  const LZT = (window.LZTPlus = window.LZTPlus || { modules: {} });
  const HOVER_DELAY = 400;
  let popup = null;
  let hoverTimer = null;

  function userIdFromLink(a) {
    const m = String(a.href || "").match(/\/user\/(\d+)/) ||
      String(a.href || "").match(/members\/[^.]*\.?(\d+)/);
    return m ? m[1] : null;
  }

  function removePopup() {
    if (popup) {
      popup.remove();
      popup = null;
    }
  }

  function row(label, value) {
    const r = LZT.el("div", "lztp-trust-popup__row");
    r.appendChild(LZT.el("span", null, label));
    r.appendChild(LZT.el("span", null, String(value)));
    return r;
  }

  async function showPopup(link, userId) {
    removePopup();
    popup = LZT.el("div", "lztp-trust-popup");
    popup.appendChild(LZT.el("div", "lztp-trust-popup__title", "LZT+ Trust Lens"));
    popup.appendChild(LZT.el("div", "lztp-trust-popup__row", "Загрузка…"));

    const rect = link.getBoundingClientRect();
    popup.style.left = `${rect.left + window.scrollX}px`;
    popup.style.top = `${rect.bottom + window.scrollY + 6}px`;
    document.body.appendChild(popup);

    const res = await LZT.api("userItems", userId, { page: 1 });
    if (!popup) return;
    popup.querySelectorAll(".lztp-trust-popup__row").forEach((n) => n.remove());

    if (!res.ok) {
      popup.appendChild(row("Ошибка", (res.data?.errors || ["нет данных"])[0]));
      return;
    }

    const d = res.data || {};
    const seller = d.seller || d.user || {};
    const total = d.totalItems ?? d.total_items ?? (d.items || []).length;

    popup.appendChild(row("Активных лотов", total ?? "—"));
    if (seller.username) popup.appendChild(row("Ник", seller.username));
    if (seller.sold_items_count != null)
      popup.appendChild(row("Продано", seller.sold_items_count));
    if (seller.restore_percents != null)
      popup.appendChild(row("Возвраты", `${seller.restore_percents}%`));
    if (seller.user_register_date) {
      const years = (Date.now() / 1000 - seller.user_register_date) / 31536000;
      popup.appendChild(row("Возраст аккаунта", `${years.toFixed(1)} лет`));
    }
    if (res.cached) popup.appendChild(row("Данные", "из кэша"));
  }

  function bindLinks() {
    const links = document.querySelectorAll(
      'a[href*="/user/"]:not([data-lztp-trust]), a[href*="members/"]:not([data-lztp-trust])'
    );
    for (const link of links) {
      const userId = userIdFromLink(link);
      if (!userId) continue;
      link.dataset.lztpTrust = "1";

      link.addEventListener("mouseenter", () => {
        clearTimeout(hoverTimer);
        hoverTimer = setTimeout(() => showPopup(link, userId), HOVER_DELAY);
      });
      link.addEventListener("mouseleave", () => {
        clearTimeout(hoverTimer);
        setTimeout(() => {
          if (popup && !popup.matches(":hover")) removePopup();
        }, 300);
      });
    }
  }

  document.addEventListener("click", removePopup);

  LZT.modules.trustLens = {
    init() {
      bindLinks();
    },
    onMutate() {
      bindLinks();
    },
  };
})();
