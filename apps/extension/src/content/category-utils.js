// Category intelligence shared by content modules.
// The page contains marketplace-wide Steam buttons/icons, so category detection
// must never scan the whole document body. Only structured API fields,
// breadcrumbs/category links and the listing title are considered.
(() => {
  const LZT = (window.LZTPlus = window.LZTPlus || { modules: {} });

  const PROFILES = {
    steam: { label: "Steam", comparison: "Steam-лоты", valueTitle: "Игры и инвентарь" },
    telegram: { label: "Telegram", comparison: "Telegram-лоты", valueTitle: "Premium, подарки и активность" },
    fortnite: { label: "Fortnite", comparison: "Fortnite-лоты", valueTitle: "Скины и прогресс Fortnite" },
    riot: { label: "Riot", comparison: "Riot-лоты", valueTitle: "Игры и прогресс Riot" },
    valorant: { label: "Valorant", comparison: "Valorant-лоты", valueTitle: "Скины и ранг Valorant" },
    "league-of-legends": { label: "League of Legends", comparison: "LoL-лоты", valueTitle: "Скины, чемпионы и ранг" },
    ea: { label: "EA / Origin", comparison: "EA / Origin-лоты", valueTitle: "Игры и прогресс EA" },
    ubisoft: { label: "Ubisoft", comparison: "Ubisoft-лоты", valueTitle: "Игры и прогресс Ubisoft" },
    minecraft: { label: "Minecraft", comparison: "Minecraft-лоты", valueTitle: "Лицензия, ранги и косметика" },
    supercell: { label: "Supercell", comparison: "Supercell-лоты", valueTitle: "Прогресс в играх Supercell" },
    roblox: { label: "Roblox", comparison: "Roblox-лоты", valueTitle: "Robux, limited-предметы и прогресс" },
    "world-of-tanks": { label: "World of Tanks", comparison: "World of Tanks-лоты", valueTitle: "Техника, золото и статистика" },
    "wot-blitz": { label: "WoT Blitz", comparison: "WoT Blitz-лоты", valueTitle: "Техника, золото и статистика" },
    "epic-games": { label: "Epic Games", comparison: "Epic Games-лоты", valueTitle: "Игры и привязки Epic Games" },
    discord: { label: "Discord", comparison: "Discord-лоты", valueTitle: "Возраст, Nitro и активность" },
    tiktok: { label: "TikTok", comparison: "TikTok-лоты", valueTitle: "Аудитория и активность TikTok" },
    instagram: { label: "Instagram", comparison: "Instagram-лоты", valueTitle: "Аудитория и активность Instagram" },
    battlenet: { label: "Battle.net", comparison: "Battle.net-лоты", valueTitle: "Игры и прогресс Battle.net" },
    gifts: { label: "Подарки и ключи", comparison: "похожие подарки и ключи", valueTitle: "Номинал и условия активации" },
    hytale: { label: "Hytale", comparison: "Hytale-лоты", valueTitle: "Доступ и комплект Hytale" },
    llms: { label: "AI-сервисы", comparison: "лоты AI-сервисов", valueTitle: "Тариф и срок подписки" },
    mihoyo: { label: "HoYoverse", comparison: "HoYoverse-лоты", valueTitle: "Персонажи, оружие и прогресс" },
    rockstar: { label: "Rockstar / Social Club", comparison: "Rockstar-лоты", valueTitle: "Игры, валюта и прогресс" },
    tarkov: { label: "Escape from Tarkov", comparison: "Tarkov-лоты", valueTitle: "Издание и прогресс Tarkov" },
    vpn: { label: "VPN", comparison: "VPN-подписки", valueTitle: "Тариф и оставшийся срок" },
    warface: { label: "Warface", comparison: "Warface-лоты", valueTitle: "Оружие, ранг и прогресс" },
    other: { label: "Другая категория", comparison: "лоты той же категории", valueTitle: "Характеристики товара" },
  };

  const ALIASES = {
    steam: "steam", telegram: "telegram", fortnite: "fortnite", riot: "riot",
    valorant: "valorant", lol: "league-of-legends", leagueoflegends: "league-of-legends",
    "league-of-legends": "league-of-legends", ea: "ea", origin: "ea", "ea-origin": "ea",
    ubisoft: "ubisoft", uplay: "ubisoft", minecraft: "minecraft", supercell: "supercell",
    roblox: "roblox", wot: "world-of-tanks", "world-of-tanks": "world-of-tanks",
    wotblitz: "wot-blitz", "wot-blitz": "wot-blitz", epic: "epic-games",
    epicgames: "epic-games", "epic-games": "epic-games", discord: "discord",
    tiktok: "tiktok", instagram: "instagram", battlenet: "battlenet", "battle-net": "battlenet",
    gifts: "gifts", gift: "gifts", hytale: "hytale", llms: "llms", llm: "llms",
    mihoyo: "mihoyo", hoyoverse: "mihoyo", genshin: "mihoyo", rockstar: "rockstar",
    socialclub: "rockstar", "social-club": "rockstar", tarkov: "tarkov", vpn: "vpn",
    warface: "warface", other: "other",
  };

  const TEXT_RULES = [
    ["wot-blitz", /\b(?:wot\s*blitz|world\s+of\s+tanks\s+blitz|танки\s+блиц)\b/i],
    ["world-of-tanks", /\b(?:world\s+of\s+tanks|wot|мир\s+танков)\b/i],
    ["league-of-legends", /\b(?:league\s+of\s+legends|lol\s+account|лига\s+легенд)\b/i],
    ["valorant", /\b(?:valorant|валорант)\b/i],
    ["epic-games", /\b(?:epic\s*games|эпик\s*геймс)\b/i],
    ["battlenet", /\b(?:battle\.?net|battlenet|батлнет)\b/i],
    ["rockstar", /\b(?:rockstar|social\s*club|gta\s*(?:5|v|online))\b/i],
    ["mihoyo", /\b(?:mihoyo|hoyoverse|genshin|геншин|honkai)\b/i],
    ["supercell", /\b(?:supercell|brawl\s*stars|clash\s*(?:of\s*clans|royale))\b/i],
    ["fortnite", /\b(?:fortnite|фортнайт)\b/i],
    ["telegram", /\b(?:telegram|телеграм)\b/i],
    ["discord", /\b(?:discord|дискорд)\b/i],
    ["tiktok", /\b(?:tiktok|тик\s*ток|тикток)\b/i],
    ["instagram", /\b(?:instagram|инстаграм)\b/i],
    ["roblox", /\b(?:roblox|роблокс)\b/i],
    ["minecraft", /\b(?:minecraft|майнкрафт)\b/i],
    ["ubisoft", /\b(?:ubisoft|uplay|юбисофт)\b/i],
    ["ea", /\b(?:ea\s*app|electronic\s+arts|origin\s+account|ориджин)\b/i],
    ["tarkov", /\b(?:escape\s+from\s+tarkov|tarkov|тарков)\b/i],
    ["warface", /\b(?:warface|варфейс)\b/i],
    ["steam", /\b(?:steam|стим)\b/i],
    ["vpn", /\b(?:vpn|впн)\b/i],
    ["hytale", /\b(?:hytale)\b/i],
    ["llms", /\b(?:chatgpt|openai|claude|gemini|midjourney|ai[-\s]?сервис)\b/i],
    ["gifts", /\b(?:gift\s*card|подарочн(?:ая|ый)\s+карт|ключ\s+активац|подарок)\b/i],
  ];

  function slug(value) {
    return String(value || "")
      .trim().toLowerCase()
      .replace(/&/g, "and")
      .replace(/[^a-z0-9а-яё]+/gi, "-")
      .replace(/^-+|-+$/g, "");
  }

  function normalize(value) {
    const raw = slug(value);
    if (!raw) return null;
    if (ALIASES[raw]) return ALIASES[raw];
    const compact = raw.replace(/-/g, "");
    if (ALIASES[compact]) return ALIASES[compact];
    return PROFILES[raw] ? raw : fromText(value);
  }

  function fromText(value) {
    const text = String(value || "").trim();
    if (!text) return null;
    for (const [category, pattern] of TEXT_RULES) {
      if (pattern.test(text)) return category;
    }
    return null;
  }

  function unwrapCategoryValue(value) {
    if (typeof value === "string" || typeof value === "number") return String(value);
    if (!value || typeof value !== "object") return "";
    return String(value.slug || value.name || value.title || value.path || value.category || "");
  }

  function hasSignal(item, prefixes) {
    return Object.entries(item).some(([key, value]) => {
      if (!prefixes.some((prefix) => key.toLowerCase().startsWith(prefix))) return false;
      if (value == null || value === "" || value === false || value === 0 || value === "0") return false;
      if (Array.isArray(value)) return value.length > 0;
      if (typeof value === "object") return Object.keys(value).length > 0;
      return true;
    });
  }

  function fromApiItem(item) {
    if (!item || typeof item !== "object") return null;
    const candidates = [
      item.category_slug, item.categorySlug, item.category_path, item.categoryPath,
      item.category_title, item.categoryTitle, item.category_name, item.categoryName,
      item.category, item.type, item.service, item.game,
    ];
    for (const candidate of candidates) {
      const category = normalize(unwrapCategoryValue(candidate));
      if (category) return category;
    }

    const signalRules = [
      ["valorant", ["riot_valorant_", "valorant_"]],
      ["league-of-legends", ["riot_lol_", "lol_"]],
      ["telegram", ["telegram_"]],
      ["fortnite", ["fortnite_"]],
      ["wot-blitz", ["wot_blitz_"]],
      ["world-of-tanks", ["world_of_tanks_", "wot_"]],
      ["epic-games", ["epic_"]],
      ["battlenet", ["battlenet_", "battle_net_"]],
      ["minecraft", ["minecraft_"]],
      ["supercell", ["supercell_", "brawl_stars_", "clash_of_clans_", "clash_royale_"]],
      ["roblox", ["roblox_"]],
      ["discord", ["discord_"]],
      ["instagram", ["instagram_"]],
      ["tiktok", ["tiktok_"]],
      ["mihoyo", ["mihoyo_", "genshin_", "honkai_"]],
      ["rockstar", ["rockstar_", "gta_"]],
      ["tarkov", ["tarkov_"]],
      ["warface", ["warface_"]],
      ["ubisoft", ["ubisoft_", "uplay_"]],
      ["ea", ["ea_", "origin_"]],
      ["steam", ["steam_"]],
    ];
    for (const [category, prefixes] of signalRules) {
      if (hasSignal(item, prefixes)) return category;
    }
    return null;
  }

  function safeText(node) {
    return String(node?.innerText || node?.textContent || "").replace(/\s+/g, " ").trim();
  }

  function fromPage(doc = document, locationLike = location) {
    const structuredSelectors = [
      'nav[aria-label*="breadcrumb" i]', '.breadcrumb', '[class*="breadcrumb" i]',
      '[class*="categoryTitle" i]', '[class*="category-name" i]',
      'meta[property="og:title"]', 'meta[name="twitter:title"]',
    ];
    for (const selector of structuredSelectors) {
      for (const node of Array.from(doc.querySelectorAll?.(selector) || [])) {
        const value = node.getAttribute?.("content") || safeText(node);
        const category = fromText(value);
        if (category) return category;
      }
    }

    // Do not scan arbitrary links: marketplace-wide service buttons can mention
    // Steam on every category. Structured breadcrumb/category containers above
    // are the only trusted navigation source.

    const title = safeText(doc.querySelector?.("h1")) || String(doc.title || "");
    return fromText(`${locationLike?.pathname || ""} ${title}`);
  }

  function profile(category) {
    const normalized = normalize(category) || "other";
    return { key: normalized, ...(PROFILES[normalized] || PROFILES.other) };
  }

  LZT.categoryIntel = { PROFILES, normalize, fromText, fromApiItem, fromPage, profile };
})();
