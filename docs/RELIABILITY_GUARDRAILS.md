# Reliability guardrails

LZT Market Plus deliberately refuses to show a confident numeric estimate when the available evidence is too weak or contradictory.

## Public states

The pricing panel has three states:

- `reliable` — the estimate and cheap/expensive verdict may be shown;
- `limited` — the range is shown as preliminary, without a strong market verdict;
- `insufficient` — the numeric estimate is hidden and the panel explains why.

The internal calculation is still retained for diagnostics and tests, but it is not presented to the user as a trustworthy price when `showEstimate` is false.

## Signals checked

The reliability layer considers:

- number of active comparable listings;
- number of confirmed sold listings;
- model confidence;
- whether the category came from structured data or only indirect signals;
- width and validity of the estimated range;
- difference between the listing price and the estimate;
- difference between the market baseline and later calibration stages;
- whether one unconfirmed feature dominates nearly the entire estimate;
- independent evidence from Steam library, virtual currency or category-specific inventory models.

## Critical rejection examples

A numeric estimate is hidden when one or more critical conditions are met, for example:

- fewer than five comparable examples without strong independent valuation evidence;
- confidence below `0.28`;
- invalid range ordering;
- typical range wider than `20x`;
- estimate more than `20x` away from the listing price without strong independent confirmation;
- calibration changes the market baseline by more than `12x` without sufficient evidence;
- category is unknown.

These are intentionally conservative safety limits. They are not claims that a large price gap can never be real. A large verified inventory or currency balance can justify it, but the relevant independent model must have strong confidence.

## Limited-confidence examples

The estimate remains visible but loses the strong cheap/expensive verdict when:

- market sample is below 20;
- confidence is below `0.5`;
- the typical range is wider than `8x`;
- the category is inferred rather than explicitly identified;
- additional features make a large but not critical adjustment.

## API compatibility

Snapshot evaluations include a structured `evaluation.reliability` object. The browser panel also applies a client-side fallback check to evaluations from older or external local APIs, so an API response cannot bypass the public safety layer merely because it lacks this field.

## Tests

Run:

```powershell
node --test tests/evaluation-reliability.test.mjs
```

The regression suite covers:

- hiding a contradictory six-figure estimate based on tiny evidence;
- preserving a normal well-supported estimate;
- allowing a large gap when independently verified inventory evidence is strong.
