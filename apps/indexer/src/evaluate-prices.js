#!/usr/bin/env node

const { Client } = require("pg");
const { buildBucketFallbackKeys, contentBucket, numeric, parseFeatures } = require("./pricing-buckets");

const CONFIG = {
  databaseUrl: process.env.DATABASE_URL || "postgres://lzt:lzt@127.0.0.1:5432/lzt_market_plus",
  category: (process.env.LZT_EVALUATE_CATEGORY || "steam").trim().toLowerCase(),
  batchSize: Math.max(50, Number(process.env.LZT_EVALUATE_BATCH_SIZE || 500)),
  limit: Math.max(0, Number(process.env.LZT_EVALUATE_LIMIT || 0)),
  minBucketSize: Math.max(5, Number(process.env.LZT_EVALUATE_MIN_BUCKET_SIZE || 30)),
  reportEveryMs: Math.max(1000, Number(process.env.LZT_EVALUATE_REPORT_MS || 15_000)),
};

function isAllCategories() {
  return !CONFIG.category || CONFIG.category === "all" || CONFIG.category === "*";
}

const state = {
  processed: 0,
  evaluated: 0,
  skippedNoStats: 0,
  startedAt: Date.now(),
  reportWindowStartedAt: Date.now(),
  reportWindowEvaluatedBase: 0,
  cursor: 0,
};

function formatDuration(ms) {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  return [hours, minutes, seconds].map((part) => String(part).padStart(2, "0")).join(":");
}

function nowSpeed(base, startedAt) {
  const elapsedMinutes = Math.max((Date.now() - startedAt) / 60_000, 0.001);
  return Math.round(base / elapsedMinutes);
}

function report(final = false) {
  const elapsed = Date.now() - state.startedAt;
  const windowElapsed = Math.max((Date.now() - state.reportWindowStartedAt) / 60_000, 0.001);
  const windowSpeed = Math.round((state.evaluated - state.reportWindowEvaluatedBase) / windowElapsed);
  const prefix = final ? "EVAL FINAL" : "EVAL";

  console.log(
    `${prefix} | обработано: ${state.processed} | оценено: ${state.evaluated} | без статистики: ${state.skippedNoStats} | скорость: ${nowSpeed(
      state.evaluated,
      state.startedAt
    )}/мин | окно: ${windowSpeed}/мин | работает: ${formatDuration(elapsed)} | cursor: ${state.cursor}`
  );

  state.reportWindowStartedAt = Date.now();
  state.reportWindowEvaluatedBase = state.evaluated;
}

function statsKey(segmentKey, bucketKey) {
  return `${segmentKey}\u0000${bucketKey}`;
}

async function loadStats(client) {
  const result = await client.query(
    `
      SELECT segment_key, bucket_key, n, median_log, q10_log, q25_log, q75_log, q90_log, mad_log
      FROM category_features
      WHERE ($1::text IS NULL OR segment_key LIKE $1)
        AND n >= $2
    `,
    [isAllCategories() ? null : `${CONFIG.category}|%`, CONFIG.minBucketSize]
  );
  const map = new Map();

  for (const row of result.rows) {
    map.set(statsKey(row.segment_key, row.bucket_key), {
      bucketKey: row.bucket_key,
      n: Number(row.n),
      medianLog: Number(row.median_log),
      madLog: Number(row.mad_log),
      q10Log: numeric(row.q10_log),
      q25Log: numeric(row.q25_log),
      q75Log: numeric(row.q75_log),
      q90Log: numeric(row.q90_log),
    });
  }

  return map;
}

function pickStats(row, stats) {
  const segmentKeys = [row.segment_key, `${row.derived_category}|all`];
  const contentKey = contentBucket(row.content_value);

  for (const segmentKey of segmentKeys) {
    const broadContentStats = stats.get(statsKey(segmentKey, contentKey));
    for (const bucketKey of buildBucketFallbackKeys(row)) {
      const candidate = stats.get(statsKey(segmentKey, bucketKey));
      if (!candidate) continue;
      if (isNarrowStatsTooLowForContent(row, candidate, broadContentStats)) continue;
      return candidate;
    }
  }

  return null;
}

function isNarrowStatsTooLowForContent(row, candidate, broadContentStats) {
  if (!broadContentStats || candidate.bucketKey === broadContentStats.bucketKey || !candidate.bucketKey.includes("|")) return false;
  const contentValue = numeric(row.content_value) || 0;
  if (contentValue < 500 || broadContentStats.n < 100 || candidate.n >= 500) return false;
  return candidate.medianLog < broadContentStats.medianLog - Math.log(2.25);
}

