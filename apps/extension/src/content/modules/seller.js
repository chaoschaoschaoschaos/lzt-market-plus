// Seller Dashboard: панель быстрых действий на странице СВОЕГО лота
// (bump, закрепление). Свои лоты определяем по /me (кэшируется).

(() => {
  const LZT = (window.LZTPlus = window.LZTPlus || { modules: {} });
  let myUserId = null;
  let injected = false;
  let inFlight = false;

  async function loadMe() {
    if (myUserId !== null) return myUserId;
    const res = await LZT.api("me");
    myUserId = res.ok ? res.data?.user?.user_id ?? false : false;
    return myUserId;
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

    const me = await loadMe();
    if (!me) return;

    const itemRes = await LZT.api("item", itemId);
    const item = itemRes.ok ? itemRes.data?.item : null;
    if (!item || String(item.seller?.user_id ?? item.user_id) !== String(me)) return;

    const anchor = document.querySelector("h1") || document.body.firstElementChild;
    if (!anchor || document.querySelector(".lztp-seller-bar")) return;

    const bar = LZT.el("div", "lztp-seller-bar");
    bar.appendChild(LZT.el("span", "lztp-seller-bar__label", "LZT+ Продавец"));

    const bumpBtn = LZT.el("button", "lztp-btn lztp-btn--primary", "Поднять лот");
    bumpBtn.type = "button";
    bumpBtn.addEventListener("click", async () => {
      bumpBtn.disabled = true;
      bumpBtn.textContent = "Поднимаю…";
      const res = await LZT.api("bump", itemId);
      bumpBtn.disabled = false;
      if (res.ok) {
        bumpBtn.textContent = "Поднят";
      } else {
        bumpBtn.textContent = "Поднять лот";
        alert(`LZT+: не удалось поднять лот\n${(res.data?.errors || []).join("\n")}`);
      }
    });
    bar.appendChild(bumpBtn);

    const stickBtn = LZT.el("button", "lztp-btn", "Закрепить");
    stickBtn.type = "button";
    stickBtn.addEventListener("click", async () => {
      stickBtn.disabled = true;
      const res = await LZT.api("stick", itemId);
      stickBtn.disabled = false;
      stickBtn.textContent = res.ok ? "Закреплён" : "Закрепить";
      if (!res.ok) {
        alert(`LZT+: ошибка закрепления\n${(res.data?.errors || []).join("\n")}`);
      }
    });
    bar.appendChild(stickBtn);

    anchor.insertAdjacentElement("afterend", bar);
    injected = true;
  }

  LZT.modules.seller = {
    init(page) {
      if (page === "item") injectOnItem();
    },
    onMutate(page) {
      if (page === "item") injectOnItem();
    },
  };
})();
