import type { LightListing, PriceReason } from "@lzt-market-plus/shared";

export interface RuleContext {
  listing: LightListing;
  sampleSize: number;
  deltaFromMedian: number;
  riskScore?: number;
}

export interface PricingRule {
  id: string;
  apply(context: RuleContext): PriceReason | null;
}

export const genericPricingRules: PricingRule[] = [
  {
    id: "market.sample-small",
    apply: ({ sampleSize }) =>
      sampleSize < 10
        ? {
            code: "market.sample-small",
            severity: "warning",
            message: "Мало похожих лотов: оценка менее уверенная.",
          }
        : null,
  },
  {
    id: "price.high-delta",
    apply: ({ deltaFromMedian }) =>
      deltaFromMedian >= 0.5
        ? {
            code: "price.high-delta",
            severity: "danger",
            message: "Цена сильно выше медианы похожих лотов.",
          }
        : null,
  },
  {
    id: "price.low-delta",
    apply: ({ deltaFromMedian, riskScore = 0 }) =>
      deltaFromMedian <= -0.35
        ? {
            code: "price.low-delta",
            severity: riskScore > 0.5 ? "danger" : "warning",
            message:
              riskScore > 0.5
                ? "Цена сильно ниже рынка и у лота есть риск-сигналы."
                : "Цена сильно ниже рынка: стоит проверить риски лота.",
          }
        : null,
  },
];

export function applyRules(context: RuleContext, rules = genericPricingRules): PriceReason[] {
  return rules.flatMap((rule) => {
    const result = rule.apply(context);
    return result ? [result] : [];
  });
}
