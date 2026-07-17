// Price Intelligence: бейджи выгодности на странице лота.
// На листингах не запрашиваем цены массово (rate limit 20/мин),
// анализ выполняется для открытого лота — там это честно и быстро.

(() => {
  const LZT = (window.LZTPlus = window.LZTPlus || { modules: {} });
  const processed = new Set();
  const inFlight = new Set();
  const failedAttempts = new Map();
  const RETRY_AFTER_MS = 5000;

  function verdictMeta(verdict, deltaPercent) {
    if (verdict === "underpriced") {
      return {
        cls: "lztp-price-intel--good",
        badgeCls: "lztp-badge--good",
        label: "Очень выгодная цена",
        summary: "Лот заметно дешевле большинства похожих предложений.",
      };
    }
    if (verdict === "cheap") {
      return {
        cls: "lztp-price-intel--good",
        badgeCls: "lztp-badge--good",
        label: "Цена ниже рынка",
        summary: "Лот дешевле обычной цены похожих предложений.",
      };
    }
    if (verdict === "overpriced") {
      return {
        cls: "lztp-price-intel--bad",
        badgeCls: "lztp-badge--bad",
        label: "Цена выше рынка",
        summary: "Лот дороже обычной цены похожих предложений.",
      };
    }
    if (verdict === "very_overpriced") {
      return {
        cls: "lztp-price-intel--bad",
        badgeCls: "lztp-badge--bad",
        label: "Цена сильно выше рынка",
        summary: "Лот заметно дороже большинства похожих предложений.",
      };
    }
    if (!verdict && Number.isFinite(deltaPercent)) {
      if (deltaPercent <= -25) {
        return {
          cls: "lztp-price-intel--good",
          badgeCls: "lztp-badge--good",
          label: "Цена ниже рынка",
          summary: "Лот дешевле обычной цены похожих предложений.",
        };
      }
      if (deltaPercent >= 25) {
        return {
          cls: "lztp-price-intel--bad",
          badgeCls: "lztp-badge--bad",
          label: "Цена выше рынка",
          summary: "Лот дороже обычной цены похожих предложений.",
        };
      }
    }
    return {
      cls: "lztp-price-intel--neutral",
      badgeCls: "lztp-badge--neutral",
      label: "Нормальная цена",
      summary: "Цена находится в обычном диапазоне для похожих предложений.",
    };
  }

  function formatDeltaForUser(deltaPercent) {
    if (!Number.isFinite(deltaPercent)) return "Недостаточно данных";
    const rounded = Math.abs(Math.round(deltaPercent));
    if (rounded <= 5) return "Почти совпадает с оценкой";
    return deltaPercent > 0
      ? `На ${rounded}% выше оценки`
      : `На ${rounded}% ниже оценки`;
  }

  function categoryProfile(category) {
    return LZT.categoryIntel?.profile(category) || {
      key: category || "other",
      label: "Категория товара",
      comparison: "лоты той же категории",
      valueTitle: "Характеристики товара",
    };
  }

  function firstFinite(features, keys) {
    for (const key of keys) {
      const value = Number(features?.[key]);
      if (Number.isFinite(value) && value > 0) return value;
    }
    return 0;
  }

  function joinParts(parts) {
    return parts.filter(Boolean).join(" ");
  }

  function formatCount(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return "";
    return Math.round(number).toLocaleString("ru-RU");
  }

  function extractDisplayAmount(text, patterns) {
    const source = String(text || "");
    for (const pattern of patterns) {
      const match = source.match(pattern);
      if (match?.[1]) return match[1].replace(/\s+/g, " ").trim();
    }
    return "";
  }

  function readVirtualCurrency(value, unit, title, patterns = []) {
    const fromTitle = extractDisplayAmount(title, patterns);
    if (fromTitle) return fromTitle;
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) return "";
    return `${Math.round(number).toLocaleString("ru-RU")} ${unit}`;
  }

  function titleContains(text, pattern) {
    return pattern.test(String(text || ""));
  }

  function virtualCurrencyValuationCopy(features) {
    const replacementUsd = Number(features?.virtual_currency_replacement_usd);
    const low = Number(features?.virtual_currency_resale_low_rub);
    const median = Number(features?.virtual_currency_resale_median_rub);
    const high = Number(features?.virtual_currency_resale_high_rub);
    if (![replacementUsd, low, median, high].every((value) => Number.isFinite(value) && value > 0)) return "";

    return `Примерная стоимость такого пополнения — ~$${Math.round(replacementUsd).toLocaleString("ru-RU")}. Для цены аккаунта учитывается только часть этой суммы: ориентировочный вклад ${LZT.formatPrice(low)}–${LZT.formatPrice(high)}, основной ориентир ${LZT.formatPrice(median)}.`;
  }

  function categoryValueValuationCopy(features, replacementLabel = "Исходная стоимость") {
    const replacementUsd = Number(features?.category_value_replacement_usd);
    const low = Number(features?.category_value_resale_low_rub);
    const median = Number(features?.category_value_resale_median_rub);
    const high = Number(features?.category_value_resale_high_rub);
    if (![low, median, high].every((value) => Number.isFinite(value) && value > 0)) return "";
    const replacementText = Number.isFinite(replacementUsd) && replacementUsd > 0
      ? `${replacementLabel}: около $${Math.round(replacementUsd).toLocaleString("ru-RU")}. `
      : "";
    return `${replacementText}Ориентировочный вклад в цену аккаунта: ${LZT.formatPrice(low)}–${LZT.formatPrice(high)}, основной ориентир ${LZT.formatPrice(median)}.`;
  }

  function pageActivityHint() {
    const text = String(document.body?.innerText || "");
    const match = text.match(/(?:последн(?:яя|ей)\s+активност[ьи]|last\s+activity)[^:]*[:\-]?\s*(сегодня|вчера|[0-9]{1,2}\s+[а-яё]+(?:\s+[0-9]{4})?)/i);
    if (!match?.[1]) return "";
    return match[1].trim().toLowerCase();
  }

  function buildAccountWarnings(category, item, features, evaluation) {
    const warnings = [];
    const title = features?.title || document.querySelector("h1")?.innerText || "";
    const sellerTrust = Number(item?.sellerTrust);
    const restorePercents = Number(item?.riskFlags?.seller_restore_percents);
    const accountAgeDays = Number(item?.accountAgeDays);
    const activityGap = Number(item?.lastActivityGapDays ?? item?.last_activity_gap_days ?? features?.last_activity_gap_days);
    const activityHint = pageActivityHint();

    if (activityHint) {
      warnings.push(`Последняя активность в данных лота: ${activityHint}.`);
    } else if (Number.isFinite(activityGap) && activityGap >= 0) {
      if (activityGap <= 1) warnings.push("Последняя активность была совсем недавно.");
      else if (activityGap <= 7) warnings.push(`Последняя активность была около ${Math.round(activityGap)} дн. назад.`);
    }

    if (category === "steam" && titleContains(title, /без\s+прайм|no\s+prime/i)) {
      warnings.push("У CS2 нет Prime-статуса.");
    }
    if (category === "valorant" && titleContains(title, /\bga\b/i)) {
      warnings.push("Тип доступа указан как GA — проверь, подходит ли он тебе.");
    }
    if (Number.isFinite(accountAgeDays) && accountAgeDays > 0 && accountAgeDays <= 30) {
      warnings.push(`Аккаунт довольно свежий: около ${Math.round(accountAgeDays)} дн.`);
    }
    if (Number.isFinite(restorePercents) && restorePercents >= 10) {
      warnings.push(`У продавца заметный процент восстановлений: ${Math.round(restorePercents)}%.`);
    }
    if (Number.isFinite(sellerTrust) && sellerTrust > 0 && sellerTrust < 0.35) {
      warnings.push("Продавец выглядит слабее среднего по истории продаж и отзывам.");
    }
    if (!item?.guarantee) {
      warnings.push("Длительная гарантия не указана — проверь условия продавца вручную.");
    }

    if (!warnings.length) {
      warnings.push("Явных красных флагов не видно, но всё равно проверь привязки, регион, доступ к почте и условия восстановления.");
    }

    return warnings.slice(0, 4);
  }

  function categoryValueCopy(category, features, contentValue) {
    const profile = categoryProfile(category);
    const count = (keys) => Math.round(firstFinite(features, keys));
    const money = (keys) => firstFinite(features, keys);

    if (category === "telegram") {
      const premium = Boolean(features.telegram_premium);
      const gifts = count(["telegram_gifts_stars"]);
      const stars = count(["telegram_stars_count"]);
      const activity = count(["telegram_activity_score"]);
      return {
        title: profile.valueTitle,
        text: joinParts([
          premium ? "Есть Telegram Premium." : "Telegram Premium не указан.",
          gifts || stars ? `Подарки и звёзды: ${gifts + stars}.` : "Подарки и звёзды не указаны.",
          activity ? `Активность аккаунта: ${activity} связанных чатов, каналов и контактов.` : "Заметная активность аккаунта не обнаружена.",
        ]),
      };
    }

    if (category === "valorant") {
      const inventory = money(["riot_valorant_inventory_value", "valorant_inventory_value"]);
      const skins = count(["riot_valorant_skin_count", "valorant_skin_count"]);
      const knives = count(["riot_valorant_knife_count", "valorant_knife_count"]);
      const level = count(["riot_valorant_level", "valorant_level"]);
      const rank = String(features.riot_valorant_rank || features.valorant_rank || "").trim();
      const inventoryText = readVirtualCurrency(
        inventory,
        "VP",
        features.title,
        [/((?:~\s*)?[0-9][0-9\s.,]{0,18}\s*VP)\b/i]
      );
      const valuationText = virtualCurrencyValuationCopy(features);
      return {
        title: profile.valueTitle,
        text: joinParts([
          inventoryText ? `Заявленная стоимость инвентаря: ${inventoryText}.` : "Стоимость инвентаря в лоте не указана.",
          skins || knives ? `Скинов: ${formatCount(skins)}, ножей: ${formatCount(knives)}.` : "Количество скинов и ножей не указано.",
          level ? `Уровень аккаунта: ${formatCount(level)}.` : "",
          rank ? `Текущий ранг: ${rank}.` : "",
          valuationText,
          "Мы учитываем размер коллекции, редкие предметы и уровень аккаунта.",
        ]),
      };
    }

    if (category === "league-of-legends") {
      const skins = count(["riot_lol_skin_count", "lol_skin_count"]);
      const champions = count(["riot_lol_champion_count", "lol_champion_count"]);
      const level = count(["riot_lol_level", "lol_level"]);
      const rp = count(["riot_lol_wallet_riot", "lol_wallet_riot"]);
      const valuationText = virtualCurrencyValuationCopy(features);
      return {
        title: profile.valueTitle,
        text: joinParts([
          skins || champions ? `Скинов: ${formatCount(skins)}, чемпионов: ${formatCount(champions)}.` : "Скины и чемпионы в данных лота не указаны.",
          level ? `Уровень аккаунта: ${formatCount(level)}.` : "",
          features.riot_lol_rank ? `Ранг: ${features.riot_lol_rank}.` : "",
          rp ? `Баланс: ${formatCount(rp)} RP.` : "",
          valuationText,
          "Мы учитываем коллекцию, баланс RP, ранг и уровень аккаунта.",
        ]),
      };
    }

    if (category === "fortnite") {
      const skins = count(["fortnite_skin_count", "fortnite_outfit_count", "fortnite_skins_count"]);
      const level = count(["fortnite_level", "fortnite_account_level"]);
      const vbucks = count(["fortnite_vbucks", "fortnite_balance"]);
      const vbucksText = readVirtualCurrency(vbucks, "V-Bucks", features.title, [/((?:~\s*)?[0-9][0-9\s.,]{0,18}\s*V-?Bucks?)\b/i]);
      const valuationText = virtualCurrencyValuationCopy(features);
      return {
        title: profile.valueTitle,
        text: joinParts([
          skins ? `Скинов и косметики: ${formatCount(skins)}.` : "Количество скинов не указано.",
          level ? `Уровень аккаунта: ${formatCount(level)}.` : "",
          vbucksText ? `Баланс: ${vbucksText}.` : "",
          valuationText,
          "Мы учитываем скины, баланс и уровень аккаунта.",
        ]),
      };
    }

    if (category === "roblox") {
      const balance = count(["roblox_robux", "roblox_balance"]);
      const inventory = count(["roblox_inventory_value_robux", "roblox_inventory_value"]);
      const rap = count(["roblox_rap"]);
      const gamepasses = count(["roblox_gamepasses_value_robux", "roblox_gamepasses_value"]);
      const donate = count(["roblox_all_time_donate", "roblox_alltimedonate"]);
      const offsale = count(["roblox_offsale_count"]);
      const valuationText = categoryValueValuationCopy(features, "Суммарный номинал контента");
      return {
        title: "Инвентарь и прогресс Roblox",
        text: joinParts([
          inventory ? `Стоимость инвентаря: ~${formatCount(inventory)} Robux.` : "Стоимость инвентаря не указана.",
          gamepasses ? `Геймпассы: ${formatCount(gamepasses)} Robux.` : "",
          rap ? `RAP limited-предметов: ~${formatCount(rap)} Robux.` : "",
          balance ? `Баланс: ${formatCount(balance)} Robux.` : "",
          donate ? `AllTimeDonate: ${formatCount(donate)} Robux — это история трат, а не текущий баланс.` : "",
          offsale ? `Offsale-вещей: ${formatCount(offsale)}.` : "",
          valuationText,
        ]),
      };
    }

    if (category === "discord") {
      const months = count(["discord_nitro_months", "subscription_months", "months_left", "remaining_months"]);
      const boosts = count(["discord_boosts_count"]);
      const friends = count(["discord_friends_count", "friends_count"]);
      const servers = count(["discord_servers_count"]);
      const valuationText = categoryValueValuationCopy(features, "Обычная стоимость подписки");
      return {
        title: "Nitro и параметры Discord",
        text: joinParts([
          features.discord_nitro || months ? `Nitro Full: ${months ? `${formatCount(months)} мес.` : "активен"}` : "Nitro не указан.",
          boosts ? `Бустов: ${formatCount(boosts)}.` : "",
          friends ? `Друзей: ${formatCount(friends)}.` : "",
          servers ? `Серверов: ${formatCount(servers)}.` : "",
          valuationText,
        ]),
      };
    }

    if (category === "tiktok") {
      const followers = count(["tiktok_followers_count", "tiktok_followers", "followers_count"]);
      const following = count(["tiktok_following_count"]);
      const likes = count(["tiktok_likes_count"]);
      const videos = count(["tiktok_videos_count"]);
      const valuationText = categoryValueValuationCopy(features, "Ориентир стоимости аудитории");
      return {
        title: "Аудитория и активность TikTok",
        text: joinParts([
          followers ? `Подписчиков: ${formatCount(followers)}+.` : "Количество подписчиков не найдено.",
          following ? `Подписок: ${formatCount(following)}.` : "",
          likes ? `Лайков: ${formatCount(likes)}.` : "",
          videos ? `Видео: ${formatCount(videos)}.` : "",
          features.tiktok_stream ? "В лоте заявлена возможность стримов." : "",
          valuationText,
        ]),
      };
    }

    if (category === "instagram") {
      const followers = count(["instagram_followers_count", "instagram_followers", "followers_count"]);
      const following = count(["instagram_following_count"]);
      const posts = count(["instagram_posts_count"]);
      return {
        title: "Аудитория Instagram",
        text: joinParts([
          followers ? `Подписчиков: ${formatCount(followers)}.` : "Количество подписчиков не указано.",
          following ? `Подписок: ${formatCount(following)}.` : "",
          posts ? `Публикаций: ${formatCount(posts)}.` : "",
        ]),
      };
    }

    if (category === "supercell") {
      const brawlers = count(["brawl_stars_brawlers_count"]);
      const maxPower = count(["brawl_stars_max_power_brawlers_count"]);
      const gems = count(["supercell_gems", "brawl_stars_gems"]);
      const doublePrime = count(["brawl_stars_double_prime_count"]);
      const year = count(["supercell_register_year"]);
      const details = features.category_value_details || {};
      const gemUsd = Number(details.gemReplacementUsd);
      const valuationText = categoryValueValuationCopy(features, "Примерная стоимость прогресса и валюты");
      return {
        title: "Прогресс Brawl Stars",
        text: joinParts([
          brawlers ? `Бравлеров: ${formatCount(brawlers)}${maxPower ? `, максимальной силы: ${formatCount(maxPower)}` : ""}.` : "Количество бравлеров не найдено.",
          gems ? `Гемов: ${formatCount(gems)}${Number.isFinite(gemUsd) && gemUsd > 0 ? ` — примерно $${Math.round(gemUsd)}` : ""}.` : "",
          doublePrime ? `Двойных праймов: ${formatCount(doublePrime)}.` : "",
          year ? `Регистрация: ${formatCount(year)} год.` : "",
          valuationText,
        ]),
      };
    }

    if (["vpn", "llms", "gifts", "hytale"].includes(category)) {
      const months = count(["subscription_months", "months_left", "remaining_months", "duration_months"]);
      const balance = money(["balance", "nominal", "face_value", "subscription_value"]);
      return {
        title: profile.valueTitle,
        text: joinParts([
          months ? `Оставшийся срок: около ${months} мес.` : "Оставшийся срок в структурированных данных не указан.",
          balance ? `Указанный номинал/баланс: ${LZT.formatPrice(balance)}.` : "",
        ]),
      };
    }

    const games = count(["games_count", "game_count", `${String(category).replace(/-/g, "_")}_game_count`]);
    const inventory = money(["inventory_value", "account_value", "content_value", `${String(category).replace(/-/g, "_")}_inventory_value`]);
    const valuationText = virtualCurrencyValuationCopy(features);
    return {
      title: profile.valueTitle,
      text: joinParts([
        games ? `Игр или основных объектов: ${formatCount(games)}.` : "Количество игр или основных объектов не указано.",
        inventory ? `Заявленная стоимость контента: ${LZT.formatPrice(inventory)}.` : contentValue > 0 ? `Учтён дополнительный контент примерно на ${LZT.formatPrice(contentValue)}.` : "Дополнительная стоимость контента не найдена.",
        valuationText,
      ]),
    };
  }

  function formatError(res, fallback) {
    if (!res) return fallback;
    const errors = res.data?.errors || (res.data?.error ? [res.data.error] : []);
    const text = errors.length ? errors.join("; ") : fallback;
    return `${res.status ?? 0}: ${text}`;
  }

  function isLocalFallbackNoise(res) {
    const errors = res?.data?.errors || (res?.data?.error ? [res.data.error] : []);
    const text = errors.join("; ");
    return /failed to fetch|local_api_disabled|snapshot_missing/i.test(text);
  }

  function compactNumber(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return "—";
    return `${Math.round(number * 100)}%`;
  }

  function marketEvidenceLabel(evaluation, fallbackSize) {
    const evidence = evaluation?.marketEvidence || {};
    const sold = Math.max(0, Math.round(Number(evidence.soldListings) || 0));
    const active = Math.max(0, Math.round(Number(evidence.activeListings) || 0));
    if (sold > 0 && active > 0) return `${sold} продаж · ${active} объявлений`;
    if (sold > 0) return `${sold} фактических продаж`;
    if (active > 0) return `${active} активных объявлений`;
    return Number.isFinite(fallbackSize) ? `${fallbackSize} объявлений` : "Недостаточно данных";
  }

  function formatSignedPrice(value) {
    const amount = Math.round(Number(value) || 0);
    if (!amount) return "без изменения";
    return `${amount > 0 ? "+" : "−"}${LZT.formatPrice(Math.abs(amount))}`;
  }

  function breakdownCopy(evaluation) {
    const breakdown = evaluation?.breakdown;
    if (!breakdown?.basePrice) return "Подробное разложение пока недоступно.";
    const parts = [`Рыночная база: ${LZT.formatPrice(breakdown.basePrice)}.`];
    for (const stage of breakdown.stages || []) {
      parts.push(`${stage.label}: ${formatSignedPrice(stage.deltaRub)} → ${LZT.formatPrice(stage.afterRub)}.`);
    }
    parts.push(`Итоговый ориентир: ${LZT.formatPrice(breakdown.finalPrice || evaluation.fairPrice)}.`);
    return parts.join(" ");
  }

  function inferPanelReliability(evaluation, localData, listingPrice) {
    const fairPrice = Number(evaluation?.fairPrice);
    const low = Number(evaluation?.fairRange?.low ?? evaluation?.lowThreshold);
    const high = Number(evaluation?.fairRange?.high ?? evaluation?.highThreshold);
    const confidence = Number(evaluation?.confidence) || 0;
    const bucketSize = Number(evaluation?.bucketSize) || 0;
    const features = localData?.item?.features || {};
    const independentConfidence = Math.max(
      Number(features.steam_library_confidence) || 0,
      Number(features.virtual_currency_confidence) || 0,
      Number(features.category_value_confidence) || 0
    );
    const hasIndependentValue = [
      features.steam_library_resale_median,
      features.virtual_currency_resale_median_rub,
      features.category_value_resale_median_rub,
    ].some((value) => Number(value) > 0);
    const strongIndependent = hasIndependentValue && independentConfidence >= 0.62;
    const rangeRatio = low > 0 && high > 0 ? high / low : Number.POSITIVE_INFINITY;
    const listingGap = Number(listingPrice) > 0 && fairPrice > 0
      ? Math.max(Number(listingPrice), fairPrice) / Math.max(1, Math.min(Number(listingPrice), fairPrice))
      : Number.POSITIVE_INFINITY;
    const reasons = [];

    if (![fairPrice, low, high].every((value) => Number.isFinite(value) && value > 0) || low > fairPrice || fairPrice > high) {
      reasons.push({ code: "range_invalid", severity: "critical", text: "Расчёт вернул некорректный ценовой диапазон." });
    }
    if (bucketSize > 0 && bucketSize < 5 && !strongIndependent) {
      reasons.push({ code: "market_sample_tiny", severity: "critical", text: "Подходящих рыночных примеров слишком мало." });
    } else if (bucketSize > 0 && bucketSize < 20 && !strongIndependent) {
      reasons.push({ code: "market_sample_small", severity: "warning", text: "Рыночная выборка слишком мала для уверенного вывода." });
    }
    if (confidence < 0.28) {
      reasons.push({ code: "confidence_critical", severity: "critical", text: "Согласованность и полнота данных слишком низкие." });
    } else if (confidence < 0.5) {
      reasons.push({ code: "confidence_low", severity: "warning", text: "У оценки ограниченная уверенность." });
    }
    if (rangeRatio > 20) {
      reasons.push({ code: "range_extreme", severity: "critical", text: "Расчётный диапазон слишком широкий и нестабильный." });
    } else if (rangeRatio > 8) {
      reasons.push({ code: "range_wide", severity: "warning", text: "Разброс цен сопоставимых лотов очень велик." });
    }
    if (listingGap > 20 && !strongIndependent && confidence < 0.62) {
      reasons.push({ code: "listing_gap_extreme", severity: "critical", text: "Ориентир слишком сильно расходится с ценой лота без независимого подтверждения." });
    } else if (listingGap > 8 && !strongIndependent) {
      reasons.push({ code: "listing_gap_large", severity: "warning", text: "Цена лота и расчётный ориентир расходятся более чем в восемь раз." });
    }

    const hasCritical = reasons.some((reason) => reason.severity === "critical");
    const hasWarning = reasons.some((reason) => reason.severity === "warning");
    const status = hasCritical ? "insufficient" : hasWarning ? "limited" : "reliable";
    return {
      status,
      score: Math.max(0, Math.min(1, confidence)),
      showEstimate: status !== "insufficient",
      showVerdict: status === "reliable",
      reasons,
    };
  }

  function reliabilityReasonsCopy(reliability) {
    const reasons = (reliability?.reasons || [])
      .filter((reason) => reason?.severity !== "info" && reason?.text)
      .map((reason) => `• ${reason.text}`);
    return reasons.length ? reasons.join(" ") : "Данных недостаточно для уверенного вывода.";
  }

  function createInsufficientDataPanel(price, localData, category, profile, reliability) {
    const panel = LZT.el("section", "lztp-price-intel lztp-price-intel--limited");
    panel.dataset.lztpPanel = "price-intel";

    const head = LZT.el("div", "lztp-price-intel__head");
    const copy = LZT.el("div", "lztp-price-intel__copy");
    copy.appendChild(LZT.el("div", "lztp-price-intel__kicker", `LZT+ оценка цены · v1.5.1 · ${profile.label}`));
    copy.appendChild(LZT.el("div", "lztp-price-intel__title", "Недостаточно данных для надёжной оценки"));
    copy.appendChild(
      LZT.el(
        "div",
        "lztp-price-intel__sub",
        `Лот продаётся за ${LZT.formatPrice(price)}. Числовой ориентир скрыт, чтобы не показывать потенциально ошибочную цену.`
      )
    );
    head.appendChild(copy);
    const badge = LZT.el("span", "lztp-price-intel__confidence", "Нужна проверка");
    badge.title = "Расширение обнаружило недостаточно или противоречивые данные";
    head.appendChild(badge);
    panel.appendChild(head);

    const evaluation = localData?.evaluation || {};
    const bucketSize = Number(evaluation.bucketSize);
    const metrics = LZT.el("div", "lztp-price-intel__metrics");
    const metricData = [
      ["Статус", "Оценка скрыта"],
      ["Данные рынка", marketEvidenceLabel(evaluation, bucketSize)],
      ["Категория", profile.label],
    ];
    for (const [label, value] of metricData) {
      const metric = LZT.el("div", "lztp-price-intel__metric");
      metric.appendChild(LZT.el("span", "", label));
      metric.appendChild(LZT.el("strong", "", value));
      metrics.appendChild(metric);
    }
    panel.appendChild(metrics);

    const reasons = LZT.el("div", "lztp-price-intel__reasons");
    reasons.appendChild(createReasonCard("Почему ориентир скрыт", reliabilityReasonsCopy(reliability)));
    const features = localData?.item?.features || {};
    if (category !== "steam") {
      const contentValue = Number(localData?.item?.contentValue) || 0;
      const categoryCopy = categoryValueCopy(category, features, contentValue);
      reasons.appendChild(createReasonCard(categoryCopy.title, categoryCopy.text));
    }
    const warningItems = buildAccountWarnings(category, localData?.item || {}, features, evaluation);
    reasons.appendChild(createReasonCard("Что важно проверить", warningItems.map((item) => `• ${item}`).join(" ")));
    panel.appendChild(reasons);
    return panel;
  }

  function createReasonCard(title, text) {
    const card = LZT.el("div", "lztp-price-intel__reason");
    card.appendChild(LZT.el("strong", "", title));
    card.appendChild(LZT.el("span", "", text));
    return card;
  }

  function createPricePanel(price, localData, unavailableReason) {
    const evaluation = localData?.evaluation;
    if (!evaluation?.fairPrice) {
      const panel = LZT.el("section", "lztp-price-intel lztp-price-intel--loading");
      panel.dataset.lztpPanel = "price-intel";
      const head = LZT.el("div", "lztp-price-intel__head");
      const copy = LZT.el("div", "lztp-price-intel__copy");
      copy.appendChild(LZT.el("div", "lztp-price-intel__kicker", "LZT+ оценка цены · v1.5.1"));
      copy.appendChild(LZT.el("div", "lztp-price-intel__title", "Индекс недоступен"));
      copy.appendChild(LZT.el("div", "lztp-price-intel__sub", unavailableReason || "Локальный индекс не вернул оценку."));
      head.appendChild(copy);
      panel.appendChild(head);
      return panel;
    }

    const fairPrice = Number(evaluation.fairPrice);
    const low = Number(evaluation.fairRange?.low ?? evaluation.lowThreshold);
    const high = Number(evaluation.fairRange?.high ?? evaluation.highThreshold);
    const outerLow = Number(evaluation.fairRange?.p10);
    const outerHigh = Number(evaluation.fairRange?.p90);
    const confidence = Number(evaluation.confidence);
    const bucketSize = Number(evaluation.bucketSize);
    const category = LZT.categoryIntel?.normalize(localData?.item?.category) || localData?.item?.category || "other";
    const profile = categoryProfile(category);
    const reliability = evaluation.reliability || inferPanelReliability(evaluation, localData, price);
    if (reliability.showEstimate === false || reliability.status === "insufficient") {
      return createInsufficientDataPanel(price, localData, category, profile, reliability);
    }
    const delta =
      Number.isFinite(price) && Number.isFinite(fairPrice) && fairPrice > 0
        ? ((price - fairPrice) / fairPrice) * 100
        : null;
    const meta = reliability.showVerdict === false
      ? { cls: "lztp-price-intel--limited", label: "Предварительная оценка", summary: "Данных достаточно только для приблизительного ориентира." }
      : verdictMeta(evaluation.verdict, delta);
    const deltaText = formatDeltaForUser(delta);
    const panel = LZT.el("section", `lztp-price-intel ${meta.cls}`);
    panel.dataset.lztpPanel = "price-intel";

    const head = LZT.el("div", "lztp-price-intel__head");
    const copy = LZT.el("div", "lztp-price-intel__copy");
    copy.appendChild(LZT.el("div", "lztp-price-intel__kicker", `LZT+ оценка цены · v1.5.1 · ${profile.label}`));
    copy.appendChild(LZT.el("div", "lztp-price-intel__title", `${meta.label}: ориентир ~${LZT.formatPrice(fairPrice)}`));
    const rangeText = `Похожие лоты обычно стоят ${LZT.formatPrice(low)}–${LZT.formatPrice(high)}.`;
    const outerText = Number.isFinite(outerLow) && Number.isFinite(outerHigh)
      ? ` Редкие цены встречаются в диапазоне ${LZT.formatPrice(outerLow)}–${LZT.formatPrice(outerHigh)}.`
      : "";
    copy.appendChild(
      LZT.el(
        "div",
        "lztp-price-intel__sub",
        `Лот продаётся за ${LZT.formatPrice(price)}. ${meta.summary} ${rangeText}${outerText}`
      )
    );
    head.appendChild(copy);
    const confidenceBadge = LZT.el("span", "lztp-price-intel__confidence", `Уверенность ${compactNumber(confidence)}`);
    confidenceBadge.title = "Насколько достаточно данных для этой оценки";
    head.appendChild(confidenceBadge);
    panel.appendChild(head);

    const metrics = LZT.el("div", "lztp-price-intel__metrics");
    const metricData = [
      ["Вывод", meta.label],
      ["Разница с оценкой", deltaText],
      ["Данные рынка", marketEvidenceLabel(evaluation, bucketSize)],
    ];
    for (const [label, value] of metricData) {
      const metric = LZT.el("div", "lztp-price-intel__metric");
      metric.appendChild(LZT.el("span", "", label));
      metric.appendChild(LZT.el("strong", "", value));
      metrics.appendChild(metric);
    }
    panel.appendChild(metrics);

    const range = LZT.el("div", "lztp-price-intel__range");
    range.appendChild(LZT.el("span", "", LZT.formatPrice(low)));
    range.appendChild(LZT.el("i", ""));
    range.appendChild(LZT.el("span", "", LZT.formatPrice(high)));
    panel.appendChild(range);

    const reasons = LZT.el("div", "lztp-price-intel__reasons");
    const features = localData?.item?.features || {};
    const explanationItems = (localData.explanations || []).map((item) => ({
      ...item,
      text: item.text || item.humanText || "",
    })).filter((item) => item.text);

    if (category === "steam" && Number(features.steam_library_effective_retail_rub) > 0) {
      const libraryLow = Number(features.steam_library_resale_low) || 0;
      const libraryMedian = Number(features.steam_library_resale_median) || 0;
      const libraryHigh = Number(features.steam_library_resale_high) || 0;
      const regularRetail = Number(features.steam_library_regular_retail_rub || features.steam_library_retail_rub) || 0;
      const currentRetail = Number(features.steam_library_current_retail_rub) || regularRetail;
      const gameCount = Number(features.steam_game_count) || 0;
      const relevantCount = Number(features.steam_relevant_game_count) || 0;
      const pricedCount = Number(features.steam_store_priced_game_count) || 0;
      const priceCoverage = Number(features.steam_store_price_coverage) || 0;
      const observedAt = features.steam_store_observed_at ? new Date(features.steam_store_observed_at) : null;
      const observedText = observedAt && Number.isFinite(observedAt.getTime())
        ? ` Данные обновлены ${observedAt.toLocaleString("ru-RU")}.`
        : "";
      const checkedGamesText = gameCount > 0
        ? `${pricedCount} игр из ${gameCount}`
        : `${pricedCount} игр`;
      const coverageDetails = pricedCount > 0
        ? ` Проверено ${checkedGamesText}. Удалось определить цены для ${Math.round(priceCoverage * 100)}% проверенных игр.${observedText}`
        : "";
      const storeText = pricedCount > 0
        ? `Обычная стоимость проверенных игр в Steam — около ${LZT.formatPrice(regularRetail)}, а текущая стоимость со скидками — ${LZT.formatPrice(currentRetail)}.${coverageDetails}`
        : `По данным лота общая стоимость Steam-библиотеки — около ${LZT.formatPrice(regularRetail)}. Прямые цены Steam сейчас не получены, поэтому сумма проверяется по статистике LZT.`;
      const relevanceText = relevantCount > 0 && gameCount > 0
        ? ` Для оценки полезными оказались ${relevantCount} игр из ${gameCount}.`
        : "";
      reasons.appendChild(
        createReasonCard(
          "Библиотека Steam",
          `${storeText} Полная магазинная стоимость не равна цене аккаунта. Реальный вклад библиотеки в цену перепродажи оценивается примерно в ${LZT.formatPrice(libraryLow)}–${LZT.formatPrice(libraryHigh)}, основной ориентир — ${LZT.formatPrice(libraryMedian)}.${relevanceText}`
        )
      );
    } else {
      const contentValue = Number(localData?.item?.contentValue) || 0;
      const categoryCopy = categoryValueCopy(category, features, contentValue);
      reasons.appendChild(createReasonCard(categoryCopy.title, categoryCopy.text));
    }

    reasons.appendChild(
      createReasonCard(
        "Из чего сложилась оценка",
        breakdownCopy(evaluation)
      )
    );

    if (reliability.status === "limited") {
      reasons.appendChild(createReasonCard("Ограничения оценки", reliabilityReasonsCopy(reliability)));
    }

    const warningItems = buildAccountWarnings(category, localData?.item || {}, features, evaluation);
    reasons.appendChild(
      createReasonCard(
        "Что важно проверить",
        warningItems.map((item) => `• ${item}`).join(" ")
      )
    );

    panel.appendChild(reasons);

    const explanationLines = explanationItems.map((item) => item.text).filter(Boolean);
    if (explanationLines.length) {
      panel.title = explanationLines.join("\n");
    }

    return panel;
  }

  function nodeText(node) {
    return String(node?.innerText || node?.textContent || node?.value || "").replace(/\s+/g, " ").trim();
  }

  function isUsableNode(node) {
    if (!node || node === document.body || node === document.documentElement) return false;
    const rect = node.getBoundingClientRect();
    const style = window.getComputedStyle(node);
    return rect.width > 0 && rect.height > 0 && style.display !== "none" && style.visibility !== "hidden";
  }

  function isOwnPanelNode(node) {
    return Boolean(node?.closest?.(".lztp-price-intel"));
  }

  function findListingTitleNode() {
    const selectors = [
      ".marketItemView--title h1",
      ".marketItemView--titleStyle",
      ".market--titleBar h1",
      "h1.h1Style",
      "main h1",
      "h1",
    ];

    for (const selector of selectors) {
      const nodes = Array.from(document.querySelectorAll(selector));
      const visible = nodes.find((node) => isUsableNode(node) && !isOwnPanelNode(node));
      if (visible) return visible;
    }
    return null;
  }

  function listingScopeFromTitle(titleNode) {
    if (!titleNode) return null;
    const selectors = [
      ".market--titleBar",
      ".marketItemView",
      "[class*='marketItemView']",
      "[class*='MarketItemView']",
      "[class*='marketViewItem']",
      "[class*='MarketViewItem']",
      "article",
      "main",
    ];
    for (const selector of selectors) {
      const scope = titleNode.closest?.(selector);
      if (scope && isUsableNode(scope)) return scope;
    }
    return titleNode.parentElement;
  }

  function isBelowListingTitle(node, titleNode) {
    if (!node || !titleNode || node.contains(titleNode)) return false;
    const rect = node.getBoundingClientRect();
    const titleRect = titleNode.getBoundingClientRect();
    return rect.top >= titleRect.bottom - 6;
  }

  function scoreActionRow(node, titleNode, listingScope) {
    if (!isUsableNode(node) || isOwnPanelNode(node)) return -1;

    const text = nodeText(node);
    if (!/(?:^|\s)Купить(?:\s|$)/i.test(text)) return -1;
    if (titleNode && !isBelowListingTitle(node, titleNode)) return -1;
    if (listingScope && !listingScope.contains(node) && !node.closest?.("main")) return -1;

    const rect = node.getBoundingClientRect();
    if (rect.width < 180 || rect.height < 28 || rect.height > 130) return -1;
    if (/Информация обновлена|Достоверная информация|Описание товара/i.test(text)) return -1;

    let score = Math.min(rect.width, 900) - rect.height * 2;
    if (/В корзину/i.test(text)) score += 600;
    if (/Хочу скид/i.test(text)) score += 500;
    if (/Метка/i.test(text)) score += 180;
    if (/Избран|favorite|like/i.test(text)) score += 80;
    if (node.matches?.("[class*='button' i], [class*='action' i], [class*='control' i]")) score += 120;
    if (titleNode) {
      const gap = Math.max(0, rect.top - titleNode.getBoundingClientRect().bottom);
      score += Math.max(0, 260 - Math.min(260, gap));
    }

    return score;
  }

  function findActionRow() {
    const titleNode = findListingTitleNode();
    const listingScope = listingScopeFromTitle(titleNode);
    const searchRoot = listingScope || document;
    const nodes = Array.from(searchRoot.querySelectorAll("a, button, [role='button'], input, div, span"));
    const buyNodes = nodes.filter((node) => isUsableNode(node) && /(^|\s)Купить(\s|$)/i.test(nodeText(node)));

    let best = null;
    let bestScore = -1;

    for (const buy of buyNodes) {
      let node = buy;
      let depth = 0;
      while (node && node !== document.body && depth < 7) {
        if (titleNode && node.contains(titleNode)) break;
        const score = scoreActionRow(node, titleNode, listingScope);
        if (score > bestScore) {
          bestScore = score;
          best = node;
        }
        node = node.parentElement;
        depth += 1;
      }
    }

    return best;
  }

  function findReadableFallbackAnchor(anchor) {
    const title = findListingTitleNode();
    const titleScope = listingScopeFromTitle(title);

    // A price node can appear before the h1 in LZT's DOM. Never insert the
    // panel after a price fallback: that is what previously moved it above the
    // title even though it looked visually related to the listing header.
    const titleBar = title?.closest?.(
      ".market--titleBar, .marketItemView--title, [class*='market--titleBar'], [class*='marketItemView--title']"
    );
    if (titleBar && isUsableNode(titleBar)) {
      return { node: titleBar, method: "afterend", mode: "after-title-bar" };
    }

    if (title && isUsableNode(title)) {
      return { node: title, method: "afterend", mode: "after-title" };
    }

    if (anchor?.parentElement && isUsableNode(anchor.parentElement)) {
      const anchorRect = anchor.getBoundingClientRect();
      const titleRect = title?.getBoundingClientRect?.();
      if (!titleRect || anchorRect.top >= titleRect.bottom - 6) {
        return { node: anchor, method: "afterend", mode: "after-safe-anchor" };
      }
    }

    const selectors = [
      ".marketViewItem",
      ".marketViewItem--main",
      "[class*='marketViewItem']",
      "[class*='MarketViewItem']",
      "[class*='itemView']",
      "[class*='ItemView']",
      "article",
      "main",
    ];

    for (const selector of selectors) {
      const candidates = titleScope
        ? Array.from(titleScope.querySelectorAll?.(selector) || [])
        : Array.from(document.querySelectorAll(selector));
      const node = candidates.find((candidate) => candidate !== document.body && isUsableNode(candidate));
      if (!node) continue;
      return { node, method: "append", mode: `append-${selector}` };
    }

    return null;
  }

  function forceFixedPanel(panel, reason) {
    panel.classList.add("lztp-price-intel--fixed-fallback");
    panel.dataset.lztpInserted = `fixed-fallback:${reason}`;
    document.body.appendChild(panel);
    return false;
  }

  function panelLooksVisible(panel) {
    const rect = panel.getBoundingClientRect();
    return rect.width >= 260 && rect.height >= 40;
  }

  function insertPanel(panel, anchor) {
    document.querySelectorAll(".lztp-price-intel").forEach((old) => old.remove());

    const titleNode = findListingTitleNode();
    const actionRow = findActionRow();
    if (actionRow) {
      actionRow.insertAdjacentElement("afterend", panel);
      panel.dataset.lztpInserted = "after-actions";
      const titleRect = titleNode?.getBoundingClientRect?.();
      const panelRect = panel.getBoundingClientRect();
      const isBelowTitle = !titleRect || panelRect.top >= titleRect.bottom - 6;
      if (panelLooksVisible(panel) && isBelowTitle) return true;
      panel.remove();
    }

    const fallback = findReadableFallbackAnchor(anchor);
    if (fallback) {
      if (fallback.method === "prepend") fallback.node.prepend(panel);
      else if (fallback.method === "append") fallback.node.appendChild(panel);
      else fallback.node.insertAdjacentElement(fallback.method, panel);

      panel.dataset.lztpInserted = fallback.mode;
      const titleRect = titleNode?.getBoundingClientRect?.();
      const panelRect = panel.getBoundingClientRect();
      const isBelowTitle = !titleRect || panelRect.top >= titleRect.bottom - 6;
      if (panelLooksVisible(panel) && isBelowTitle) return true;
      panel.remove();
      return forceFixedPanel(panel, "bad-fallback-placement");
    }

    return forceFixedPanel(panel, "no-anchor");
  }

  function detectCategoryHint(apiItem = null) {
    return LZT.categoryIntel?.fromApiItem(apiItem) || LZT.categoryIntel?.fromPage(document, location) || null;
  }


  const STEAM_COUNTRY_HINTS = [
    [/(?:германия|germany|deutschland|\bde\b)/i, "DE"],
    [/(?:россия|russia|\bru\b)/i, "RU"],
    [/(?:украина|ukraine|\bua\b)/i, "UA"],
    [/(?:казахстан|kazakhstan|\bkz\b)/i, "KZ"],
    [/(?:турция|turkey|türkiye|\btr\b)/i, "TR"],
    [/(?:аргентина|argentina|\bar\b)/i, "AR"],
    [/(?:сша|usa|united states|\bus\b)/i, "US"],
    [/(?:польша|poland|\bpl\b)/i, "PL"],
    [/(?:франция|france|\bfr\b)/i, "FR"],
    [/(?:испания|spain|\bes\b)/i, "ES"],
    [/(?:бразилия|brazil|\bbr\b)/i, "BR"],
  ];

  const VISIBLE_STEAM_APPIDS = [
    [/\b(?:cs2|counter[-\s]?strike\s*2|кс\s*2)\b/i, { appid: 730, name: "Counter-Strike 2" }],
    [/\b(?:terraria|террария)\b/i, { appid: 105600, name: "Terraria" }],
    [/\b(?:phasmophobia|фазмофобия)\b/i, { appid: 739630, name: "Phasmophobia" }],
    [/\b(?:rust|раст)\b/i, { appid: 252490, name: "Rust" }],
    [/\b(?:dota\s*2|дота\s*2)\b/i, { appid: 570, name: "Dota 2" }],
    [/\b(?:pubg|pubg:\s*battlegrounds)\b/i, { appid: 578080, name: "PUBG: BATTLEGROUNDS" }],
    [/\b(?:dead\s+by\s+daylight|dbd)\b/i, { appid: 381210, name: "Dead by Daylight" }],
    [/\b(?:the\s+forest)\b/i, { appid: 242760, name: "The Forest" }],
    [/\b(?:payday\s*2)\b/i, { appid: 218620, name: "PAYDAY 2" }],
    [/\b(?:among\s+us)\b/i, { appid: 945360, name: "Among Us" }],
    [/\b(?:grand\s+theft\s+auto\s+v|gta\s*5|gta\s*v)\b/i, { appid: 271590, name: "Grand Theft Auto V" }],
  ];

  function readVisibleStatRubValue(text, labelPattern) {
    const source = String(text || "");
    const inline = new RegExp(`(?:${labelPattern.source})[^\\n₽руб]{0,80}?([0-9][0-9\\s.,]{0,14})\\s*(?:₽|руб\\.?|rub\\b)`, "i").exec(source);
    if (inline) {
      const price = parseRubPrice(inline[1] + " ₽");
      if (price) return price;
    }

    const lines = source.split(/\n+/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
    for (let index = 0; index < lines.length; index += 1) {
      if (!labelPattern.test(lines[index])) continue;
      const sameLine = parseRubPrice(lines[index]);
      if (sameLine) return sameLine;

      for (let offset = 1; offset <= 3; offset += 1) {
        const previous = lines[index - offset];
        const next = lines[index + offset];
        const previousPrice = parseRubPrice(previous);
        if (previousPrice) return previousPrice;
        const nextPrice = parseRubPrice(next);
        if (nextPrice && !/купить|корзин|скидк/i.test(next || "")) return nextPrice;
      }
    }

    return null;
  }

  function detectSteamCountryFromText(text) {
    const source = String(text || "");
    for (const [pattern, country] of STEAM_COUNTRY_HINTS) {
      if (pattern.test(source)) return country;
    }
    return null;
  }

  function detectNumberFromText(text, pattern) {
    const match = pattern.exec(String(text || ""));
    const value = match ? Number(String(match[1]).replace(/\s+/g, "").replace(",", ".")) : NaN;
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  function parseLooseNumber(value) {
    const number = Number(String(value || "").replace(/[^0-9.,]/g, "").replace(/\s+/g, "").replace(",", "."));
    return Number.isFinite(number) && number > 0 ? number : null;
  }

  function readNumberNearLabel(text, labelPattern, unitPattern = null) {
    const lines = String(text || "").split(/\n+/).map((line) => line.replace(/\s+/g, " ").trim()).filter(Boolean);
    for (let index = 0; index < lines.length; index += 1) {
      const labelMatch = lines[index].match(labelPattern);
      if (!labelMatch) continue;

      const beforeLabel = lines[index].slice(0, labelMatch.index);
      const beforeMatches = [...beforeLabel.matchAll(/~?\s*([0-9][0-9\s.,]{0,18})/g)];
      const nearestBefore = beforeMatches.at(-1)?.[1];
      const inlineValue = parseLooseNumber(nearestBefore);
      if (inlineValue && (!unitPattern || unitPattern.test(lines[index]))) return inlineValue;

      const candidates = [lines[index - 1], lines[index + 1], lines[index - 2], lines[index + 2]].filter(Boolean);
      for (const candidate of candidates) {
        if (unitPattern && !unitPattern.test(candidate)) continue;
        const match = candidate.match(/~?\s*([0-9][0-9\s.,]{0,18})/);
        const value = parseLooseNumber(match?.[1]);
        if (value) return value;
      }
    }
    return null;
  }

  function detectVisibleCategorySignals(category, title) {
    const bodyText = String(document.body?.innerText || "");
    if (LZT.pageSignals?.extract) {
      return LZT.pageSignals.extract(category, title, bodyText);
    }
    return {};
  }

  function detectVisibleSteamGames(title) {
    const source = String(title || "");
    const games = new Map();

    for (const [pattern, meta] of VISIBLE_STEAM_APPIDS) {
      if (!pattern.test(source)) continue;
      const hoursPattern = new RegExp(`${pattern.source}.{0,35}?([0-9][0-9\\s.,]{0,6})\\s*(?:ч|час(?:а|ов)?|h|hr|hrs)`, "i");
      const hours = detectNumberFromText(source, hoursPattern);
      games.set(String(meta.appid), {
        appid: meta.appid,
        name: meta.name,
        title: meta.name,
        playtime_forever: hours || 0,
        is_paid: meta.appid !== 730 && meta.appid !== 570 && meta.appid !== 578080,
      });
    }

    return Object.fromEntries(games.entries());
  }

  function detectVisibleSteamSignals(title) {
    const bodyText = String(document.body?.innerText || "");
    const searchText = `${title || ""}\n${bodyText}`;
    const signals = {};

    const totalGamesRub = readVisibleStatRubValue(searchText, /общая\s+сумма\s+игр|стоимост[ьи]\s+игр|сумма\s+игр/i);
    const purchasedRub = readVisibleStatRubValue(searchText, /сумма\s+покупок(?:\s+игр)?|покупк[аи]\s+игр/i);
    const totalSpentRub = readVisibleStatRubValue(searchText, /всего\s+потрачено|total\s+spent/i);
    const refundsRub = readVisibleStatRubValue(searchText, /возврат(?:ы|ов)?|refunds?/i);
    const gameCount = detectNumberFromText(searchText, /([0-9][0-9\s]{0,4})\s*(?:игр|games?)\b/i);
    const steamLevel = detectNumberFromText(searchText, /([0-9]{1,4})\s*(?:ур\.?|уров(?:ень|ня)?|level|lvl)\b/i);
    const country = detectSteamCountryFromText(searchText);
    const visibleGames = detectVisibleSteamGames(title);
    const visibleGameCount = Object.keys(visibleGames).length;

    if (totalGamesRub) signals.steam_total_games_rub = totalGamesRub;
    if (purchasedRub) signals.steam_total_purchased_rub = purchasedRub;
    if (totalSpentRub) signals.steam_total_ingame_rub = totalSpentRub;
    if (refundsRub) signals.steam_total_refunds_rub = refundsRub;
    if (gameCount) signals.steam_game_count = gameCount;
    if (steamLevel) signals.steam_level = steamLevel;
    if (country) signals.steam_country = country;
    if (/\b(?:cs2|counter[-\s]?strike\s*2|кс\s*2)\b/i.test(searchText)) signals.hasCs2 = true;
    if (/\b(?:dota\s*2|дота\s*2)\b/i.test(searchText)) signals.hasDota2 = true;
    if (/\b(?:rust|раст)\b/i.test(searchText)) signals.hasRust = true;
    if (/no\s*prime|без\s+прайм/i.test(searchText)) signals.hasCs2Prime = false;
    else if (/cs2.{0,35}(?:prime|прайм)|(?:prime|прайм).{0,35}cs2/i.test(searchText)) signals.hasCs2Prime = true;

    const cs2Hours = detectNumberFromText(searchText, /(?:cs2|counter[-\s]?strike\s*2|кс\s*2).{0,35}?([0-9][0-9\s.,]{0,6})\s*(?:ч|час(?:а|ов)?|h|hr|hrs)/i);
    const rustHours = detectNumberFromText(searchText, /(?:rust|раст).{0,35}?([0-9][0-9\s.,]{0,6})\s*(?:ч|час(?:а|ов)?|h|hr|hrs)/i);
    if (cs2Hours) signals.steam_cs2_hours = cs2Hours;
    if (rustHours) signals.steam_rust_hours = rustHours;

    if (visibleGameCount) {
      signals.steam_full_games = {
        total: Math.max(gameCount || 0, visibleGameCount),
        list: visibleGames,
      };
      signals.steam_relevant_game_count = visibleGameCount;
    }

    return signals;
  }


  function parseListingPriceDataValue(value) {
    const normalized = String(value ?? "")
      .replace(/ /g, " ")
      .replace(/\s+/g, "")
      .replace(",", ".");
    const price = Number.parseFloat(normalized);
    return Number.isFinite(price) && price > 0 ? price : null;
  }

  function readCanonicalMarketItemPrice(anchor) {
    const scope = findItemScope(anchor);
    const roots = [scope, document].filter(Boolean);
    const selectors = [
      ".marketItemPrice .price.currencyPrice #price[data-value]",
      ".marketItemPrice .currencyPrice #price[data-value]",
      ".marketItemPrice #price[data-value]",
      ".market--titleBar #price[data-value]",
      ".marketItemViewHeaderBlock #price[data-value]",
      "span.price.currencyPrice > span.value#price[data-value]",
      "span.value#price[data-value]",
      "#price[data-value]",
    ];

    const candidates = [];
    const seen = new Set();

    for (const root of roots) {
      for (const selector of selectors) {
        const nodes = root === document
          ? Array.from(document.querySelectorAll(selector))
          : Array.from(root.querySelectorAll?.(selector) || []);
        for (const node of nodes) {
          if (seen.has(node) || !isUsableNode(node) || isOwnPanelNode(node)) continue;
          seen.add(node);
          const value = parseListingPriceDataValue(node.getAttribute("data-value"))
            || parseListingPriceDataValue(node.textContent);
          if (!value) continue;

          const priceWrap = node.closest?.(".price.currencyPrice, .currencyPrice, .marketItemPrice");
          const marketItemPrice = node.closest?.(".marketItemPrice");
          const titleBar = node.closest?.(".market--titleBar, .marketItemViewHeaderBlock, [class*='marketItemView']");
          const rect = (priceWrap || node).getBoundingClientRect?.();
          let score = 0;
          if (marketItemPrice) score += 2000;
          if (priceWrap?.classList?.contains?.("currencyPrice")) score += 900;
          if (node.id === "price") score += 700;
          if (titleBar) score += 500;
          if (rect && Number.isFinite(rect.top)) {
            if (rect.top < window.innerHeight * 0.55) score += 180;
            if (rect.right > window.innerWidth * 0.45) score += 120;
          }
          candidates.push({
            value,
            score,
            raw: node.outerHTML.slice(0, 220),
            selector: "#price[data-value]",
            top: rect && Number.isFinite(rect.top) ? Math.round(rect.top) : null,
            left: rect && Number.isFinite(rect.left) ? Math.round(rect.left) : null,
          });
        }
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    window.__LZTP_CANONICAL_PRICE_CANDIDATES__ = candidates.slice(0, 10);
    return candidates[0]?.value || null;
  }

  function parseUsdPrice(text) {
    const match = String(text || "").match(/(?:≈|~)?\s*\$\s*([0-9][0-9\s.,]{0,14})/i);
    if (!match?.[1]) return null;
    const value = Number.parseFloat(match[1].replace(/\s+/g, "").replace(",", "."));
    return Number.isFinite(value) && value > 0 ? value : null;
  }

  function readCanonicalUsdEquivalent(anchor) {
    const scope = findItemScope(anchor);
    const roots = [scope, document].filter(Boolean);
    const selectors = [
      ".marketItemPrice #price[data-value]",
      ".market--titleBar #price[data-value]",
      "#price[data-value]",
    ];

    for (const root of roots) {
      for (const selector of selectors) {
        const node = root === document ? document.querySelector(selector) : root.querySelector?.(selector);
        if (!node || isOwnPanelNode(node)) continue;
        const containers = [
          node.closest?.(".marketItemPrice"),
          node.closest?.(".market--titleBar"),
          node.parentElement?.parentElement,
          node.parentElement,
        ].filter(Boolean);
        for (const container of containers) {
          const usd = parseUsdPrice(nodeText(container));
          if (usd) return usd;
        }
      }
    }
    return null;
  }

  function parseRubPrice(text) {
    return parseRubPrices(text)[0] || null;
  }

  function parseRubPriceMatches(text) {
    const matches = [];
    const source = String(text || "");
    const pattern = /([0-9][0-9\s.,]{0,14})\s*(?:₽|руб\.?|rub\b)/gi;
    let match;

    while ((match = pattern.exec(source))) {
      const normalized = String(match[1] || "").replace(/\s+/g, "").replace(",", ".");
      const value = Number.parseFloat(normalized);
      if (Number.isFinite(value) && value > 0) {
        matches.push({
          value,
          index: match.index,
          length: match[0].length,
          raw: match[0],
        });
      }
    }

    return matches;
  }

  function parseRubPrices(text) {
    return parseRubPriceMatches(text).map((match) => match.value);
  }

  function getTextRangeRect(textNode, start, end) {
    try {
      const range = document.createRange();
      range.setStart(textNode, start);
      range.setEnd(textNode, end);
      const rect = range.getBoundingClientRect();
      range.detach?.();
      if (!rect || !Number.isFinite(rect.width) || !Number.isFinite(rect.height) || rect.width <= 0 || rect.height <= 0) return null;
      return rect;
    } catch (_) {
      return null;
    }
  }

  function visibleTextNodePriceCandidates(root, scope, titleNode, actionRow) {
    const body = root || document.body;
    if (!body) return [];

    const candidates = [];
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const text = String(node.nodeValue || "");
        if (!/(?:₽|руб\.?|rub\b)/i.test(text)) return NodeFilter.FILTER_REJECT;
        const parent = node.parentElement;
        if (!parent || !isUsableNode(parent) || isOwnPanelNode(parent) || isStatsOrOwnContext(parent)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let textNode;
    let guard = 0;
    while ((textNode = walker.nextNode()) && guard < 900) {
      guard += 1;
      const text = String(textNode.nodeValue || "");
      const parent = textNode.parentElement;
      const parentText = nodeText(parent);
      const grandText = nodeText(parent?.parentElement);

      for (const match of parseRubPriceMatches(text)) {
        const rect = getTextRangeRect(textNode, match.index, match.index + match.length);
        if (!rect) continue;
        const score = scoreTextRangePriceCandidate({
          value: match.value,
          raw: match.raw,
          text,
          parentText,
          grandText,
          node: parent,
          rect,
        }, scope, titleNode, actionRow);
        if (score >= 0) candidates.push({ value: match.value, score, raw: match.raw, rect, text, node: parent });
      }
    }

    candidates.sort((a, b) => b.score - a.score);
    window.__LZTP_LAST_PRICE_CANDIDATES__ = candidates.slice(0, 12).map((candidate) => ({
      value: candidate.value,
      score: Math.round(candidate.score),
      raw: candidate.raw,
      text: String(candidate.text || "").trim().slice(0, 90),
      top: Math.round(candidate.rect.top),
      left: Math.round(candidate.rect.left),
      right: Math.round(candidate.rect.right),
    }));
    return candidates;
  }

  function scoreTextRangePriceCandidate(candidate, scope, titleNode, actionRow) {
    const { value, text, parentText, grandText, node, rect } = candidate;
    if (!Number.isFinite(value) || value <= 0 || value > 50_000_000) return -1;
    if (!node || !isUsableNode(node) || isOwnPanelNode(node) || isStatsOrOwnContext(node)) return -1;

    const compactContext = `${text || ""} ${parentText || ""}`;
    const classText = `${node.className || ""} ${node.id || ""} ${node.parentElement?.className || ""}`.toLowerCase();
    const titleRect = titleNode?.getBoundingClientRect?.();
    const actionRect = actionRow?.getBoundingClientRect?.();
    let score = 0;

    // Transaction statistics, Steam library values, our own panel and range text are
    // not listing prices. Do this on the immediate context only; the whole item card
    // can contain those words elsewhere.
    if (/статистика\s+транзакц|общая\s+сумма\s+игр|сумма\s+покупок|всего\s+потрачено|lzt\+\s*рыночная|типичн(?:ый|ая)\s+диапазон|внешний\s+рынок|выборка|вердикт|библиотека\s+steam|магазинн(?:ая|ый)\s+(?:стоимость|ориентир)|рыночный\s+вклад/i.test(compactContext)) {
      return -1;
    }
    if (isBadPriceText(parentText) && !/(?:~|≈)\s*\$[0-9.,]+/i.test(parentText)) return -1;
    if (/статистика\s+транзакц|общая\s+сумма\s+игр|сумма\s+покупок|всего\s+потрачено/i.test(grandText || "")) return -1;

    if (/marketviewitem--price|market.*price|item.*price|price/.test(classText)) score += 900;
    if (/^\s*[0-9][0-9\s.,]{0,14}\s*₽\s*$/i.test(text)) score += 560;
    if (/^\s*[0-9][0-9\s.,]{0,14}\s*₽\s*(?:~|≈)\s*\$[0-9.,]+\s*$/i.test(parentText)) score += 1250;
    if (/(?:~|≈)\s*\$[0-9.,]+/i.test(text) || /(?:~|≈)\s*\$[0-9.,]+/i.test(parentText)) score += 850;
    if (rect.right > window.innerWidth * 0.62) score += 780;
    if (rect.left > window.innerWidth * 0.45) score += 320;
    if (rect.top < window.innerHeight * 0.45) score += 360;
    if (scope && scope.contains(node)) score += 120;

    try {
      const style = getComputedStyle(node);
      const fontSize = Number.parseFloat(style.fontSize || "0");
      const weight = Number.parseInt(style.fontWeight || "0", 10);
      if (fontSize >= 18) score += 150;
      if (weight >= 600 || /bold|bolder/i.test(style.fontWeight || "")) score += 120;
    } catch (_) {}

    if (titleRect && Number.isFinite(titleRect.top)) {
      const topLimit = Math.max(360, titleRect.bottom + 180);
      if (rect.top <= topLimit) score += 280;
      const centerGap = centersDistance(rect, titleRect);
      if (centerGap <= 260) score += 320 - centerGap * 0.8;
      // Price is commonly to the right of the item title. If the panel has already
      // pushed the title down, still prefer the top-right rouble+dollar block.
      if (rect.left > titleRect.left + Math.min(420, Math.max(180, titleRect.width * 0.35))) score += 240;
    }

    if (actionRect && Number.isFinite(actionRect.top)) {
      if (rect.top <= actionRect.top + 70) score += 230;
      if (rect.top > actionRect.bottom + 180) score -= 500;
    }

    if (value >= 10_000 && !/(?:~|≈)\s*\$[0-9.,]+/i.test(compactContext) && !/price/.test(classText)) score -= 240;
    return score;
  }

  function detectVisibleListingPriceFromText(scope) {
    const titleNode = document.querySelector("h1");
    const actionRow = findActionRow();
    const roots = [
      document.body,
      scope,
      titleNode?.parentElement,
      titleNode?.parentElement?.parentElement,
      actionRow?.parentElement,
    ].filter(Boolean);

    const seen = new Set();
    let best = null;
    for (const root of roots) {
      if (seen.has(root)) continue;
      seen.add(root);
      const candidates = visibleTextNodePriceCandidates(root, scope, titleNode, actionRow);
      if (candidates[0] && (!best || candidates[0].score > best.score)) best = candidates[0];
    }

    return best && best.score >= 980 ? best.value : null;
  }

  function findItemScope(anchor) {
    const scopeSelector = "[class*='marketViewItem'], [class*='MarketViewItem'], [class*='itemView'], [class*='ItemView'], article";
    const seeds = [anchor, document.querySelector("h1"), findActionRow()].filter(Boolean);

    for (const seed of seeds) {
      const scope = seed.closest?.(scopeSelector);
      if (scope && isUsableNode(scope)) return scope;
    }

    const fallback = document.querySelector(scopeSelector);
    return fallback && isUsableNode(fallback) ? fallback : null;
  }

  function isBadPriceText(text) {
    return /баланс|пополн|вывести|перевести|курс|продал|на продаже|отзыв|правила|гарантии|скидк|диапазон|рынок|оценк|похожие|выборка|вердикт|магазинн|библиотек|покупок|потрачено|сумма\s+игр|статистика\s+транзакц/i.test(String(text || ""));
  }

  function isStatsOrOwnContext(node) {
    let current = node;
    let depth = 0;
    while (current && current !== document.body && depth < 5) {
      if (isOwnPanelNode(current)) return true;
      const text = nodeText(current);
      if (/lzt\+\s*рыночная\s+оценка|статистика\s+транзакц|общая\s+сумма\s+игр|сумма\s+покупок|всего\s+потрачено|магазинн(?:ая|ый)\s+(?:стоимость|ориентир)|рыночный\s+вклад\s+библиотеки/i.test(text)) {
        return true;
      }
      current = current.parentElement;
      depth += 1;
    }
    return false;
  }

  function centersDistance(a, b) {
    if (!a || !b) return Number.POSITIVE_INFINITY;
    return Math.abs(((a.top + a.bottom) / 2) - ((b.top + b.bottom) / 2));
  }

  function commonAncestorDistance(a, b) {
    if (!a || !b) return 99;
    const seen = new Map();
    let current = a;
    let depth = 0;
    while (current && current !== document.body && depth < 8) {
      seen.set(current, depth);
      current = current.parentElement;
      depth += 1;
    }

    current = b;
    depth = 0;
    while (current && current !== document.body && depth < 8) {
      if (seen.has(current)) return seen.get(current) + depth;
      current = current.parentElement;
      depth += 1;
    }
    return 99;
  }

  function scoreHeaderPriceNode(node, scope, titleNode, actionRow) {
    if (!isUsableNode(node) || isOwnPanelNode(node) || isStatsOrOwnContext(node)) return -1;

    const text = nodeText(node);
    const prices = parseRubPrices(text);
    if (!prices.length || text.length > 90 || isBadPriceText(text)) return -1;

    const rect = node.getBoundingClientRect();
    const titleRect = titleNode?.getBoundingClientRect?.();
    const actionRect = actionRow?.getBoundingClientRect?.();
    const parentText = nodeText(node.parentElement);
    let score = scorePriceNode(node, scope);

    if (/^\s*[0-9][0-9\s.,]{0,14}\s*₽(?:\s*(?:~|≈)\s*\$[0-9.,]+)?\s*$/i.test(text)) score += 520;
    if (/^\s*[0-9][0-9\s.,]{0,14}\s*₽/i.test(text)) score += 220;
    if (/(?:~|≈)\s*\$[0-9.,]+/i.test(text) || /(?:~|≈)\s*\$[0-9.,]+/i.test(parentText)) score += 260;

    if (titleRect && Number.isFinite(titleRect.top)) {
      const centerGap = centersDistance(rect, titleRect);
      const nearHeader = rect.top >= titleRect.top - 230 && rect.top <= titleRect.bottom + 140;
      if (nearHeader) score += 980 - Math.min(760, centerGap * 3.2);
      else score -= Math.min(700, centerGap * 1.4);

      if (rect.left > titleRect.left + Math.max(220, titleRect.width * 0.45)) score += 260;
      if (rect.right >= titleRect.right - 120) score += 180;

      const ancestorDistance = commonAncestorDistance(node, titleNode);
      if (ancestorDistance <= 4) score += 220;
      else if (ancestorDistance <= 7) score += 80;
    }

    if (actionRect && Number.isFinite(actionRect.top)) {
      if (rect.bottom < actionRect.top + 20) score += 160;
      if (rect.top > actionRect.bottom + 80) score -= 420;
    }

    if (prices.length > 1) score -= 160;
    return score;
  }

  function detectHeaderListingPrice(scope) {
    const titleNode = document.querySelector("h1");
    const actionRow = findActionRow();
    const roots = [scope, titleNode?.parentElement, titleNode?.parentElement?.parentElement, actionRow?.parentElement, document]
      .filter(Boolean);
    const candidates = [];
    const seen = new Set();

    for (const root of roots) {
      const nodes = root === document
        ? Array.from(document.querySelectorAll("span, strong, b, div, a"))
        : Array.from(root.querySelectorAll?.("span, strong, b, div, a") || []);
      for (const node of nodes) {
        if (seen.has(node)) continue;
        seen.add(node);
        candidates.push(node);
      }
    }

    let best = null;
    let bestScore = -1;
    for (const node of candidates.slice(0, 1200)) {
      const score = scoreHeaderPriceNode(node, scope, titleNode, actionRow);
      if (score > bestScore) {
        bestScore = score;
        best = node;
      }
    }

    if (bestScore < 260) return null;
    return parseRubPrices(nodeText(best))[0] || null;
  }

  function scorePriceNode(node, scope) {
    const text = nodeText(node);
    if (!text || text.length > 140 || isBadPriceText(text)) return -1;
    const prices = parseRubPrices(text);
    if (!prices.length) return -1;

    const rect = node.getBoundingClientRect();
    const classText = `${node.className || ""} ${node.id || ""}`.toLowerCase();
    let score = 0;

    if (/marketviewitem--price|item.*price|price/.test(classText)) score += 600;
    if (/^\s*[0-9][0-9\s.,]{0,14}\s*(?:₽|руб\.?|rub\b)/i.test(text)) score += 350;
    if (/~\s*\$|≈\s*\$/.test(text) || node.parentElement && /~\s*\$|≈\s*\$/.test(nodeText(node.parentElement))) score += 120;
    if (rect.right > window.innerWidth * 0.55 && rect.top < window.innerHeight * 0.55) score += 180;
    if (scope && scope.contains(node)) score += 160;
    if (node.children.length === 0) score += 80;
    if (prices.length > 1) score -= 120;

    return score;
  }

  function readBestRubPrice(nodes, scope) {
    let best = null;
    let bestScore = -1;

    for (const node of nodes) {
      if (!isUsableNode(node) || isOwnPanelNode(node)) continue;
      const text = nodeText(node);
      const prices = parseRubPrices(text);
      if (!prices.length) continue;
      const score = scorePriceNode(node, scope);
      if (score > bestScore) {
        bestScore = score;
        best = prices[0];
      }
    }

    return bestScore >= 0 ? best : null;
  }

  function detectPagePrice(anchor) {
    const canonicalPrice = readCanonicalMarketItemPrice(anchor);
    if (canonicalPrice) return canonicalPrice;

    const scope = findItemScope(anchor);
    const textNodePrice = detectVisibleListingPriceFromText(scope);
    if (textNodePrice) return textNodePrice;

    const headerPrice = detectHeaderListingPrice(scope);
    if (headerPrice) return headerPrice;

    const selectors = [
      ".marketViewItem--price",
      "[class*='marketViewItem'][class*='price' i]",
      "[class*='item'][class*='price' i]",
      "[class*='price' i]",
      "[class*='cost' i]",
      "[class*='amount' i]",
    ];

    const roots = [scope, document].filter(Boolean);
    for (const selector of selectors) {
      for (const root of roots) {
        const nodes = root === document ? Array.from(document.querySelectorAll(selector)) : Array.from(root.querySelectorAll(selector));
        const price = readBestRubPrice(nodes, scope);
        if (price) return price;
      }
    }

    const candidates = [];
    if (scope) candidates.push(...Array.from(scope.querySelectorAll("*")));

    const title = document.querySelector("h1");
    if (title?.parentElement) candidates.push(...Array.from(title.parentElement.querySelectorAll("*")));

    const actionRow = findActionRow();
    if (actionRow?.parentElement) candidates.push(...Array.from(actionRow.parentElement.querySelectorAll("*")));

    return readBestRubPrice(candidates.slice(0, 220), scope);
  }

  function detectOriginHint() {
    const text = String(document.body?.innerText || "").toLowerCase();
    const isResale = /перепрод|resale/.test(text);
    let subtype = null;

    if (/стил|stealer/.test(text)) subtype = "stealer";
    else if (/брут|brute/.test(text)) subtype = "brute";
    else if (/фиш|phishing|fishing/.test(text)) subtype = "phishing";
    else if (/авторег|autoreg|self[-_\s]?reg/.test(text)) subtype = "self_reg";
    else if (/поддерж|восстанов|support|retrieve|restore|recover/.test(text)) subtype = "retrieve";
    else if (/личн|personal/.test(text)) subtype = "personal";
    else if (/dummy/.test(text)) subtype = "dummy";

    if (isResale) {
      return {
        item_origin: "resale",
        resale_item_origin: subtype || "resale",
      };
    }

    if (subtype) return { item_origin: subtype };
    return {};
  }

  function getApiRubPrice(apiItem) {
    if (!apiItem) return null;
    // LZT API can expose several money fields. Prefer values that are already
    // expressed as a public ruble listing price; plain `price` may be a base
    // or pre-fee value and can differ from the price shown on the page.
    const candidates = [apiItem.rub_price, apiItem.priceWithSellerFee, apiItem.price_with_seller_fee, apiItem.price];
    for (const candidate of candidates) {
      const price = Number(candidate);
      if (Number.isFinite(price) && price > 0) return price;
    }
    return null;
  }

  function resolveItemPrice(pagePrice, apiItem) {
    const domPrice = Number(pagePrice);
    const apiPrice = getApiRubPrice(apiItem);

    // On the item page the visible DOM price is the user-facing price the buyer
    // sees (including marketplace fee/currency conversion). It must win over
    // API fallback fields when they disagree, otherwise the panel can show 197 ₽
    // while the lot is actually listed for 619 ₽.
    if (Number.isFinite(domPrice) && domPrice > 0) return domPrice;
    return Number.isFinite(apiPrice) && apiPrice > 0 ? apiPrice : null;
  }

  function buildPageItem(itemId, apiItem, anchor, pagePriceOverride = null) {
    const title = nodeText(document.querySelector("h1")) || document.title.replace(/\s+-\s+.*$/, "");
    const lockedPrice = Number(pagePriceOverride);
    const pagePrice = Number.isFinite(lockedPrice) && lockedPrice > 0 ? lockedPrice : detectPagePrice(anchor);
    const resolvedPrice = resolveItemPrice(pagePrice, apiItem);
    const pageUsdPrice = readCanonicalUsdEquivalent(anchor);
    const pageRubPerUsd = Number.isFinite(Number(resolvedPrice)) && Number.isFinite(Number(pageUsdPrice)) && Number(pageUsdPrice) > 0
      ? Number(resolvedPrice) / Number(pageUsdPrice)
      : null;
    const categoryHint = detectCategoryHint(apiItem) || "other";
    const visibleCategorySignals = categoryHint === "steam"
      ? detectVisibleSteamSignals(title)
      : detectVisibleCategorySignals(categoryHint, title);
    const pageItem = {
      item_id: itemId,
      title,
      price: resolvedPrice,
      market_usd_price: pageUsdPrice,
      market_rub_per_usd: pageRubPerUsd,
      category_hint: categoryHint,
      ...visibleCategorySignals,
      ...detectOriginHint(),
    };
    const merged = { ...(apiItem || {}) };

    if (!merged.item_id && itemId) merged.item_id = itemId;
    if (!merged.title && title) merged.title = title;
    if (title) merged.title = title;
    if (Number.isFinite(Number(resolvedPrice))) merged.price = resolvedPrice;
    else if (!Number.isFinite(Number(merged.price)) && Number.isFinite(Number(pageItem.price))) merged.price = pageItem.price;
    if (Number.isFinite(Number(pageUsdPrice)) && Number(pageUsdPrice) > 0) merged.market_usd_price = Number(pageUsdPrice);
    if (Number.isFinite(Number(pageRubPerUsd)) && Number(pageRubPerUsd) >= 40 && Number(pageRubPerUsd) <= 200) {
      merged.market_rub_per_usd = Number(pageRubPerUsd);
    }
    // A structured category returned by the item API always wins over the DOM
    // hint. This prevents marketplace-wide Steam buttons from reclassifying
    // Fortnite, Telegram, Riot and other categories as Steam.
    merged.category_hint = categoryHint;
    if (!merged.item_origin && pageItem.item_origin) merged.item_origin = pageItem.item_origin;
    if (!apiItem && !merged.resale_item_origin && pageItem.resale_item_origin) merged.resale_item_origin = pageItem.resale_item_origin;

    for (const [key, value] of Object.entries(visibleCategorySignals)) {
      const existing = merged[key];
      const existingNumber = Number(existing);
      if (key === "steam_full_games") {
        const existingList = existing?.list && typeof existing.list === "object" ? existing.list : {};
        const visibleList = value?.list && typeof value.list === "object" ? value.list : {};
        if (!Object.keys(existingList).length || Object.keys(visibleList).length > Object.keys(existingList).length) {
          merged[key] = value;
        }
      } else if (typeof value === "boolean") {
        if (existing == null || key === "hasCs2Prime") merged[key] = value;
      } else if (Number.isFinite(Number(value)) && Number(value) > 0) {
        if (!Number.isFinite(existingNumber) || existingNumber <= 0) merged[key] = value;
      } else if (value != null && value !== "" && (existing == null || existing === "")) {
        merged[key] = value;
      }
    }

    return merged;
  }

  async function analyzeItemPage() {
    const itemId = LZT.itemIdFromHref(location.pathname);
    if (!itemId || processed.has(itemId) || inFlight.has(itemId)) return;

    const failedAt = failedAttempts.get(itemId);
    if (failedAt && Date.now() - failedAt < RETRY_AFTER_MS) return;
    inFlight.add(itemId);

    try {
      // Точка вставки: ищем блок цены или заголовок лота, но не блокируем fallback.
      const anchor =
        document.querySelector(".marketViewItem--price") ||
        document.querySelector('[class*="price" i]') ||
        document.querySelector("h1");

      const initialPagePrice = detectPagePrice(anchor);
      const pageItem = buildPageItem(itemId, null, anchor, initialPagePrice);
      window.__LZTP_LOCKED_LISTING_PRICE__ = initialPagePrice;

      const loadingPanel = createPricePanel(null, null, "Загружаем оценку рынка...");
      insertPanel(loadingPanel, anchor);
      console.log("[LZT+] price-intel: loading panel inserted", loadingPanel.dataset.lztpInserted);
      let itemRes = null;
      let item = null;
      let localData = null;
      const reasons = [];

      const pageSnapshotRes = await LZT.api("priceEvaluationSnapshot", pageItem);
      if (pageSnapshotRes.ok) {
        localData = pageSnapshotRes.data?.data;
      } else {
        reasons.push(`snapshot ${formatError(pageSnapshotRes, "нет ответа")}`);
      }

      itemRes = await LZT.api("item", itemId);
      item = itemRes.ok ? itemRes.data?.item : null;
      if (item) {
        const enrichedSnapshotRes = await LZT.api("priceEvaluationSnapshot", buildPageItem(itemId, item, anchor, initialPagePrice));
        if (enrichedSnapshotRes.ok) {
          localData = enrichedSnapshotRes.data?.data;
        } else {
          reasons.push(`snapshot API ${formatError(enrichedSnapshotRes, "нет ответа")}`);
        }
      }

      const mergedItem = buildPageItem(itemId, item, anchor, initialPagePrice);
      window.__LZTP_DETECTED_CATEGORY__ = mergedItem.category_hint;
      if (!localData) {
        const priceRes = await LZT.api("priceEvaluation", itemId);
        localData = priceRes.ok ? priceRes.data?.data : null;
        if (!priceRes.ok && !isLocalFallbackNoise(priceRes)) reasons.push(`local GET ${formatError(priceRes, "нет ответа")}`);
      }

      if (!localData) {
        const liveRes = await LZT.api("priceEvaluationLive", {
          ...mergedItem,
          category_hint: detectCategoryHint(mergedItem),
        });
        localData = liveRes.ok ? liveRes.data?.data : null;
        if (!liveRes.ok && !isLocalFallbackNoise(liveRes)) reasons.push(`local live ${formatError(liveRes, "нет ответа")}`);
      }

      if (!localData && itemRes && !item) {
        reasons.push(`item API ${formatError(itemRes, "не удалось получить live-товар")}`);
      }
      const displayPrice = Number(initialPagePrice ?? mergedItem.price ?? pageItem.price ?? localData?.item?.price ?? item?.price);
      window.__LZTP_FINAL_DISPLAY_PRICE__ = displayPrice;
      console.log("[LZT+] locked listing price", { initialPagePrice, displayPrice, apiPrice: getApiRubPrice(item) });

      const panel = createPricePanel(displayPrice, localData, reasons.join("\n"));
      insertPanel(panel, anchor);
      console.log("[LZT+] price-intel: result panel inserted", panel.dataset.lztpInserted, localData?.evaluation?.verdict || "no-verdict");

      if (localData?.evaluation?.fairPrice) {
        processed.add(itemId);
        failedAttempts.delete(itemId);
      } else {
        failedAttempts.set(itemId, Date.now());
      }
    } catch (error) {
      failedAttempts.set(itemId, Date.now());
      console.log("[LZT+] price-intel failed:", error);
    } finally {
      inFlight.delete(itemId);
    }
  }

  LZT.priceIntelDebug = {
    detectVisibleCategorySignals,
  };

  LZT.modules.priceIntel = {
    init(page) {
      if (page === "item") analyzeItemPage();
    },
    onMutate(page) {
      if (page === "item") analyzeItemPage();
    },
  };
})();