function addAdjustment(adjustments, factor, weight, humanText) {
  if (!Number.isFinite(weight)) return;
  adjustments.push({ factor, weight, humanText });
}

function normalizeText(value) {
  return String(value || "").trim().toLowerCase();
}

function hasFarmRisk(row, features) {
  const text = normalizeText(features.title);
  const origin = normalizeText(row.norm_origin);
  return /ферм|farm/.test(text) || origin === "brute" || origin === "resale_brute";
}

function addTelegramAdjustments(adjustments, features, riskFlags) {
  const premium = Boolean(features.telegram_premium);
  const password2fa = Boolean(features.telegram_password);
  const admin = numeric(features.telegram_admin_count) || 0;
  const channels = numeric(features.telegram_channels_count) || 0;
  const contacts = numeric(features.telegram_contacts_count) || 0;
  const stars = (numeric(features.telegram_stars_count) || 0) + (numeric(features.telegram_gifts_stars) || 0);
  const activity = numeric(features.telegram_activity_score) || 0;
  const dc = numeric(features.telegram_dc_id) || 0;
  const spamActive = Boolean(riskFlags.spam_block_active);

  if (premium) addAdjustment(adjustments, "telegram.premium", 0.18, "Активный Telegram Premium: заметно повышает ценность аккаунта.");
  if (admin >= 1) addAdjustment(adjustments, "telegram.admin", 0.12, "Есть админ-права в каналах/чатах: это повышает ценность.");
  else if (channels >= 3) addAdjustment(adjustments, "telegram.channels", 0.06, "Аккаунт состоит в нескольких каналах/чатах: не выглядит пустым.");
  if (contacts >= 50) addAdjustment(adjustments, "telegram.contacts", 0.05, "Много контактов: аккаунт выглядит живым.");
  if (stars >= 50) addAdjustment(adjustments, "telegram.stars", 0.05, "Есть звёзды/подарки Telegram: небольшая дополнительная ценность.");
  if (password2fa) addAdjustment(adjustments, "telegram.2fa", 0.04, "Установлен облачный пароль (2FA): аккаунт лучше защищён.");
  if (dc === 2) addAdjustment(adjustments, "telegram.region", 0.04, "Регион регистрации (DC2) в среднем ценится дороже.");
  if (spamActive) addAdjustment(adjustments, "risk.telegram-spam-block", -0.15, "Действует спам-блок Telegram: ликвидность ниже.");
  if (!premium && activity === 0 && stars === 0) {
    addAdjustment(adjustments, "telegram.empty", -0.05, "Пустой аккаунт: нет Premium, активности и звёзд — ожидание цены ниже.");
  }
}

