export interface SteamLibraryRange {
  low: number;
  median: number;
  high: number;
}

export interface SteamStorePricingObservation {
  source?: string | null;
  observedAt?: string | null;
  country?: string | null;
  currency?: string | null;
  requestedGameCount?: number | null;
  pricedGameCount?: number | null;
  knownGameCount?: number | null;
  estimatedPaidGameCount?: number | null;
  freeGameCount?: number | null;
  unavailableGameCount?: number | null;
  regularTotalMinor?: number | null;
  currentTotalMinor?: number | null;
  regularEstimatedTotalMinor?: number | null;
  currentEstimatedTotalMinor?: number | null;
  saleRatio?: number | null;
  sampleCoverage?: number | null;
  priceCoverage?: number | null;
  libraryCoverage?: number | null;
  averageRegularMinor?: number | null;
  averageCurrentMinor?: number | null;
  averageDiscountPercent?: number | null;
}

export interface SteamLibraryValuation {
  regionalRetailRub: number;
  regularRetailRub: number;
  currentRetailRub: number;
  purchasedRub: number;
  refundsRub: number;
  giftsRub: number;
  ingameRub: number;
  netPurchasedRub: number;
  effectiveRetailRub: number;
  gameCount: number;
  relevantGameCount: number;
  relevantRatio: number;
  pricedGameCount: number;
  storeSaleRatio: number;
  storeSampleCoverage: number;
  storeLibraryCoverage: number;
  storePriceCoverage: number;
  storeCurrency: string | null;
  storeObservedAt: string | null;
  resaleRange: SteamLibraryRange;
  confidence: number;
  source: "none" | "retail" | "transactions" | "retail+transactions" | "store" | "store+transactions";
  region: string | null;
  notes: string[];
}

const MAX_LIBRARY_LOW_RUB = 22_000;
const MAX_LIBRARY_MEDIAN_RUB = 38_000;
const MAX_LIBRARY_HIGH_RUB = 65_000;

function numberOrZero(value: unknown): number {
  if (value == null || (typeof value === "string" && value.trim() === "")) return 0;
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
}

function integerOrZero(value: unknown): number {
  return Math.max(0, Math.floor(numberOrZero(value)));
}

