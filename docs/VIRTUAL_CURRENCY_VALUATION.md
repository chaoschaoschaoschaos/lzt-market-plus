# Virtual currency valuation

The extension uses a two-stage model:

1. Convert an observed virtual-currency amount into an approximate USD replacement cost using a large official/common top-up bundle.
2. Convert USD to RUB using the listing page's own RUB/USD display when available.
3. Apply a category-specific resale capture interval instead of adding replacement cost directly to the account price.
4. Blend that independent interval with the historical market snapshot.

Supported codes: VP, V-Bucks, Robux, RP, Supercell Gems, WoT Gold, Genesis Crystals and GTA$.

Valorant inventory value is treated as historical VP spend, not as a cash balance. Collection size, knives and rare-series title signals widen and lift the transferable range.

All rates are heuristics and may differ by region, platform, taxes, promotions and bundle size.