function buildAdjustments(row, stats) {
  const features = parseFeatures(row.features);
  const riskFlags = parseFeatures(row.risk_flags);
  const adjustments = [];
  const category = String(row.derived_category || "").toLowerCase();
  const sellerTrust = numeric(row.seller_trust);
  const accountAgeDays = numeric(row.account_age_days);
  const contentValue = numeric(row.content_value);
  const cs2Elo = numeric(features.steam_cs2_premier_elo) || 0;
  const faceitLevel = numeric(features.steam_faceit_cs2_level) || 0;
  const dotaMmr = numeric(features.steam_dota2_solo_mmr) || 0;
  const cs2Prime = Boolean(features.has_cs2_prime);
  const cs2Hours = numeric(features.steam_cs2_hours) || 0;
  const cs2Medals = numeric(features.steam_cs2_medals) || 0;
  const titleHours = numeric(features.steam_title_hours) || 0;
  const titleSkins = numeric(features.steam_title_skins) || 0;
  const rustHours = numeric(features.steam_rust_hours) || 0;
  const rustSkins = numeric(features.steam_rust_skins) || 0;
  const steamLevel = numeric(features.steam_level) || 0;

  addAdjustment(
    adjustments,
    "market.bucket",
    0,
    `Сравнение с похожими лотами: ${row.segment_key}, ${stats.bucketKey}, выборка ${stats.n}.`
  );

  if (category === "steam" && numeric(features.steam_library_effective_retail_rub) > 0) {
    const retail = Math.round(numeric(features.steam_library_retail_rub) || 0);
    const low = Math.round(numeric(features.steam_library_resale_low) || 0);
    const high = Math.round(numeric(features.steam_library_resale_high) || 0);
    const relevant = Math.round(numeric(features.steam_relevant_game_count) || 0);
    const games = Math.round(numeric(features.steam_game_count) || 0);
    addAdjustment(
      adjustments,
      "steam.library-range",
      0,
      `Steam-библиотека: региональная стоимость ${retail.toLocaleString("ru-RU")} ₽; вклад в цену аккаунта ${low.toLocaleString("ru-RU")}–${high.toLocaleString("ru-RU")} ₽ (${relevant}/${games} релевантных игр). Полная цена магазина не складывается с историей покупок.`
    );
  }

  if (Number(row.guarantee_flag) > 0) {
    addAdjustment(adjustments, "seller.guarantee", 0.04, "Есть гарантия: справедливая цена немного выше.");
  }

  if (sellerTrust != null && sellerTrust >= 6) {
    addAdjustment(adjustments, "seller.trust-high", 0.05, "Сильный продавец по истории продаж и восстановлений.");
  } else if (sellerTrust != null && sellerTrust <= 1.5) {
    addAdjustment(adjustments, "seller.trust-low", -0.04, "Слабый продавец: справедливая цена ниже.");
  }

  if (accountAgeDays != null && accountAgeDays >= 365 * 7) {
    addAdjustment(adjustments, "account.old", 0.05, "Старый аккаунт: это обычно повышает ценность.");
  }

  if (contentValue != null && contentValue <= 0 && !cs2Prime && category !== "telegram") {
    addAdjustment(adjustments, "content.empty", -0.08, "Не найдено явной ценности инвентаря/игр: ожидание цены ниже.");
  }

  if (category === "telegram") {
    addTelegramAdjustments(adjustments, features, riskFlags);
  }

  if (category === "steam" && cs2Prime) {
    addAdjustment(adjustments, "steam.cs2-prime", 0.12, "Есть CS2 Prime: для пустого аккаунта это отдельная рыночная ценность.");
    if (hasFarmRisk(row, features)) {
      addAdjustment(adjustments, "risk.cs2-prime-farm", -0.1, "Похоже на ферму/брут: Prime ценен, но риск будущих банов выше.");
    }
  }

  if (category === "steam" && cs2Hours >= 1000) {
    addAdjustment(adjustments, "steam.cs2-hours-elite", 0.10, "Много часов в CS2/Steam: аккаунт не выглядит как голая пустышка.");
  } else if (category === "steam" && cs2Hours >= 500) {
    addAdjustment(adjustments, "steam.cs2-hours-high", 0.08, "Много часов в CS2/Steam: аккаунт не выглядит как голая пустышка.");
  } else if (category === "steam" && cs2Hours >= 100) {
    addAdjustment(adjustments, "steam.cs2-hours", 0.05, "Есть заметные часы в CS2/Steam.");
  }

  if (category === "steam" && cs2Medals >= 6) {
    addAdjustment(adjustments, "steam.cs2-medals-high", 0.10, "Несколько медалей CS2/Steam повышают ценность аккаунта.");
  } else if (category === "steam" && cs2Medals >= 3) {
    addAdjustment(adjustments, "steam.cs2-medals", 0.06, "Медали CS2/Steam повышают ценность аккаунта.");
  }

  if (category === "steam" && !cs2Hours && titleHours >= 100) {
    addAdjustment(adjustments, "steam.title-hours", 0.06, "В названии есть заметные часы игры: это повышает ценность относительно пустышки.");
  }

  if (category === "steam" && !rustSkins && titleSkins >= 20) {
    addAdjustment(adjustments, "steam.title-skins", 0.08, "В названии указано много скинов: учитываем это как отдельный признак ценности.");
  }

  if (category === "steam" && rustHours >= 2500) {
    addAdjustment(adjustments, "steam.rust-hours-elite", 0.25, "Очень много часов в Rust: это отдельная ценность, не обычный Steam-пустяк.");
  } else if (category === "steam" && rustHours >= 1000) {
    addAdjustment(adjustments, "steam.rust-hours-high", 0.15, "Много часов в Rust: аккаунт заметно ценнее пустого Steam.");
  } else if (category === "steam" && rustHours >= 300) {
    addAdjustment(adjustments, "steam.rust-hours", 0.08, "Есть заметные часы Rust.");
  }

  if (category === "steam" && rustSkins >= 100) {
    addAdjustment(adjustments, "steam.rust-skins-elite", 0.18, "Много Rust-скинов: учитываем как сильный ценностный признак.");
  } else if (category === "steam" && rustSkins >= 50) {
    addAdjustment(adjustments, "steam.rust-skins-high", 0.10, "Есть заметное количество Rust-скинов.");
  } else if (category === "steam" && rustSkins >= 20) {
    addAdjustment(adjustments, "steam.rust-skins", 0.05, "Есть Rust-скины.");
  }

  if (category === "steam" && features.steam_full_access) {
    addAdjustment(adjustments, "steam.full-access", 0.12, "Full Access повышает ликвидность аккаунта.");
  }

  if (category === "steam" && features.steam_rust_has_stats) {
    addAdjustment(adjustments, "steam.rust-stats", 0.05, "В лоте заявлены Rust stats.");
  }

  if (category === "steam" && features.steam_no_limit) {
    addAdjustment(adjustments, "steam.no-limit", 0.06, "No limit снижает ограничения использования.");
  }

  if (category === "steam" && steamLevel >= 10) {
    addAdjustment(adjustments, "steam.level", 0.04, "Уровень Steam выше базового.");
  }

  if (category === "steam" && cs2Elo >= 20_000) {
    addAdjustment(adjustments, "steam.cs2-elo-elite", 0.12, "Очень высокий CS2 Premier ELO.");
  } else if (category === "steam" && cs2Elo >= 15_000) {
    addAdjustment(adjustments, "steam.cs2-elo-high", 0.08, "Высокий CS2 Premier ELO.");
  }

  if (category === "steam" && faceitLevel >= 8) {
    addAdjustment(adjustments, "steam.faceit-high", 0.08, "Высокий FACEIT-уровень.");
  }

  if (category === "steam" && dotaMmr >= 5_000) {
    addAdjustment(adjustments, "steam.dota-mmr-high", 0.08, "Высокий Dota 2 MMR.");
  }

  if (String(riskFlags.steam_bans || "").trim()) {
    addAdjustment(adjustments, "risk.steam-bans", -0.22, "Есть Steam-баны: справедливая цена заметно ниже.");
  }

  if (riskFlags.trade_ban) {
    addAdjustment(adjustments, "risk.trade-ban", -0.18, "Есть trade ban: ликвидность аккаунта ниже.");
  }

  if (riskFlags.community_ban) {
    addAdjustment(adjustments, "risk.community-ban", -0.15, "Есть community ban: риск выше.");
  }

  if (riskFlags.market_restrictions) {
    addAdjustment(adjustments, "risk.market-restrictions", -0.1, "Есть ограничения маркета Steam.");
  }

  return adjustments;
}

