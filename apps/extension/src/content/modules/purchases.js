// Purchases: быстрые коды на странице купленного лота.
// Кнопки «Код Telegram» и «Steam Guard код» + предупреждение о гарантии.

(() => {
  const LZT = (window.LZTPlus = window.LZTPlus || { modules: {} });
  let injected = false;
  let inFlight = false;

  function codeButton(label, method, itemId, opts = {}) {
    const btn = LZT.el("button", "lztp-btn", label);
    btn.type = "button";
    btn.addEventListener("click", async () => {
      if (opts.warnGuarantee) {
        const ok = confirm(
          "LZT+: это действие может ОТМЕНИТЬ гарантию на лот. Продолжить?"
        );
        if (!ok) return;
      }
      btn.disabled = true;
      btn.textContent = "Получаю…";
      const res = await LZT.api(method, itemId);
      btn.disabled = false;
      btn.textContent = label;

      const container = btn.parentElement;
      container.querySelector(".lztp-code-result")?.remove();

      if (res.ok) {
        const code =
          res.data?.code ?? res.data?.codes?.[0]?.code ?? JSON.stringify(res.data);
        const out = LZT.el("div", "lztp-code-result", String(code));
        out.title = "Нажмите, чтобы скопировать";
        out.addEventListener("click", () => {
          navigator.clipboard.writeText(String(code));
        });
        container.appendChild(out);
      } else {
        alert(`LZT+: не удалось получить код\n${(res.data?.errors || []).join("\n")}`);
      }
    });
    return btn;
  }

  async function injectOnItem() {
    if (injected || inFlight) return;
    const itemId = LZT.itemIdFromHref(location.pathname);
    if (!itemId) return;
    inFlight = true;
    try {
      await doInject(itemId);
    } finally {
      inFlight = false;
    }
  }

  async function doInject(itemId) {

    const me = await LZT.api("me");
    if (!me.ok) return;

    const itemRes = await LZT.api("item", itemId);
    const item = itemRes.ok ? itemRes.data?.item : null;
    // Кнопки показываем только на купленном лоте (покупатель = я)
    const myId = me.data?.user?.user_id;
    const buyerId = item?.buyer?.user_id ?? item?.buyer_user_id;
    if (!item || !myId || String(buyerId) !== String(myId)) return;

    const anchor = document.querySelector("h1") || document.body.firstElementChild;
    if (!anchor || document.querySelector(".lztp-purchase-actions")) return;

    const wrap = LZT.el("div", "lztp-purchase-actions");
    wrap.appendChild(LZT.el("span", "lztp-seller-bar__label", "LZT+ Коды"));
    wrap.appendChild(codeButton("Код Telegram", "telegramCode", itemId));
    wrap.appendChild(
      codeButton("Steam Guard код", "mafileCode", itemId, { warnGuarantee: false })
    );

    anchor.insertAdjacentElement("afterend", wrap);
    injected = true;
  }

  LZT.modules.purchases = {
    init(page) {
      if (page === "item") injectOnItem();
    },
    onMutate(page) {
      if (page === "item") injectOnItem();
    },
  };
})();