function objectOrEmpty(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clamp01(value: number): number {
  return clamp(value, 0, 1);
}

function softCap(value: number, cap: number): number {
  if (value <= 0) return 0;
  return cap * (1 - Math.exp(-value / cap));
}

function rounded(value: number): number {
  return Math.max(0, Math.round(value));
}

function minorToRub(value: unknown): number {
  return numberOrZero(value) / 100;
}

function parseStoreObservation(item: Record<string, unknown>): SteamStorePricingObservation {
  const observation = objectOrEmpty(
    item.steam_store_pricing ?? item.steamStorePricing ?? item.steam_store_price_observation
  );
  const regularTotalMinor = numberOrZero(observation.regularTotalMinor ?? observation.regular_total_minor);
  const currentTotalMinor = numberOrZero(observation.currentTotalMinor ?? observation.current_total_minor);
  const regularEstimatedTotalMinor = numberOrZero(
    observation.regularEstimatedTotalMinor ?? observation.regular_estimated_total_minor
  );
  const currentEstimatedTotalMinor = numberOrZero(
    observation.currentEstimatedTotalMinor ?? observation.current_estimated_total_minor
  );
  const saleRegularMinor = regularEstimatedTotalMinor || regularTotalMinor;
  const saleCurrentMinor = currentEstimatedTotalMinor || currentTotalMinor;
  const derivedSaleRatio = saleRegularMinor > 0 ? saleCurrentMinor / saleRegularMinor : 0;
  const explicitSaleRatio = numberOrZero(observation.saleRatio ?? observation.sale_ratio);
  const saleRatio = explicitSaleRatio > 0 ? explicitSaleRatio : derivedSaleRatio;

  return {
    source: String(observation.source || "").trim() || null,
    observedAt: String(observation.observedAt ?? observation.observed_at ?? "").trim() || null,
    country: String(observation.country || "").trim() || null,
    currency: String(observation.currency || "").trim().toUpperCase() || null,
    requestedGameCount: integerOrZero(observation.requestedGameCount ?? observation.requested_game_count),
    pricedGameCount: integerOrZero(observation.pricedGameCount ?? observation.priced_game_count),
    knownGameCount: integerOrZero(observation.knownGameCount ?? observation.known_game_count),
    estimatedPaidGameCount: integerOrZero(observation.estimatedPaidGameCount ?? observation.estimated_paid_game_count),
    freeGameCount: integerOrZero(observation.freeGameCount ?? observation.free_game_count),
    unavailableGameCount: integerOrZero(observation.unavailableGameCount ?? observation.unavailable_game_count),
    regularTotalMinor,
    currentTotalMinor,
    regularEstimatedTotalMinor,
    currentEstimatedTotalMinor,
    saleRatio: saleRatio > 0 ? clamp(saleRatio, 0.05, 1) : 0,
    sampleCoverage: clamp01(numberOrZero(observation.sampleCoverage ?? observation.sample_coverage)),
    priceCoverage: clamp01(numberOrZero(observation.priceCoverage ?? observation.price_coverage)),
    libraryCoverage: clamp01(numberOrZero(observation.libraryCoverage ?? observation.library_coverage)),
    averageRegularMinor: numberOrZero(observation.averageRegularMinor ?? observation.average_regular_minor),
    averageCurrentMinor: numberOrZero(observation.averageCurrentMinor ?? observation.average_current_minor),
    averageDiscountPercent: clamp(
      numberOrZero(observation.averageDiscountPercent ?? observation.average_discount_percent),
      0,
      100
    ),
  };
}

function deriveGameCounts(
  item: Record<string, unknown>,
  store: SteamStorePricingObservation
): { gameCount: number; relevantGameCount: number } {
  const fullGames = objectOrEmpty(item.steam_full_games ?? item.steamFullGames);
  const list = objectOrEmpty(fullGames.list);
  const games = Object.values(list).map(objectOrEmpty);
  const listedCount = games.length;
  const totalFromPayload = integerOrZero(fullGames.total);
  const explicitRelevant = integerOrZero(
    item.steam_relevant_game_count ?? item.steamRelevantGameCount
  );
  const pricedGameCount = integerOrZero(store.pricedGameCount);
  const gameCount = Math.max(
    integerOrZero(item.steam_game_count ?? item.steamGameCount),
    totalFromPayload,
    listedCount,
    explicitRelevant,
    pricedGameCount
  );
  const paidCount = games.filter((game) => {
    const paid = game.is_paid ?? game.isPaid;
    return paid === true || numberOrZero(paid) > 0;
  }).length;
  const meaningfullyPlayedCount = games.filter(
    (game) => numberOrZero(game.playtime_forever ?? game.playtimeForever) >= 120
  ).length;
  // A game having a Store price only proves that it is paid, not that it is a
  // high-value marketplace title. Use half of the priced sample as conservative
  // relevance evidence unless LZT or playtime supplies a stronger signal.
  const storeRelevantEvidence = Math.ceil(pricedGameCount * 0.5);
  const inferredRelevant = Math.max(paidCount, meaningfullyPlayedCount, storeRelevantEvidence);
  const relevantGameCount = Math.min(gameCount || inferredRelevant, explicitRelevant || inferredRelevant);

  return { gameCount, relevantGameCount };
}

function storeReliability(store: SteamStorePricingObservation): number {
  const sampled = clamp01(numberOrZero(store.sampleCoverage));
  const pricedWithinSample = clamp01(numberOrZero(store.priceCoverage));
  const pricedOverall = clamp01(numberOrZero(store.libraryCoverage));
  if (!integerOrZero(store.pricedGameCount)) return 0;

  // A small but well-priced sample is useful, but not allowed to override the LZT
  // aggregate completely. A large priced sample gets much more influence.
  return clamp01(sampled * 0.55 + pricedWithinSample * 0.3 + pricedOverall * 0.15);
}

/**
 * Estimates the transferable contribution of a Steam game library to an account price.
 *
 * The LZT aggregate, transaction history and a live Steam Store sample are overlapping
 * evidence. They are blended, never added. Store sale prices are kept separate from
 * regular prices: temporary discounts affect the anchor only modestly, while the UI can
 * still show the current replacement-cost estimate.
 */
export function evaluateSteamLibrary(raw: Record<string, unknown>): SteamLibraryValuation {
  const item = objectOrEmpty(raw);
  const store = parseStoreObservation(item);
  const regionalRetailRub = numberOrZero(
    item.steam_total_games_rub ?? item.steamTotalGamesRub
  );
  const purchasedRub = numberOrZero(
    item.steam_total_purchased_rub ?? item.steamTotalPurchasedRub
  );
  const refundsRub = numberOrZero(
    item.steam_total_refunds_rub ?? item.steamTotalRefundsRub
  );
  const giftsRub = numberOrZero(item.steam_total_gifts_rub ?? item.steamTotalGiftsRub);
  const ingameRub = numberOrZero(
    item.steam_total_ingame_rub ?? item.steamTotalIngameRub
  );
  const netPurchasedRub = Math.max(0, purchasedRub - refundsRub);
  const { gameCount, relevantGameCount } = deriveGameCounts(item, store);
  const relevantRatio = gameCount > 0 ? clamp01(relevantGameCount / gameCount) : 0;
  const storeSaleRatio = numberOrZero(store.saleRatio) || 1;
  const storeSampleCoverage = clamp01(numberOrZero(store.sampleCoverage));
  const storePriceCoverage = clamp01(numberOrZero(store.priceCoverage));
  const storeLibraryCoverage = clamp01(numberOrZero(store.libraryCoverage));
  const hasRubStore = store.currency === "RUB";
  const storeRegularSourceMinor = store.regularEstimatedTotalMinor
    || (storeSampleCoverage >= 0.8 ? store.regularTotalMinor : 0);
  const storeCurrentSourceMinor = store.currentEstimatedTotalMinor
    || (storeSampleCoverage >= 0.8 ? store.currentTotalMinor : 0);
  const storeRegularRub = hasRubStore ? minorToRub(storeRegularSourceMinor) : 0;
  const storeCurrentRub = hasRubStore ? minorToRub(storeCurrentSourceMinor) : 0;
  const reliability = storeReliability(store);

  let regularRetailRub = regionalRetailRub;
  if (storeRegularRub > 0) {
    if (regionalRetailRub > 0) {
      // Representative sampling is useful, but any estimate can still be distorted
      // by delisted games, missing regional prices or an unusual library. Bound the
      // Store anchor relative to LZT before blending so one sample cannot move the
      // full replacement cost by an order of magnitude.
      const boundedStoreRub = clamp(
        storeRegularRub,
        regionalRetailRub * 0.4,
        regionalRetailRub * 3
      );
      const storeWeight = clamp(0.12 + reliability * 0.33, 0.12, 0.45);
      regularRetailRub = regionalRetailRub * (1 - storeWeight) + boundedStoreRub * storeWeight;
    } else {
      // With no LZT aggregate, shrink a partial Store estimate toward zero rather
      // than presenting a low-coverage extrapolation as a certain full-library sum.
      regularRetailRub = storeRegularRub * (0.55 + reliability * 0.45);
    }
  }

  let currentRetailRub = regularRetailRub;
  if (storeCurrentRub > 0 && storeRegularRub > 0) {
    const currentRatio = clamp(storeCurrentRub / storeRegularRub, 0.05, 1.25);
    currentRetailRub = regularRetailRub * currentRatio;
  } else if (regularRetailRub > 0 && numberOrZero(store.saleRatio) > 0) {
    currentRetailRub = regularRetailRub * storeSaleRatio;
  }

  // Discounts are temporary. Even when all sampled games are on sale, the long-term
  // resale anchor should move only partly; the visible current replacement cost is
  // exposed separately through currentRetailRub.
  const saleEvidence = reliability;
  const longTermStoreRatio = 0.82 + 0.18 * Math.min(storeSaleRatio, 1);
  const saleAdjustedRetailRub = regularRetailRub > 0
    ? regularRetailRub * (1 - saleEvidence + saleEvidence * longTermStoreRatio)
    : 0;

  const hasStoreEvidence = integerOrZero(store.pricedGameCount) > 0;
  let source: SteamLibraryValuation["source"] = "none";
  let effectiveRetailRub = 0;

  if (saleAdjustedRetailRub > 0 && netPurchasedRub > 0) {
    source = hasStoreEvidence ? "store+transactions" : "retail+transactions";
    const normalizedSpend = clamp(
      netPurchasedRub,
      saleAdjustedRetailRub * 0.15,
      saleAdjustedRetailRub * 1.05
    );
    effectiveRetailRub = saleAdjustedRetailRub * 0.72 + normalizedSpend * 0.28;
  } else if (saleAdjustedRetailRub > 0) {
    source = hasStoreEvidence ? "store" : "retail";
    effectiveRetailRub = saleAdjustedRetailRub;
  } else if (netPurchasedRub > 0) {
    source = "transactions";
    effectiveRetailRub = netPurchasedRub;
  }

  const countSignal = gameCount > 0 ? clamp01(Math.log1p(gameCount) / Math.log1p(200)) : 0;
  const relevanceSignal = relevantGameCount > 0 ? relevantRatio : 0;
  const qualitySignal = clamp01(relevanceSignal * 0.7 + countSignal * 0.3);

  // A verified purchase history is much stronger evidence than a raw Store sum.
  // The old 2.8–5.2% median/high rates systematically undervalued small paid
  // libraries: a 17.5k RUB library with matching purchases was treated as worth
  // only ~600 RUB. Use a wider, evidence-sensitive transfer band instead.
  const purchaseProof = regularRetailRub > 0
    ? clamp01(netPurchasedRub / regularRetailRub)
    : (netPurchasedRub > 0 ? 0.6 : 0);
  const spendProof = ingameRub > 0 ? 1 : 0;
  const lowRate = 0.025 + qualitySignal * 0.015 + purchaseProof * 0.025 + spendProof * 0.005;
  const medianRate = 0.055 + qualitySignal * 0.035 + purchaseProof * 0.045 + spendProof * 0.01;
  const highRate = 0.11 + qualitySignal * 0.06 + purchaseProof * 0.07 + spendProof * 0.015;

  const low = softCap(effectiveRetailRub * lowRate, MAX_LIBRARY_LOW_RUB);
  const median = softCap(effectiveRetailRub * medianRate, MAX_LIBRARY_MEDIAN_RUB);
  const high = softCap(effectiveRetailRub * highRate, MAX_LIBRARY_HIGH_RUB);

  const evidenceScore =
    (regionalRetailRub > 0 || storeRegularRub > 0 ? 0.34 : 0) +
    (netPurchasedRub > 0 ? 0.2 : 0) +
    (gameCount > 0 ? 0.16 : 0) +
    (relevantGameCount > 0 ? 0.14 : 0) +
    (hasStoreEvidence ? 0.08 : 0) +
    reliability * 0.08;
  const confidence = source === "none" ? 0 : clamp01(evidenceScore);

  const notes: string[] = [];
  if (regularRetailRub > 0) {
    notes.push("Региональная магазинная стоимость используется как стоимость замены библиотеки, а не как цена аккаунта.");
  }
  if (hasStoreEvidence) {
    notes.push("Steam Store выборка масштабируется до библиотеки и смешивается с LZT-агрегатом по покрытию; скидки учитываются отдельно от обычных цен.");
  }
  if (regularRetailRub > 0 && netPurchasedRub > 0) {
    notes.push("Стоимость библиотеки и история покупок пересекаются и поэтому смешиваются, а не складываются.");
  }
  if (gameCount > 0 && relevantGameCount === 0) {
    notes.push("Нет надёжного сигнала о релевантных играх, поэтому диапазон остаётся консервативным.");
  }
  if (source === "none") {
    notes.push("Нет достаточных данных о стоимости Steam-библиотеки.");
  }

  return {
    regionalRetailRub: rounded(regionalRetailRub),
    regularRetailRub: rounded(regularRetailRub),
    currentRetailRub: rounded(currentRetailRub),
    purchasedRub: rounded(purchasedRub),
    refundsRub: rounded(refundsRub),
    giftsRub: rounded(giftsRub),
    ingameRub: rounded(ingameRub),
    netPurchasedRub: rounded(netPurchasedRub),
    effectiveRetailRub: rounded(effectiveRetailRub),
    gameCount,
    relevantGameCount,
    relevantRatio: Number(relevantRatio.toFixed(4)),
    pricedGameCount: integerOrZero(store.pricedGameCount),
    storeSaleRatio: Number(storeSaleRatio.toFixed(4)),
    storeSampleCoverage: Number(storeSampleCoverage.toFixed(4)),
    storeLibraryCoverage: Number(storeLibraryCoverage.toFixed(4)),
    storePriceCoverage: Number(storePriceCoverage.toFixed(4)),
    storeCurrency: store.currency || null,
    storeObservedAt: store.observedAt || null,
    resaleRange: {
      low: rounded(low),
      median: rounded(median),
      high: rounded(Math.max(high, median, low)),
    },
    confidence: Number(confidence.toFixed(4)),
    source,
    region: String(item.steam_country ?? item.steamCountry ?? store.country ?? "").trim() || null,
    notes,
  };
}