function buildInsert(rows) {
  const columns = [
    "item_id",
    "fair_price",
    "low_threshold",
    "high_threshold",
    "outer_low_threshold",
    "outer_high_threshold",
    "verdict",
    "overpriced_score",
    "underpriced_score",
    "confidence",
    "bucket_key",
    "bucket_n",
  ];
  const values = [];
  const placeholders = rows.map((row, rowIndex) => {
    const offset = rowIndex * columns.length;
    return `(${columns
      .map((column, columnIndex) => {
        values.push(row[column]);
        return `$${offset + columnIndex + 1}`;
      })
      .join(", ")})`;
  });

  return {
    text: `
      INSERT INTO price_evaluations (${columns.join(", ")})
      VALUES ${placeholders.join(", ")}
      ON CONFLICT (item_id) DO UPDATE SET
        fair_price = EXCLUDED.fair_price,
        low_threshold = EXCLUDED.low_threshold,
        high_threshold = EXCLUDED.high_threshold,
        outer_low_threshold = EXCLUDED.outer_low_threshold,
        outer_high_threshold = EXCLUDED.outer_high_threshold,
        verdict = EXCLUDED.verdict,
        overpriced_score = EXCLUDED.overpriced_score,
        underpriced_score = EXCLUDED.underpriced_score,
        confidence = EXCLUDED.confidence,
        bucket_key = EXCLUDED.bucket_key,
        bucket_n = EXCLUDED.bucket_n,
        evaluated_at = now()
    `,
    values,
  };
}

