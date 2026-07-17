(() => {
  const root = typeof window !== "undefined" ? window : globalThis;
  const LZT = (root.LZTPlus = root.LZTPlus || {});

  function parseLooseNumber(value) {
    const normalized = String(value ?? "")
      .replace(/\u00a0/g, " ")
      .replace(/[^0-9.,\s]/g, "")
      .replace(/\s+/g, "")
      .replace(",", ".");
    const number = Number(normalized);
    return Number.isFinite(number) && number > 0 ? number : null;
  }

  function numberFromText(text, pattern) {
    const match = pattern.exec(String(text || ""));
    return parseLooseNumber(match?.[1]);
  }

  function linesFromText(text) {
    return String(text || "")
      .replace(/\r/g, "")
      .split(/\n+/)
      .map((line) => line.replace(/\s+/g, " ").trim())
      .filter(Boolean);
  }

  function numberNearLabel(text, labelPattern, unitPattern = null) {
    const lines = linesFromText(text);
    for (let index = 0; index < lines.length; index += 1) {
      const labelMatch = lines[index].match(labelPattern);
      if (!labelMatch) continue;

      const before = lines[index].slice(0, labelMatch.index);
      const after = lines[index].slice((labelMatch.index || 0) + labelMatch[0].length);
      const beforeMatches = [...before.matchAll(/~?\s*([0-9][0-9\s.,]{0,18})/g)];
      const inlineCandidates = [beforeMatches.at(-1)?.[1], after.match(/~?\s*([0-9][0-9\s.,]{0,18})/)?.[1]];
      for (const raw of inlineCandidates) {
        if (!raw) continue;
        if (unitPattern && !unitPattern.test(lines[index])) continue;
        const value = parseLooseNumber(raw);
        if (value) return value;
      }

      const adjacent = (unitPattern
        ? [lines[index - 1], lines[index + 1], lines[index - 2], lines[index + 2]]
        : [lines[index + 1], lines[index - 1], lines[index + 2], lines[index - 2]]
      ).filter(Boolean);
      for (const candidate of adjacent) {
        if (unitPattern && !unitPattern.test(candidate)) continue;
        if (!unitPattern && /(?:₽|\$|€|руб)/i.test(candidate)) continue;
        const value = parseLooseNumber(candidate.match(/~?\s*([0-9][0-9\s.,]{0,18})/)?.[1]);
        if (value) return value;
      }
    }
    return null;
  }

  function extractDiscord(title, bodyText) {
    const signals = {};
    const source = `${title}\n${bodyText}`;
    const months = numberFromText(source, /(\d+)\s*(?:months?|мес(?:яц(?:а|ев)?)?)/i);
    const boosts = numberFromText(source, /(?:\+\s*)?(\d+)\s*boost/i);
    const friends = numberNearLabel(source, /друз(?:ья|ей)|friends?/i);
    const servers = numberNearLabel(source, /сервер(?:ов|а)?|servers?/i);
    if (/nitro/i.test(source)) signals.discord_nitro = true;
    if (months) {
      signals.discord_nitro_months = months;
      signals.subscription_months = months;
    }
    if (boosts) signals.discord_boosts_count = boosts;
    if (friends) signals.discord_friends_count = friends;
    if (servers) signals.discord_servers_count = servers;
    return signals;
  }

  function extractTikTok(title, bodyText) {
    const source = `${title}\n${bodyText}`;
    const signals = {};
    const followers = numberFromText(source, /([0-9][0-9\s.,]{0,12})\s*\+?\s*(?:подписчик(?:ов|а)?|followers?)/i) ||
      numberNearLabel(source, /подписчик(?:ов|а)?|followers?/i);
    const following = numberNearLabel(source, /подписк(?:и|ок)|following/i);
    const likes = numberNearLabel(source, /лайк(?:ов|а)?|likes?/i);
    const videos = numberNearLabel(source, /видео|videos?/i);
    if (followers) signals.tiktok_followers_count = followers;
    if (following) signals.tiktok_following_count = following;
    if (likes) signals.tiktok_likes_count = likes;
    if (videos) signals.tiktok_videos_count = videos;
    if (/стрим|stream|live/i.test(source)) signals.tiktok_stream = true;
    return signals;
  }

  function extractSupercell(title, bodyText) {
    const source = `${title}\n${bodyText}`;
    const signals = {};
    const brawlers = numberFromText(source, /(\d+)\s*бравлер/i);
    const gems = numberFromText(source, /(\d+)\s*(?:гем(?:ов|а)?|gems?)/i) || numberNearLabel(source, /гем(?:ов|а)?|gems?/i);
    const doublePrime = numberFromText(source, /(\d+)\s*двойн(?:ых|ого)?\s+прайм/i);
    const registerYear = numberFromText(source, /((?:19|20)\d{2})\s*(?:год|г\.)?\s*регистрац/i);
    if (brawlers) {
      signals.brawl_stars_brawlers_count = brawlers;
      if (/бравлер[^|\n]{0,35}макс\s*сил/i.test(source)) signals.brawl_stars_max_power_brawlers_count = brawlers;
    }
    if (gems) {
      signals.supercell_gems = gems;
      signals.brawl_stars_gems = gems;
    }
    if (doublePrime) signals.brawl_stars_double_prime_count = doublePrime;
    if (registerYear) signals.supercell_register_year = registerYear;
    return signals;
  }

  function extractRoblox(title, bodyText) {
    const source = `${title}\n${bodyText}`;
    const signals = {};
    const donate = numberFromText(source, /all\s*time\s*donate\s*[:=]\s*([0-9][0-9\s.,]{0,18})/i);
    const balance = numberNearLabel(source, /^(?:робукс|robux)$/i, /robux|робукс/i);
    const inventory = numberNearLabel(source, /стоимость\s+инвентаря/i, /robux|робукс/i);
    const rap = numberNearLabel(source, /rap\s+(?:лимитированных|limited)/i, /robux|робукс/i);
    const gamepasses = numberNearLabel(source, /геймпасс|gamepass/i, /robux|робукс/i);
    const offsale = numberFromText(source, /([0-9][0-9\s.,]{0,12})\s*offsale\s+вещ/i) || numberNearLabel(source, /offsale\s+вещ/i);
    if (donate) signals.roblox_all_time_donate = donate;
    if (balance) signals.roblox_robux = balance;
    if (inventory) {
      signals.roblox_inventory_value_robux = inventory;
      signals.roblox_inventory_value = inventory;
    }
    if (rap) signals.roblox_rap = rap;
    if (gamepasses) signals.roblox_gamepasses_value_robux = gamepasses;
    if (offsale) signals.roblox_offsale_count = offsale;
    return signals;
  }

  function extractValorant(title, bodyText) {
    const source = `${title}\n${bodyText}`;
    const signals = {};
    const inventory = numberFromText(source, /~?\s*([0-9][0-9\s.,]{2,18})\s*VP\b/i);
    const skins = numberFromText(source, /(\d+)\s*скин(?:ов|а)?/i);
    const knives = numberFromText(source, /(\d+)\s*нож(?:ей|а)?/i);
    const level = numberNearLabel(source, /уровень\s+аккаунта|account\s+level/i);
    if (inventory) signals.riot_valorant_inventory_value = inventory;
    if (skins) signals.riot_valorant_skin_count = skins;
    if (knives) signals.riot_valorant_knife_count = knives;
    if (level) signals.riot_valorant_level = level;
    return signals;
  }

  function extract(category, title = "", bodyText = "") {
    switch (String(category || "").toLowerCase()) {
      case "discord": return extractDiscord(title, bodyText);
      case "tiktok": return extractTikTok(title, bodyText);
      case "supercell": return extractSupercell(title, bodyText);
      case "roblox": return extractRoblox(title, bodyText);
      case "valorant": return extractValorant(title, bodyText);
      default: return {};
    }
  }

  LZT.pageSignals = { extract, parseLooseNumber, numberNearLabel };
})();