function buildExplanationInsert(rows) {
  const columns = ["item_id", "factor", "direction", "weight", "human_text"];
  const values = [];
  const placeholders = rows.map((row, rowIndex) => {
    const offset = rowIndex * columns.length;
    return `(${columns
      .map((column, columnIndex) => {
        values.push(row[column]);
        return `$${offset + columnIndex + 1}`;
      })
      .join(", ")})`;
  });

  return {
    text: `
      INSERT INTO explanations (${columns.join(", ")})
      VALUES ${placeholders.join(", ")}
      ON CONFLICT (item_id, factor) DO UPDATE SET
        direction = EXCLUDED.direction,
        weight = EXCLUDED.weight,
        human_text = EXCLUDED.human_text
    `,
    values,
  };
}

async function processBatch(client, evaluatePrice, stats, rows) {
  const evaluations = [];
  const explanations = [];

  for (const row of rows) {
    state.processed += 1;
    state.cursor = Math.max(state.cursor, Number(row.item_id));

    const price = numeric(row.price);
    const bucketStats = pickStats(row, stats);
    if (price == null || price <= 0 || !bucketStats) {
      state.skippedNoStats += 1;
      continue;
    }

    const result = evaluatePrice({
      price,
      stats: bucketStats,
      adjustments: buildAdjustments(row, bucketStats),
    });

    evaluations.push({
      item_id: row.item_id,
      fair_price: result.fairPrice,
      low_threshold: result.lowThreshold,
      high_threshold: result.highThreshold,
      outer_low_threshold: result.fairRange.p10,
      outer_high_threshold: result.fairRange.p90,
      verdict: result.verdict,
      overpriced_score: result.overpricedScore,
      underpriced_score: result.underpricedScore,
      confidence: result.confidence,
      bucket_key: result.bucketKey,
      bucket_n: result.bucketSize,
    });

    for (const explanation of result.explanations) {
      explanations.push({
        item_id: row.item_id,
        factor: explanation.factor,
        direction: explanation.direction,
        weight: explanation.weight,
        human_text: explanation.humanText,
      });
    }
  }

  if (!evaluations.length) return;

  await client.query("BEGIN");
  try {
    await client.query(buildInsert(evaluations));
    await client.query("DELETE FROM explanations WHERE item_id = ANY($1::bigint[])", [
      evaluations.map((row) => row.item_id),
    ]);
    if (explanations.length) await client.query(buildExplanationInsert(explanations));
    await client.query("COMMIT");
    state.evaluated += evaluations.length;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  }
}

async function main() {
  const { evaluatePrice } = await import("@lzt-market-plus/pricing-core");
  const client = new Client({ connectionString: CONFIG.databaseUrl });

  console.log("LZT price evaluator");
  console.log(`category: ${isAllCategories() ? "all" : CONFIG.category}`);
  console.log(`batch size: ${CONFIG.batchSize}`);
  console.log(`limit: ${CONFIG.limit || "off"}`);
  console.log(`min bucket size: ${CONFIG.minBucketSize}`);

  await client.connect();

  try {
    const stats = await loadStats(client);
    if (!stats.size) throw new Error(`No category_features rows for ${CONFIG.category}`);
    console.log(`loaded stats buckets: ${stats.size}`);

    let nextReportAt = Date.now() + CONFIG.reportEveryMs;

    while (!CONFIG.limit || state.processed < CONFIG.limit) {
      const remaining = CONFIG.limit ? CONFIG.limit - state.processed : CONFIG.batchSize;
      const batchSize = Math.min(CONFIG.batchSize, remaining);
      const result = await client.query(
        `
          SELECT item_id, segment_key, derived_category, price, content_value, account_age_days, guarantee_flag, risk_flags, seller_trust, features
          FROM normalized_items
          WHERE ($1::text IS NULL OR derived_category = $1)
            AND is_valid = true
            AND price > 0
            AND item_id > $2
          ORDER BY item_id
          LIMIT $3
        `,
        [isAllCategories() ? null : CONFIG.category, state.cursor, batchSize]
      );

      if (!result.rows.length) break;
      await processBatch(client, evaluatePrice, stats, result.rows);

      if (Date.now() >= nextReportAt) {
        report();
        nextReportAt = Date.now() + CONFIG.reportEveryMs;
      }
    }

    report(true);
  } finally {
    await client.end();
  }
}

main().catch((error) => {
  console.error("Price evaluation failed:", error);
  process.exitCode = 1;
});
